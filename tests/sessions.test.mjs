import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startSession, updateSession, addNoteToSession, readSessions, reviewData } from "../server/lib/sessions.mjs";
import { appendEntry } from "../server/lib/ledger.mjs";

const index = { title: "Bible", books: [
  { id: "gen", name: "Genesis", order: 1, section: "Old Testament", chapters: 50 },
  { id: "exo", name: "Exodus", order: 2, section: "Old Testament", chapters: 40 },
] };

test("sessions are counted per book, and only once someone listened or asked", () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-sessions-"));
  const a = startSession(lib, index, { bookId: "gen", chapter: 50, verse: 20 });
  updateSession(lib, index, { id: a, bookId: "exo", chapter: 1, verse: 5, readingSec: 900, questions: 1, books: ["gen", "exo"] });
  // A late, older report does not move anything backwards.
  updateSession(lib, index, { id: a, bookId: "exo", chapter: 1, verse: 5, readingSec: 300, questions: 0 });
  addNoteToSession(lib, index, a, { ref: "Genesis 50:20", file: "x" });
  const b = startSession(lib, index, { bookId: "gen", chapter: 1, verse: 1 }); // opened and closed at once
  updateSession(lib, index, { id: b, action: "end", bookId: "gen", chapter: 1, verse: 1, readingSec: 10 });

  const s = readSessions(lib, index);
  assert.equal(s.length, 2);
  assert.equal(s[0].readingSec, 900);
  assert.equal(s[0].questions, 1);
  assert.deepEqual(s[0].books, ["gen", "exo"]);
  assert.equal(s[1].ended, true);

  appendEntry({ library: lib, index, book: { ...index.books[0], chapters: { length: 50 } }, chapter: 50,
    entry: { ref: "Genesis 50:20", date: "2026-12-10", question: "q", answer: "a", transcript: [] } });
  const r = reviewData(lib, index);
  const gen = r.books.find((x) => x.id === "gen"), exo = r.books.find((x) => x.id === "exo");
  assert.equal(gen.sessions, 1);
  assert.equal(exo.sessions, 1);
  assert.equal(gen.entries, 1);
  assert.deepEqual(gen.notedChapters, [{ chapter: 50, entries: 1 }]);
  assert.equal(r.sessions.length, 1);
});
