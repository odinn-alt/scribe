// Listening sessions: when, how long, where from and to, questions asked, notes filed.
// One JSON file per text in the library: <library>/<Text>/_sessions.json.
// A session counts toward every book it read in.
import fs from "node:fs";
import path from "node:path";
import { chapterPath } from "./ledger.mjs";

const fileFor = (library, index) => path.join(library, index.title, "_sessions.json");

export function readSessions(library, index) {
  try { return JSON.parse(fs.readFileSync(fileFor(library, index), "utf8")); } catch { return []; }
}

function writeSessions(library, index, list) {
  const file = fileFor(library, index);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify(list, null, 1), "utf8");
  fs.renameSync(file + ".tmp", file);
}

const place = (b) => ({ bookId: String(b.bookId), chapter: Number(b.chapter) || 1, verse: Number(b.verse) || 1 });

export function startSession(library, index, body, now = new Date()) {
  const list = readSessions(library, index);
  const id = `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}-${Math.random().toString(36).slice(2, 6)}`;
  list.push({ id, startedAt: now.toISOString(), endedAt: now.toISOString(), from: place(body), to: place(body),
    books: [String(body.bookId)], readingSec: 0, questions: 0, notes: [], ended: false });
  writeSessions(library, index, list);
  return id;
}

// Progress reports only move forward: a late or repeated report never undoes a newer one.
export function updateSession(library, index, body, now = new Date()) {
  const list = readSessions(library, index);
  const s = list.find((x) => x.id === body.id);
  if (!s) return false;
  s.endedAt = now.toISOString();
  s.to = place(body);
  s.books = [...new Set([...s.books, ...(body.books || []).map(String), String(body.bookId)])];
  s.readingSec = Math.max(s.readingSec, Math.round(Number(body.readingSec) || 0));
  s.questions = Math.max(s.questions, Number(body.questions) || 0);
  if (body.action === "end") s.ended = true;
  writeSessions(library, index, list);
  return true;
}

export function addNoteToSession(library, index, id, note) {
  const list = readSessions(library, index);
  const s = list.find((x) => x.id === id);
  if (!s) return;
  s.notes.push(note);
  writeSessions(library, index, list);
}

// A session counts once someone actually listened (a minute) or asked something.
export const counts = (s) => s.readingSec >= 60 || s.questions > 0 || s.notes.length > 0;

// Per book: sessions, listening time, notes filed (entries in its chapter files), last read.
export function reviewData(library, index) {
  const sessions = readSessions(library, index).filter(counts);
  const books = index.books.map((b) => {
    const mine = sessions.filter((s) => s.books.includes(b.id));
    const dir = path.dirname(chapterPath(library, index, { ...b, chapters: { length: b.chapters } }, 1));
    const chapters = [];
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir).filter((f) => /^ch\d+\.md$/.test(f)).sort()) {
        const md = fs.readFileSync(path.join(dir, f), "utf8");
        chapters.push({ chapter: Number(f.slice(2, -3)), entries: (md.match(/^### /gm) || []).length });
      }
    }
    return {
      id: b.id, name: b.name, section: b.section, chapters: b.chapters,
      sessions: mine.length, readingSec: mine.reduce((a, s) => a + s.readingSec, 0),
      questions: mine.reduce((a, s) => a + s.questions, 0),
      entries: chapters.reduce((a, c) => a + c.entries, 0), notedChapters: chapters,
      lastRead: mine.length ? mine[mine.length - 1].endedAt : null,
    };
  });
  return { title: index.title, edition: index.edition, books, sessions: sessions.slice(-40).reverse() };
}

// Every chapter file of one book, in order, for reading back at the desk.
export function bookNotes(library, index, book) {
  const out = [];
  for (let c = 1; c <= book.chapters.length; c++) {
    const file = chapterPath(library, index, book, c);
    if (fs.existsSync(file)) out.push({ chapter: c, markdown: fs.readFileSync(file, "utf8") });
  }
  return out;
}
