// Audiobook mode: your own audiobooks (.m4b, .m4a, .mp3), played with their real narrator.
// Adding one: copy the file to this computer, write out its words with timings (voice/transcribe.py,
// Whisper, on this computer), find the chapters, and save it as a book whose paragraphs carry the
// time they are spoken (s, e in seconds). The app plays the audio and follows along in the text;
// questions, notes and the study guide work from the text as for any other book.
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { saveBook, uniqueId } from "./addbook.mjs";
import { listTexts } from "./texts.mjs";

const AUDIO = /\.(m4b|m4a|mp3)$/i;
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`; // a single-quoted shell word (for ssh)

// ---------- where the audiobooks are: a folder, or a folder on another machine over ssh ----------
export function audiobookSource({ dir, ssh, key }) {
  const sshArgs = (cmd) => [...(key ? ["-i", key] : []), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ssh, cmd];
  const once = (cmd) => new Promise((resolve, reject) =>
    execFile("ssh", sshArgs(cmd), { maxBuffer: 10 * 1024 * 1024, timeout: 30000 }, (err, out) => (err ? reject(new Error(`audiobook folder: ${err.message.split("\n")[0]}`)) : resolve(out))));
  // ssh now and then refuses a second connection while a copy is running: try again shortly.
  const run = (cmd) => once(cmd).catch(() => new Promise((r) => setTimeout(r, 3000)).then(() => once(cmd)));
  return {
    ready: Boolean(dir),
    // One entry per book folder: its largest audio file.
    async list() {
      let files;
      if (ssh) {
        const out = await run(`cd ${q(dir)} && find . -mindepth 2 -maxdepth 2 -type f \\( -iname '*.m4b' -o -iname '*.m4a' -o -iname '*.mp3' \\) -printf '%P\\t%s\\n'`);
        files = out.split("\n").filter(Boolean).map((l) => { const [p, size] = l.split("\t"); return { rel: p, size: Number(size) }; });
      } else {
        files = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) =>
          fs.readdirSync(path.join(dir, d.name)).filter((f) => AUDIO.test(f)).map((f) => ({ rel: `${d.name}/${f}`, size: fs.statSync(path.join(dir, d.name, f)).size })));
      }
      const byFolder = new Map();
      for (const f of files) {
        const folder = f.rel.split("/")[0];
        if (!byFolder.has(folder) || byFolder.get(folder).size < f.size) byFolder.set(folder, { folder, file: f.rel.split("/").slice(1).join("/"), size: f.size });
      }
      return [...byFolder.values()].map((b) => ({ ...b, title: b.folder.replace(/\s*\[[^\]]+\]\s*$/, "").trim() }))
        .sort((a, b) => a.title.localeCompare(b.title));
    },
    // Copies one book's audio file to `dest`, reporting the share copied.
    copy({ folder, file, size }, dest, onProgress = () => {}) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.part`;
      if (!ssh) {
        return fs.promises.copyFile(path.join(dir, folder, file), tmp).then(() => fs.renameSync(tmp, dest));
      }
      return new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        const child = spawn("ssh", sshArgs(`cat ${q(`${dir}/${folder}/${file}`)}`), { windowsHide: true });
        let got = 0, err = "";
        child.stdout.on("data", (c) => { got += c.length; onProgress(Math.min(1, got / (size || 1))); });
        child.stdout.pipe(out);
        child.stderr.on("data", (c) => (err += c));
        child.on("error", reject);
        child.on("close", (code) => out.end(() => {
          if (code === 0 && got > 0) { fs.renameSync(tmp, dest); resolve(); }
          else { fs.rmSync(tmp, { force: true }); reject(new Error(`copy failed: ${err.trim() || code}`)); }
        }));
      });
    },
  };
}

// ---------- the file itself: chapters, title, cover ----------
export function probe(ffprobe, file) {
  return new Promise((resolve, reject) => execFile(ffprobe, ["-v", "error", "-show_chapters", "-show_entries", "format=duration:format_tags",
    "-of", "json", file], { maxBuffer: 20 * 1024 * 1024 }, (err, out) => {
    if (err) return reject(new Error(`Could not read the audio file: ${err.message.split("\n")[0]}`));
    const j = JSON.parse(out), tags = Object.fromEntries(Object.entries(j.format?.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));
    resolve({ duration: Number(j.format?.duration || 0), title: tags.title || tags.album || "", author: tags.artist || tags.album_artist || "",
      narrator: tags.composer || "", chapters: (j.chapters || []).map((c) => ({ start: Number(c.start_time), end: Number(c.end_time), title: c.tags?.title || "" })) });
  }));
}

export function extractCover(ffmpeg, file, dest) {
  return new Promise((resolve) => execFile(ffmpeg, ["-v", "error", "-y", "-i", file, "-map", "0:v:0", "-frames:v", "1", "-c", "copy", dest],
    (err) => resolve(!err && fs.existsSync(dest) && fs.statSync(dest).size > 1000)));
}

// ---------- from timed text to chapters of paragraphs ----------
// A heading at the start of a piece of speech: "Chapter 7. It is dark here..." or "Part One".
const NUM = "[0-9]+|[ivxlc]+|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?";
const HEAD_START = new RegExp(`^((?:chapter|part|record|book|letter)\\s+(?:${NUM})|prologue|epilogue)\\b[.,:!]?\\s*`, "i");
const GENERIC = /^(chapter|track|part)\s*\d+$/i;
const headingOf = (t) => t.trim().match(HEAD_START);

// Segments (s, e, t) become paragraphs: a new one after a pause, or when one grows long.
export function toParagraphs(segments) {
  const out = [];
  let cur = null;
  segments.forEach((seg, i) => {
    if (!cur) cur = { s: seg.s, e: seg.e, t: seg.t };
    else { cur.t += ` ${seg.t}`; cur.e = seg.e; }
    const next = segments[i + 1];
    const gap = next ? next.s - seg.e : 99;
    const ends = /[.!?"'”’]$/.test(seg.t);
    if (!next || (gap > 1.2 && cur.t.length > 200) || (ends && cur.t.length > 650) || cur.t.length > 1400) { out.push(cur); cur = null; }
  });
  return out;
}

// Chapters from the file's own chapter marks when they look real; otherwise from spoken headings
// ("Chapter Three", "Part One"); otherwise about every 25 minutes at a pause.
export function buildChapters({ segments, marks = [], duration = 0 }) {
  let cuts = [];
  const real = marks.length >= 3 && duration / marks.length < 2.5 * 3600;
  if (real) cuts = marks.map((m) => ({ at: m.start, title: GENERIC.test(m.title.replace(/\s+/g, " ").trim()) ? "" : m.title }));
  else {
    const spoken = segments.filter((s) => headingOf(s.t));
    // Credits and a title read before the first heading join the first chapter if they are short.
    if (spoken.length >= 3) cuts = spoken.map((s, i) => ({ at: i === 0 && s.s < 180 ? 0 : s.s - 0.05, title: "" }));
    else for (let t = 0; t < (duration || segments.at(-1)?.e || 0); t += 25 * 60) cuts.push({ at: t, title: "" });
  }
  if (!cuts.length || cuts[0].at > 0.5) cuts.unshift({ at: 0, title: "" });
  const chapters = cuts.map((c, i) => ({ title: c.title, from: c.at, to: cuts[i + 1]?.at ?? Infinity, segs: [] }));
  let k = 0;
  for (const seg of segments) {
    while (k < chapters.length - 1 && seg.s >= chapters[k].to) k++;
    chapters[k].segs.push(seg);
  }
  // The spoken heading is taken off the chapter's first words (the app shows "Chapter 7" itself);
  // a named one ("Prologue") becomes the title.
  return chapters.filter((c) => c.segs.length).map((c) => {
    let segs = c.segs, title = c.title;
    const j = segs.slice(0, 4).findIndex((s) => headingOf(s.t));
    if (j >= 0) {
      const h = headingOf(segs[j].t), name = h[1].trim();
      if (!title && !/^(chapter|part|record|book|letter)\b/i.test(name)) title = name.charAt(0).toUpperCase() + name.slice(1);
      const rest = segs[j].t.trim().slice(h[0].length).trim();
      segs = [...segs.slice(0, j), ...(rest ? [{ ...segs[j], t: rest }] : []), ...segs.slice(j + 1)];
    }
    return { title, paragraphs: toParagraphs(segs) };
  });
}

// ---------- the queue: one audiobook at a time, carried on after a restart ----------
export function audiobookJobs({ library, texts, cache, source, ffmpeg, ffprobe, python, root, device = "cpu", onAdded, log = console.log }) {
  const file = path.join(library, "_audiobooks.json");
  const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; } };
  const write = (q2) => { fs.mkdirSync(library, { recursive: true }); fs.writeFileSync(file, JSON.stringify(q2)); };
  const status = new Map(); // folder -> { stage, progress, error }
  let busy = false;

  const transcribe = (audio, out, onProgress) => new Promise((resolve, reject) => {
    const child = spawn(python, [path.join(root, "voice", "transcribe.py"), audio, out, "--device", device, "--ffmpeg", ffmpeg], { windowsHide: true });
    let err = "";
    child.stdout.on("data", (c) => { for (const m of String(c).matchAll(/progress ([\d.]+)/g)) onProgress(Number(m[1])); });
    child.stderr.on("data", (c) => (err = (err + c).slice(-2000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`transcribing failed: ${err.trim().split("\n").pop() || code}`))));
  });

  async function prepare(job) {
    const set = (stage, progress = 0) => status.set(job.folder, { title: job.title, stage, progress });
    const base = job.folder.replace(/[^\w.-]+/g, "_").slice(0, 80);
    const audio = path.join(cache, `${base}${path.extname(job.file).toLowerCase()}`);
    const timed = path.join(cache, `${base}.words.json`);
    if (!fs.existsSync(audio)) { set("copying"); await source.copy(job, audio, (p) => set("copying", p)); }
    const info = await probe(ffprobe, audio);
    if (!fs.existsSync(timed)) { set("transcribing"); await transcribe(audio, timed, (p) => set("transcribing", p)); }
    set("finishing", 1);
    const { segments, duration } = JSON.parse(fs.readFileSync(timed, "utf8"));
    const chapters = buildChapters({ segments, marks: info.chapters, duration: info.duration || duration });
    let title = (info.title || job.title).replace(/\s*\(Unabridged\)\s*$/i, "").trim();
    // The title names the notes folder: an audiobook of a book already on the shelf gets its own.
    if (listTexts(texts).some((t) => t.title.toLowerCase() === title.toLowerCase())) title = `${title} (Audiobook)`;
    const id = uniqueId(texts, title);
    const coverFile = path.join(cache, `${base}.cover.jpg`);
    const cover = (await extractCover(ffmpeg, audio, coverFile)) ? { ext: "jpg", data: fs.readFileSync(coverFile) } : null;
    const saved = saveBook(texts, { id, title, author: info.author, source: `audiobook: ${job.folder}`, chapters, cover,
      audio: { duration: info.duration || duration, narrator: info.narrator } });
    fs.writeFileSync(path.join(texts, id, "audio.json"), JSON.stringify({ file: audio, folder: job.folder }, null, 1));
    log(`Audiobook ready: "${title}" (${saved.chapters} chapters) as ${id}`);
    onAdded?.(saved);
  }

  async function next() {
    if (busy) return;
    const [job] = read();
    if (!job) return;
    busy = true;
    try { await prepare(job); status.delete(job.folder); }
    catch (e) { log(`Audiobook "${job.title}": ${e.message}`); status.set(job.folder, { title: job.title, stage: "failed", progress: 0, error: e.message }); }
    write(read().filter((j) => j.folder !== job.folder));
    busy = false;
    next();
  }

  return {
    add(job) { const q2 = read(); if (!q2.some((j) => j.folder === job.folder)) write([...q2, job]); status.delete(job.folder); next(); },
    // Books being prepared or waiting, for the shelf.
    list() {
      const queued = read();
      return [...queued.map((j) => ({ folder: j.folder, title: j.title, ...(status.get(j.folder) || { stage: "waiting", progress: 0 }) })),
        ...[...status].filter(([f, s]) => s.stage === "failed" && !queued.some((j) => j.folder === f)).map(([folder, s]) => ({ folder, ...s }))];
    },
    resume: next,
  };
}

// Which added books came from which audiobook folder.
export function addedAudiobooks(texts) {
  const out = new Map();
  if (!fs.existsSync(texts)) return out;
  for (const d of fs.readdirSync(texts)) {
    try { out.set(JSON.parse(fs.readFileSync(path.join(texts, d, "audio.json"), "utf8")).folder, d); } catch {}
  }
  return out;
}

export function audioFile(texts, id) {
  if (!/^[a-z0-9-]+$/.test(String(id))) return null;
  try { const f = JSON.parse(fs.readFileSync(path.join(texts, id, "audio.json"), "utf8")).file; return fs.existsSync(f) ? f : null; } catch { return null; }
}
