// Texts live in texts/build/<textId>/index.json plus one JSON file per book.
import fs from "node:fs";
import path from "node:path";

const SAFE = /^[a-z0-9-]+$/;

export function listTexts(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((d) => SAFE.test(d) && fs.existsSync(path.join(dir, d, "index.json")))
    .map((d) => readIndex(dir, d));
}

export function readIndex(dir, textId) {
  if (!SAFE.test(textId)) throw new Error("bad text id");
  return JSON.parse(fs.readFileSync(path.join(dir, textId, "index.json"), "utf8"));
}

export function readBook(dir, textId, bookId) {
  if (!SAFE.test(textId) || !SAFE.test(bookId)) throw new Error("bad id");
  return JSON.parse(fs.readFileSync(path.join(dir, textId, `${bookId}.json`), "utf8"));
}

// How many verses or paragraphs each chapter has, for "how far through" bars. Cached per text.
const sizeCache = new Map();
export function textSizes(dir, textId) {
  const index = readIndex(dir, textId);
  const key = `${textId}:${index.books.length}`;
  if (!sizeCache.has(key)) {
    const books = index.books.map((b) => ({ id: b.id, chapters: readBook(dir, textId, b.id).chapters.map((c) => c.length) }));
    sizeCache.set(key, { books, total: books.reduce((n, b) => n + b.chapters.reduce((a, c) => a + c, 0), 0) });
  }
  return sizeCache.get(key);
}

// Share of the whole text before this place, 0 to 1.
export function fractionAt(sizes, { bookId, chapter = 1, verse = 0 }) {
  let before = 0;
  for (const b of sizes.books) {
    if (b.id === bookId) {
      before += b.chapters.slice(0, chapter - 1).reduce((a, c) => a + c, 0) + verse;
      return sizes.total ? Math.min(1, before / sizes.total) : 0;
    }
    before += b.chapters.reduce((a, c) => a + c, 0);
  }
  return 0;
}

// A cover picture saved at import (cover.jpg or cover.png), or null.
export function coverFile(dir, textId) {
  if (!SAFE.test(textId)) return null;
  for (const ext of ["jpg", "jpeg", "png", "webp"]) {
    const f = path.join(dir, textId, `cover.${ext}`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}
