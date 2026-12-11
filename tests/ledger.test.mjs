import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendEntry, chapterPath, readChapterNotes } from "../server/lib/ledger.mjs";

const index = { title: "Bible", edition: "Test edition", books: Array.from({ length: 73 }) };
const book = { name: "Genesis", order: 1, section: "Old Testament", chapters: Array.from({ length: 50 }) };
const psalms = { name: "Psalms", order: 23, section: "Old Testament", chapters: Array.from({ length: 150 }) };

test("chapter files sort in canon order", () => {
  assert.equal(chapterPath("L", index, book, 1), path.join("L", "Bible", "Old Testament", "01 Genesis", "ch01.md"));
  assert.equal(path.basename(chapterPath("L", index, psalms, 23)), "ch023.md");
});

test("entries append and never overwrite", () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-"));
  const entry = (q) => ({ ref: "Genesis 1:26", date: "2026-12-09", question: q, answer: "A.", understanding: "U.",
    transcript: [{ role: "user", content: q }, { role: "assistant", content: "A." }] });
  const file = appendEntry({ library, index, book, chapter: 1, entry: entry("First?") });
  appendEntry({ library, index, book, chapter: 1, entry: entry("Second?") });
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^# Genesis 1/);
  assert.ok(text.indexOf("First?") < text.indexOf("Second?"));
  const overview = fs.readFileSync(path.join(library, "Bible", "_overview.md"), "utf8");
  assert.equal(overview.match(/Genesis 1:26/g).length, 2);
  assert.doesNotMatch(readChapterNotes({ library, index, book, chapter: 1 }), /<details>/);
  fs.rmSync(library, { recursive: true });
});
