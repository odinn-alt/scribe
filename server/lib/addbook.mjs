// Adding a book from the app: a file (.epub, .txt, .pdf) or a free book from Project Gutenberg.
// The book is saved into texts/build/<id>/ (gitignored, stays on this computer) and its study
// guide is written afterwards, one book at a time, by texts/study_book.mjs (see jobs below).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { chaptersFromEpub, chaptersFromText, toScribe, slug } from "./importer.mjs";

// ---------- reading a file ----------
export const BOOK_TYPES = ["epub", "txt", "pdf"];

export async function parseBook(name, buf, { pdftotext = "pdftotext", words = null } = {}) {
  const ext = path.extname(name).slice(1).toLowerCase();
  const fallback = path.basename(name).replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
  let parsed;
  if (ext === "epub") parsed = chaptersFromEpub(buf);
  else if (ext === "txt") {
    const text = buf.toString("utf8");
    parsed = { title: text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() || "", author: text.match(/^Author:\s*(.+)$/m)?.[1]?.trim() || "",
      chapters: chaptersFromText(text) };
  } else if (ext === "pdf") {
    const text = await pdfText(buf, pdftotext);
    if (text.replace(/\s/g, "").length < 500) throw new Error("This PDF has no text in it (it is probably scanned pages). Try an EPUB or text version.");
    parsed = { title: "", author: "", chapters: chaptersFromText(cleanPdfText(text, { words })) };
  } else throw new Error(`Scribe can add .epub, .txt and .pdf files, not .${ext || "?"}`);
  parsed.title ||= fallback;
  if (!parsed.chapters.length) throw new Error("No chapters found in that file");
  return parsed;
}

// pdftotext comes with Poppler (and with Git for Windows). Pages come back separated by form feeds.
function pdfText(buf, exe) {
  const tmp = path.join(os.tmpdir(), `scribe-${process.pid}-${Date.now()}.pdf`);
  fs.writeFileSync(tmp, buf);
  return new Promise((resolve, reject) => {
    execFile(exe, ["-enc", "UTF-8", tmp, "-"], { maxBuffer: 200 * 1024 * 1024 }, (err, out) => {
      fs.rmSync(tmp, { force: true });
      if (err) reject(new Error(err.code === "ENOENT" ? "PDF needs pdftotext on the computer (set SCRIBE_PDFTOTEXT, see the runbook)" : `Could not read the PDF: ${err.message.split("\n")[0]}`));
      else resolve(out);
    });
  });
}

// Drops page numbers and running headers or footers, and joins words split across lines.
export function cleanPdfText(text, { words = null } = {}) {
  const pages = text.replace(/\r/g, "").split("\f").map((p) => p.split("\n"));
  const edge = (lines) => [...lines.filter((l) => l.trim()).slice(0, 2), ...lines.filter((l) => l.trim()).slice(-2)];
  const key = (l) => l.trim().replace(/\d+/g, "#").toLowerCase();
  const seen = new Map();
  for (const p of pages) for (const k of new Set(edge(p).map(key))) seen.set(k, (seen.get(k) || 0) + 1);
  const repeated = new Set([...seen].filter(([k, n]) => k && pages.length >= 6 && n >= pages.length * 0.3).map(([k]) => k));
  const body = pages.map((lines) => lines.filter((l) => {
    const t = l.trim();
    return !/^(page\s*)?[0-9ivxlc]+$/i.test(t) && !repeated.has(key(l));
  }).join("\n")).join("\n\n");
  return joinLineBreaks(body, { words });
}

// A word broken at a line end ("trans-/port") is joined, but a word that really has a hyphen
// ("sixty-/five") keeps it: joined, the voice stresses it wrongly ("sixtyfive" is heard as "six
// to five"). Kept when the book itself writes it with a hyphen more often than without, when the
// second part starts with a capital (Anglo-Saxon), when the word already has a hyphen
// (mother-in-law), for number words and for a few prefixes that always take one (self-, well-).
// When the book never uses the word again (short PDFs), a word list decides if there is one
// (texts/build_words.py): joined if the joined word is a word, kept if both halves are words.
const NUMBER = /^(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)$/i;
const DIGIT = /^(one|two|three|four|five|six|seven|eight|nine)$/i;
const PREFIX = /^(self|well|ill|all|half|ex|great|quasi|vice)$/i;
export function joinLineBreaks(text, { words = null } = {}) {
  const seen = new Map();
  for (const w of text.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) || []) seen.set(w, (seen.get(w) || 0) + 1);
  return text.replace(/([A-Za-z]+(?:-[A-Za-z]+)*)-[ \t]*\n\s*([A-Za-z]+)/g, (all, a, b) => {
    const last = a.split("-").at(-1);
    const hyphened = (seen.get(`${a}-${b}`.toLowerCase()) || 0), joined = (seen.get(`${a}${b}`.toLowerCase()) || 0);
    let keep = hyphened > joined || /^[A-Z]/.test(b) || a.includes("-") || (NUMBER.test(last) && DIGIT.test(b)) || PREFIX.test(a);
    if (!keep && !hyphened && !joined && words) keep = !isWord(words, `${a}${b}`) && isWord(words, a) && isWord(words, b);
    return keep ? `${a}-${b}` : `${a}${b}`;
  });
}

// A word in the list, or one of its plain endings (runs, carried, making, quickly).
export function isWord(words, w) {
  w = w.toLowerCase();
  if (words.has(w)) return true;
  const stems = [];
  for (const [end, add] of [["ies", "y"], ["ied", "y"], ["es", ""], ["s", ""], ["ed", ""], ["ed", "e"], ["ing", ""], ["ing", "e"], ["ly", ""], ["er", ""], ["ers", ""], ["est", ""]]) {
    if (w.endsWith(end) && w.length > end.length + 2) stems.push(w.slice(0, -end.length) + add);
  }
  return stems.some((s) => words.has(s));
}

// The word list from texts/build_words.py, or null when it has not been built.
let wordCache = { file: "", mtime: 0, words: null };
export function loadWords(textsDir) {
  const file = path.join(textsDir, "_words.txt");
  let mtime;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  if (wordCache.file !== file || wordCache.mtime !== mtime) {
    wordCache = { file, mtime, words: new Set(fs.readFileSync(file, "utf8").split("\n").map((w) => w.trim()).filter(Boolean)) };
  }
  return wordCache.words;
}

// ---------- saving it ----------
export function uniqueId(textsDir, title) {
  const base = slug(title).replace(/^(bible|haydock)$/, "$1-book");
  let id = base;
  for (let n = 2; fs.existsSync(path.join(textsDir, id)); n++) id = `${base.slice(0, 36)}-${n}`;
  return id;
}

export function saveBook(textsDir, { id, title, author, source, chapters, cover, audio = null }) {
  const { index, book } = toScribe({ id, title, author, source, chapters, audio });
  const dir = path.join(textsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(index, null, 1));
  fs.writeFileSync(path.join(dir, "book.json"), JSON.stringify(book));
  for (const old of fs.readdirSync(dir).filter((f) => /^cover\./.test(f))) fs.rmSync(path.join(dir, old));
  if (cover && ["jpg", "png", "webp"].includes(cover.ext)) fs.writeFileSync(path.join(dir, `cover.${cover.ext}`), cover.data);
  const words = book.chapters.flat().reduce((n, p) => n + p.t.split(" ").length, 0);
  return { id, title, author: author || "", chapters: book.chapters.length, words, cover: Boolean(cover), index, book };
}

// ---------- Project Gutenberg (free, public domain) ----------
// Gutenberg's own search feed (OPDS, an Atom list of books); then the EPUB with pictures.
const UA = { "user-agent": "Scribe/0.1 (personal reading companion)" };
const xml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");

export function parseGutenbergFeed(feed) {
  return [...String(feed).matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const gid = e.match(/<id>[^<]*\/ebooks\/(\d+)\.opds<\/id>/)?.[1];
    if (!gid) return null;
    return { gid: Number(gid), title: xml(e.match(/<title>([^<]*)<\/title>/)?.[1] || "").trim(),
      // Without an author, the feed puts the download count here instead.
      author: xml(e.match(/<content[^>]*>([^<]*)<\/content>/)?.[1] || "").trim().replace(/^[\d,]+ downloads$/i, ""),
      cover: `https://www.gutenberg.org/cache/epub/${gid}/pg${gid}.cover.medium.jpg` };
  }).filter((b) => b && b.title);
}

export async function searchGutenberg(query) {
  const q = String(query || "").trim().slice(0, 100);
  if (!q) return [];
  const res = await fetch(`https://www.gutenberg.org/ebooks/search.opds/?query=${encodeURIComponent(q)}`, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Gutenberg search failed (${res.status})`);
  return parseGutenbergFeed(await res.text()).slice(0, 15);
}

export async function fetchGutenberg(gid) {
  if (!/^\d{1,6}$/.test(String(gid))) throw new Error("bad Gutenberg number");
  const res = await fetch(`https://www.gutenberg.org/ebooks/${gid}.epub3.images`, { headers: UA, redirect: "follow", signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`Could not download that book (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

// ---------- study guide jobs ----------
// One at a time, queued in <library>/_jobs.json so a restart carries on.
// Questions come first. Guides and answers share one local model server, which answers one
// request at a time, so a question asked mid-guide used to wait for the chapter to finish and for
// the big model to be swapped out (about 90 seconds). Now any sign of a listener (a question, a
// listening session starting or reporting every 30 seconds) calls hold(): the guide being written
// is stopped at once (finished chapters are kept), onHold frees the model server, and the queue
// waits until nobody has been listening for `quietMs`. A session's end shortens the wait.
export function guideJobs({ library, root, log = console.log, quietMs = 3 * 60000, endedMs = 30000,
  onHold = () => {}, spawnGuide = (id) => spawn(process.execPath, [path.join(root, "texts", "study_book.mjs"), id, "--library", library], { stdio: "ignore", windowsHide: true }) }) {
  const file = path.join(library, "_jobs.json");
  const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; } };
  const write = (q) => { fs.mkdirSync(library, { recursive: true }); fs.writeFileSync(file, JSON.stringify(q)); };
  let running = null, child = null, heldUntil = 0, timer = null;
  const held = () => Date.now() < heldUntil;
  const wake = (ms) => { clearTimeout(timer); timer = setTimeout(next, ms + 50); timer.unref?.(); };
  function next() {
    if (running) return;
    if (held()) return wake(heldUntil - Date.now());
    const [id] = read();
    if (!id) return;
    running = id;
    log(`Study guide: writing "${id}"`);
    child = spawnGuide(id);
    const mine = child;
    const done = (why) => {
      if (running !== id) return;
      running = null; child = null;
      if (mine.paused) log(`Study guide: "${id}" paused for a listener`);
      else { log(`Study guide: "${id}" ${why}`); write(read().filter((x) => x !== id)); }
      next();
    };
    process.once("exit", () => mine.kill());
    child.on("exit", (code) => done(code === 0 ? "finished" : `stopped (${code})`));
    child.on("error", (e) => done(`failed: ${e.message}`));
  }
  return {
    add(id) { const q = read(); if (!q.includes(id)) write([...q, id]); next(); },
    state(id) { return running === id ? "writing" : read().includes(id) ? (held() ? "paused" : "waiting") : null; },
    // Takes a book out of the queue, stopping its guide if it is being written now.
    remove(id) { write(read().filter((x) => x !== id)); if (running === id) child?.kill(); },
    // Someone is listening or asking: stop the guide now and keep the queue waiting.
    hold({ ended = false } = {}) {
      const wasHeld = held(), wasRunning = Boolean(running);
      heldUntil = ended ? Date.now() + endedMs : Math.max(heldUntil, Date.now() + quietMs);
      if (running && child && !child.paused) { child.paused = true; child.kill(); }
      // Free the model server once, when the hold starts (not on every 30-second report).
      if (!ended && (!wasHeld || wasRunning)) onHold();
      wake(heldUntil - Date.now());
    },
    resume: next,
  };
}

// ---------- removing a book ----------
// Moves the book's text to texts/build/_removed/ (the shelf ignores it; it can be moved back).
// Notes, sessions and the study guide in the library are kept. The Bible cannot be removed here.
export function removeBook(textsDir, id) {
  if (!/^[a-z0-9-]+$/.test(String(id)) || !fs.existsSync(path.join(textsDir, id, "index.json"))) throw new Error("No such book");
  if (id === "bible" || id === "haydock") throw new Error("The Bible stays in Scribe");
  const bin = path.join(textsDir, "_removed");
  fs.mkdirSync(bin, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  const to = path.join(bin, `${id}-${stamp}`);
  fs.renameSync(path.join(textsDir, id), to);
  return to;
}
