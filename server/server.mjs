// Scribe server: serves the phone app and the API, writes the library.
// Run: node server/server.mjs  (settings in .env, see .env.example)
import http from "node:http";
import https from "node:https";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { config, ROOT, deepReady } from "./lib/config.mjs";
import { listTexts, readIndex, readBook, textSizes, fractionAt, coverFile } from "./lib/texts.mjs";
import { appendEntry, chapterPath, readChapterNotes, readProgress, writeProgress } from "./lib/ledger.mjs";
import { answer, chatJson, canLookUp, companionParts, summaryPrompt, planLookups, lookupStatus, ownUnderstanding, earlierTalk, isPraise, SUMMARY_SCHEMA } from "./lib/ai.mjs";
import { crossReferences } from "./lib/scripture.mjs";
import { commentaryFor, lookup } from "./lib/sources.mjs";
import { startSession, updateSession, addNoteToSession, reviewData, bookNotes } from "./lib/sessions.mjs";
import { readGuide, guideContext, searchBook, guidePaths } from "./lib/study.mjs";
import { parseBook, saveBook, uniqueId, searchGutenberg, fetchGutenberg, guideJobs, removeBook, loadWords } from "./lib/addbook.mjs";
import { audiobookSource, audiobookJobs, addedAudiobooks, audioFile } from "./lib/audiobooks.mjs";

// While someone listens, guides wait and the quick model is kept ready (see guideJobs).
const ollama = (body) => fetch(`${config.local.url.replace(/\/$/, "")}/api/generate`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify(body), signal: AbortSignal.timeout(120000) }).then((r) => r.text()).catch(() => {});
const jobs = guideJobs({ library: config.library, root: ROOT, quietMs: config.study.quietMin * 60000,
  onHold: async () => {
    if (config.ai.provider !== "ollama") return;
    await ollama({ model: config.study.model, keep_alive: 0 });        // unload the big guide model
    // Same context size as every question (ai.mjs), or the model would be loaded a second time.
    await ollama({ model: config.ai.model, keep_alive: "30m", options: { num_ctx: 8192 } });
  } });

// Audiobook mode (optional): your own audiobooks, copied here, written out as timed text, then played.
const abSource = audiobookSource(config.audiobooks);
const ffprobe = config.ffmpeg.replace(/ffmpeg(\.exe)?$/i, (m, ext) => `ffprobe${ext || ""}`);
const abJobs = audiobookJobs({ library: config.library, texts: config.texts, cache: config.audiobooks.cache, source: abSource,
  ffmpeg: config.ffmpeg, ffprobe, root: ROOT, device: config.audiobooks.device,
  python: path.join(ROOT, "voice", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"),
  onAdded: (saved) => {
    const p = readProgress(config.library);
    p[saved.id] = { bookId: "book", chapter: 1, verse: 0, at: new Date().toISOString() };
    writeProgress(config.library, p);
    jobs.add(saved.id);
  } });

// Streams an audiobook's audio, with byte ranges so the phone can seek.
function streamAudio(req, res, id) {
  const file = audioFile(config.texts, id);
  if (!file) return send(res, 404, { error: "no audio for this book" });
  const size = fs.statSync(file).size;
  const type = /\.mp3$/i.test(file) ? "audio/mpeg" : "audio/mp4";
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  if (!m) {
    res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes", "cache-control": "no-store" });
    return fs.createReadStream(file).pipe(res);
  }
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
  res.writeHead(206, { "content-type": type, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}`,
    "accept-ranges": "bytes", "cache-control": "no-store" });
  fs.createReadStream(file, { start, end }).pipe(res);
}

// "The iron heel" becomes "The Iron Heel"; titles that already have capitals are left alone.
const SMALL = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "with"]);
function titleCase(t) {
  const words = t.trim().split(/\s+/);
  if (words.slice(1).some((w) => /^[A-Z]/.test(w))) return t;
  return words.map((w, i) => (i > 0 && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}

// Saves a new book, puts it first on the shelf and queues its study guide.
function addBook(parsed, { title, author, source }) {
  // The title names the book's notes folder, so: one line, nothing Windows refuses in a folder name.
  // A subtitle after a line break or " / " is dropped; Gutenberg's lowercase titles get capitals.
  const t = titleCase((String(title || "").trim() || parsed.title).split(/\r?\n| \/ /)[0]).replace(/[<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || "Untitled";
  const saved = saveBook(config.texts, { id: uniqueId(config.texts, t), title: t, author: String(author || "").trim().slice(0, 120) || parsed.author,
    source, chapters: parsed.chapters, cover: parsed.cover });
  const p = readProgress(config.library);
  p[saved.id] = { bookId: "book", chapter: 1, verse: 0, at: new Date().toISOString() };
  writeProgress(config.library, p);
  jobs.add(saved.id);
  console.log(`Added "${saved.title}" (${saved.chapters} chapters, ${saved.words} words) as ${saved.id}`);
  const { index, book, ...out } = saved;
  return out;
}

// The uploaded file comes as the raw request body (up to 150 MB); name, title and author in the address.
async function importUpload(req, res, url) {
  try {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 150e6) throw new Error("That file is too large (150 MB at most)"); chunks.push(c); }
    const name = url.searchParams.get("name") || "book.txt";
    const parsed = await parseBook(name, Buffer.concat(chunks), { pdftotext: config.pdftotext, words: loadWords(config.texts) });
    send(res, 200, addBook(parsed, { title: url.searchParams.get("title"), author: url.searchParams.get("author"), source: path.basename(name) }));
  } catch (err) {
    console.error("import:", err.message);
    send(res, 400, { error: err.message });
  }
}

const APP = path.join(ROOT, "app");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 1e6) throw new Error("body too large"); }
  return raw ? JSON.parse(raw) : {};
}

function locate({ textId, bookId, chapter, verse }) {
  const index = readIndex(config.texts, textId);
  const book = readBook(config.texts, textId, bookId);
  const ch = Number(chapter), vs = Number(verse);
  if (!book.chapters[ch - 1]) throw new Error("no such chapter");
  return { index, book, chapter: ch, verse: vs };
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const STREAMED = Symbol("streamed");

const routes = {
  "GET /api/texts": () => listTexts(config.texts).map(({ books, ...t }) => ({ ...t, books: books.length })),
  "GET /api/index": (q) => readIndex(config.texts, q.get("text")),
  "GET /api/book": (q) => readBook(config.texts, q.get("text"), q.get("book")),
  "GET /api/progress": () => readProgress(config.library),
  // The home page: every text, most recently read first, with where you are and how far through.
  "GET /api/library": () => {
    const progress = readProgress(config.library);
    return listTexts(config.texts).map((t) => {
      const p = progress[t.id] || null;
      const book = p && t.books.find((b) => b.id === p.bookId);
      const prose = t.unit && t.unit !== "verse";
      return { id: t.id, title: t.title, author: t.author || "", unit: t.unit || "verse", books: t.books.length,
        cover: Boolean(coverFile(config.texts, t.id)), coverHue: t.coverHue ?? null, progress: p, at: p?.at || "", guide: prose ? guideState(t) : null, audio: Boolean(t.audio),
        fraction: p ? fractionAt(textSizes(config.texts, t.id), p) : 0,
        place: !book ? "" : prose ? `Chapter ${p.chapter}`
          : t.books.length === 1 && typeof t.narration?.chapterWord === "string" ? `${t.narration.chapterWord} ${p.chapter}` : `${book.name} ${p.chapter}` };
    }).sort((a, b) => b.at.localeCompare(a.at));
  },
  // Free books from Project Gutenberg: search, then add one by its number.
  "GET /api/gutenberg": (q) => searchGutenberg(q.get("q")),
  "POST /api/gutenberg": async (_, body) => {
    const parsed = await parseBook("book.epub", await fetchGutenberg(body.gid));
    return addBook(parsed, { title: body.title, author: body.author, source: `Project Gutenberg #${body.gid}` });
  },
  // Takes a book off the shelf (its text is set aside, your notes on it are kept).
  "POST /api/remove": (_, body) => {
    const id = String(body.textId || "");
    jobs.remove(id);
    const audio = audioFile(config.texts, id);
    const moved = removeBook(config.texts, id);
    // An audiobook's copy on this computer goes too (the original stays where it was).
    if (audio && audio.startsWith(config.audiobooks.cache)) fs.rmSync(audio, { force: true });
    const p = readProgress(config.library);
    if (p[id]) { delete p[id]; if (p.last === id) delete p.last; writeProgress(config.library, p); }
    console.log(`Removed ${id} (text kept in ${path.relative(ROOT, moved)})`);
    return { ok: true };
  },
  // Audiobook mode: your audiobooks, which are on the shelf, and adding one.
  "GET /api/audiobooks": async () => {
    if (!abSource.ready) return { enabled: false, books: [] };
    const added = addedAudiobooks(config.texts), busy = new Map(abJobs.list().map((j) => [j.folder, j]));
    const books = (await abSource.list()).map((b) => ({ folder: b.folder, title: b.title, size: b.size, added: added.get(b.folder) || null,
      job: busy.get(b.folder) || null }));
    return { enabled: true, books };
  },
  "POST /api/audiobooks": async (_, body) => {
    const book = (await abSource.list()).find((b) => b.folder === body.folder);
    if (!book) throw new Error("That audiobook was not found");
    abJobs.add(book);
    return { ok: true };
  },
  // Audiobooks being copied and written out, for the shelf.
  "GET /api/preparing": () => abJobs.list(),
  // How many verses or paragraphs each chapter has (for progress bars on the book page).
  "GET /api/sizes": (q) => textSizes(config.texts, q.get("text")),
  // The ledger for one chapter, as Markdown (empty if nothing is noted yet).
  "GET /api/notes": (q) => {
    const loc = locate({ textId: q.get("text"), bookId: q.get("book"), chapter: q.get("chapter"), verse: 1 });
    const file = chapterPath(config.library, loc.index, loc.book, loc.chapter);
    return { markdown: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "" };
  },
  // Listening sessions: {action: "start"} returns an id; "update" and "end" report progress.
  "POST /api/session": (_, body) => {
    const index = readIndex(config.texts, body.textId);
    jobs.hold({ ended: body.action === "end" });
    if (body.action === "start") return { id: startSession(config.library, index, body) };
    return { ok: updateSession(config.library, index, body) };
  },
  // For the review page: sessions and notes per book.
  "GET /api/review": (q) => reviewData(config.library, readIndex(config.texts, q.get("text"))),
  "GET /api/booknotes": (q) => {
    const index = readIndex(config.texts, q.get("text"));
    return { chapters: bookNotes(config.library, index, readBook(config.texts, q.get("text"), q.get("book"))) };
  },
  // The study guide written when a book was imported (empty if there is none).
  "GET /api/guide": (q) => {
    const index = readIndex(config.texts, q.get("text"));
    const { md } = guidePaths(config.library, index, readBook(config.texts, q.get("text"), q.get("book")));
    return { markdown: fs.existsSync(md) ? fs.readFileSync(md, "utf8") : "" };
  },
  "POST /api/progress": (_, body) => {
    const p = readProgress(config.library);
    p[body.textId] = { bookId: body.bookId, chapter: body.chapter, verse: body.verse, at: new Date().toISOString() };
    p.last = body.textId;
    writeProgress(config.library, p);
    return { ok: true };
  },
  // One turn of conversation, streamed as lines of JSON: {say}, {status}, then {done}.
  "POST /api/ask": async (_, body, res) => {
    jobs.hold();
    const loc = locate(body);
    const notes = readChapterNotes({ library: config.library, ...loc });
    // Haydock's commentary belongs to the Bible only.
    const commentary = loc.index.id === "bible" && commentaryFor({ textsDir: config.texts, bookId: loc.book.id, bookName: loc.book.name,
      chapter: loc.chapter, verse: loc.verse });
    const history = (body.history || []).slice(-10).filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role, content: String(m.content) }));
    res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
    const line = (o) => res.write(JSON.stringify(o) + "\n");
    const question = String(body.utterance || "").slice(0, 2000);
    // "Let's go deeper" uses the stronger model; without its key, say so once and use the quick one.
    const deep = Boolean(body.deep);
    // An imported book: the study guide for chapters already heard, and earlier passages that match.
    const novel = loc.index.unit !== "verse";
    const guide = novel ? readGuide(config.library, loc.index, loc.book) : null;
    const guideText = novel ? guideContext(guide, loc.chapter) : "";
    const passages = novel ? searchBook(loc.book, { chapter: loc.chapter, upTo: loc.verse, query: [question, ...history.slice(-2).map((m) => m.content)].join(" ") }) : [];
    // A verse text: other verses that share the question's rare words (names, peoples, things).
    const followUp = history.filter((m) => m.role === "user").slice(-1).map((m) => m.content).join(" ");
    const crossRefs = novel ? [] : crossReferences(config.texts, loc.index.id, { bookId: loc.book.id, chapter: loc.chapter, query: `${question} ${followUp}` });
    // What was said in this session's earlier conversations, so follow-ups across chapters work.
    const earlier = earlierTalk(body.earlier);
    const ai = deep && deepReady() ? config.deep : config.ai;
    try {
      if (deep && ai === config.ai && body.firstDeep) line({ say: "The deeper model isn't set up yet, so this is the quick one." });
      // Look things up before answering, so facts come from sources rather than the model's memory.
      let found = [], said = 0;
      if (config.lookupFirst && ai.provider === "ollama") {
        const plan = await planLookups(ai, { question, ref: `${loc.book.name} ${loc.chapter}:${loc.verse}`, history, index: loc.index });
        if (plan.length) line({ status: lookupStatus(plan) });
        found = (await Promise.all(plan.map((p) => lookup(p.source, p.query)))).filter((f) => f.source);
      }
      const parts = companionParts({ ...loc, notes, commentary, found, strict: config.lookupFirst && !deep,
        canLookUp: canLookUp(ai), deep, guide: guideText, passages, earlier, crossRefs });
      // Claude caches the stable part (sent as its own block); others get one prompt.
      const system = ai.provider === "anthropic"
        ? [{ role: "system", content: parts.stable }, { role: "system", content: parts.volatile }]
        : [{ role: "system", content: `${parts.stable}\n\n${parts.volatile}` }];
      const out = await answer(ai, [
        ...system,
        ...history,
        { role: "user", content: question },
      ], { onSentence: (text) => { if (said++ || !isPraise(text)) line({ say: text }); else said = 0; }, onStatus: (text) => line({ status: text }),
        deep, fallback: ai.provider === "ollama" ? null : config.local });
      if (isPraise(out.text.split(/(?<=[.!?])\s+/)[0] || "")) out.text = out.text.replace(/^[^.!?]*[.!?]\s*/, "");
      const sources = [...(commentary ? [commentary.source] : []), ...(guideText ? [`Scribe's study guide (${guide.model})`] : []),
        ...[...new Set(passages.map((p) => p.chapter))].map((c) => `${loc.index.title}, chapter ${c}`),
        ...crossRefs.filter((c) => out.text.includes(c.ref)).map((c) => `${loc.index.title}: ${c.ref}`),
        ...found.map((f) => f.source), ...out.sources];
      line({ done: true, reply: out.text, sources, deep: ai === config.deep });
    } catch (err) {
      console.error("ask:", err.message);
      line({ error: err.message });
    }
    res.end();
    return STREAMED;
  },
  // Close a conversation: summarize it and append it to the chapter's ledger.
  "POST /api/close": async (_, body) => {
    const loc = locate(body);
    const history = (body.history || []).filter((m) => m.role === "user" || m.role === "assistant");
    if (!history.some((m) => m.role === "user")) return { saved: false };
    let summary = {};
    try {
      const transcript = history.map((m) => `${m.role === "user" ? "Listener" : "Scribe"}: ${m.content}`).join("\n");
      const msgs = [{ role: "system", content: summaryPrompt(loc) }, { role: "user", content: transcript }];
      // Claude writes the notes too when it answers; the local model if it cannot be reached.
      summary = await chatJson(config.ai, msgs, SUMMARY_SCHEMA)
        .catch((err) => { if (config.ai.provider === "ollama") throw err; console.error("summary:", err.message); return chatJson(config.local, msgs); });
    } catch (err) {
      console.error("summary failed, saving the transcript only:", err.message);
    }
    if (summary.worth_saving === false) return { saved: false };
    const ref = loc.index.unit === "verse" ? `${loc.book.name} ${loc.chapter}:${loc.verse}` : `${loc.book.name} ${loc.chapter}.${loc.verse}`;
    const file = appendEntry({
      library: config.library, ...loc,
      entry: { ref, date: today(), ...pick(summary), sources: [...new Set(body.sources || [])].slice(0, 8), transcript: history },
    });
    if (body.sessionId) addNoteToSession(config.library, loc.index, String(body.sessionId), { ref, file: path.relative(config.library, file) });
    return { saved: true, file: path.relative(config.library, file) };
  },
};

// How far the study guide is: chapters written, and whether it is being written or waiting.
function guideState(t) {
  const total = t.books[0]?.chapters || 0;
  const guide = readGuide(config.library, t, { id: t.books[0]?.id, name: t.books[0]?.name, title: t.books[0]?.title });
  return { done: guide?.chapters?.length || 0, total, state: jobs.state(t.id) };
}

function pick(s) {
  const out = {};
  for (const k of ["question", "answer", "understanding", "open"]) if (typeof s[k] === "string" && s[k].trim()) out[k] = s[k].trim();
  const own = ownUnderstanding(out.understanding);
  if (own) out.understanding = own; else delete out.understanding;
  return out;
}

function serveStatic(res, urlPath) {
  const rel = decodeURIComponent(urlPath === "/" ? "/index.html" : urlPath);
  const file = path.normalize(path.join(APP, rel));
  if (!file.startsWith(APP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: "not found" });
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}

// The voice service (voice/service.py: Kokoro and Whisper, about 0.5 GB) starts when the app first
// asks for a voice and exits by itself after SCRIBE_VOICE_SERVICE_IDLE_MINUTES with no requests,
// so an idle Scribe holds only this server. SCRIBE_VOICE=always starts it with the server; off never.
const VOICE_PY = path.join(ROOT, "voice", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const voice = { child: null, starting: null, hooked: false, noted: false };
const voiceUp = () => fetch(new URL("/health", config.voice.url), { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);

// Resolves true once the voice service answers, starting it if needed. Requests that arrive while
// it loads all wait on the same start.
export function ensureVoice() {
  if (config.voice.mode === "off") return Promise.resolve(false);
  voice.starting ||= (async () => {
    if (await voiceUp()) return true;
    if (!fs.existsSync(VOICE_PY)) {
      if (!voice.noted) console.log("Voice: phone voices only (set up voice/ for Kokoro and Whisper, see the runbook)");
      voice.noted = true;
      return false;
    }
    if (!voice.child) {
      console.log("Voice: starting the voice service");
      const child = spawn(VOICE_PY, [path.join(ROOT, "voice", "service.py")], { stdio: ["ignore", "inherit", "inherit"] });
      voice.child = child;
      child.on("exit", (code) => {
        if (voice.child === child) voice.child = null;
        if (code) console.error(`Voice service stopped (exit ${code}); it starts again on the next request`);
      });
      if (!voice.hooked) {
        voice.hooked = true;
        for (const sig of ["SIGINT", "SIGTERM", "exit"]) process.once(sig, () => { voice.child?.kill(); if (sig !== "exit") process.exit(0); });
      }
    }
    for (let i = 0; i < 240 && voice.child; i++) {
      if (await voiceUp()) return true;
      await new Promise((r) => setTimeout(r, 500));
    }
    return voiceUp();
  })().finally(() => { voice.starting = null; });
  return voice.starting;
}

function readRaw(req, limit = 6_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Forwards /api/voice/* to the voice service, starting it first if it is not running. The reply
// streams (audio is large). If the service exits just as a request arrives, it is started again
// and the request is sent once more.
async function proxyVoice(req, res, url) {
  const target = new URL(url.pathname.slice("/api/voice".length) + url.search, config.voice.url);
  let body;
  try { body = req.method === "POST" ? await readRaw(req) : null; } catch { return send(res, 413, { error: "too large" }); }
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!(await ensureVoice())) return send(res, 503, { error: "voice service not running" });
    const done = await new Promise((resolve) => {
      const up = http.request(target, { method: req.method, headers: { "content-type": req.headers["content-type"] || "application/json",
        ...(body ? { "content-length": body.length } : {}) } }, (vr) => {
        res.writeHead(vr.statusCode, { "content-type": vr.headers["content-type"] || "application/json", "cache-control": "no-store",
          ...(vr.headers["x-scribe-marks"] ? { "x-scribe-marks": vr.headers["x-scribe-marks"] } : {}),
          ...(vr.headers["content-length"] ? { "content-length": vr.headers["content-length"] } : {}) });
        vr.pipe(res);
        resolve(true);
      });
      up.on("error", (e) => {
        if (res.headersSent) { res.end(); return resolve(true); }
        resolve(["ECONNREFUSED", "ECONNRESET"].includes(e.code) ? false : (send(res, 503, { error: "voice service not running" }), true));
      });
      up.end(body || undefined);
    });
    if (done) return;
  }
  send(res, 503, { error: "voice service not running" });
}

export function createServer(tls = null) {
  const handle = async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/voice/")) return proxyVoice(req, res, url);
    if (req.method === "POST" && url.pathname === "/api/import") return importUpload(req, res, url);
    if (req.method === "GET" && url.pathname === "/api/audio") return streamAudio(req, res, url.searchParams.get("text") || "");
    // A book's cover picture (saved at import). 404 means the app draws one.
    if (url.pathname === "/api/cover") {
      const file = coverFile(config.texts, url.searchParams.get("text") || "");
      if (!file) return send(res, 404, { error: "no cover" });
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "max-age=3600" });
      return fs.createReadStream(file).pipe(res);
    }
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) return req.method === "GET" ? serveStatic(res, url.pathname) : send(res, 404, { error: "not found" });
    try {
      const body = req.method === "POST" ? await readJson(req) : null;
      const out = await handler(url.searchParams, body, res);
      if (out !== STREAMED) send(res, 200, out);
    } catch (err) {
      console.error(req.method, url.pathname, err.message);
      if (!res.headersSent) send(res, 500, { error: err.message });
      else res.end();
    }
  };
  return tls ? https.createServer(tls, handle) : http.createServer(handle);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(ROOT, "server", "server.mjs")) {
  const texts = listTexts(config.texts);
  if (!texts.length) console.warn("No texts found. Run: py -3 texts/build_bible.py");
  if (config.voice.mode === "always") ensureVoice();
  jobs.resume();
  abJobs.resume();
  createServer().listen(config.port, config.host, () => {
    console.log(`Scribe on http://${config.host === "0.0.0.0" ? "localhost" : config.host}:${config.port}`);
    console.log(`Library: ${config.library}`);
    console.log(`AI: ${config.ai.provider} ${config.ai.model}`);
  });
  const h = config.https;
  if (h.port && h.cert && h.key) {
    createServer({ cert: fs.readFileSync(h.cert), key: fs.readFileSync(h.key) })
      .listen(h.port, h.host, () => console.log(`HTTPS for the phone on port ${h.port} (${h.host})`))
      .on("error", (e) => console.error(`HTTPS listener failed: ${e.message}`));
  }
}
