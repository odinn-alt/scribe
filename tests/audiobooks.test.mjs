// Audiobook mode: timed text into paragraphs and chapters, and books that carry their timings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toParagraphs, buildChapters } from "../server/lib/audiobooks.mjs";
import { toScribe } from "../server/lib/importer.mjs";

const seg = (s, t, len = 4) => ({ s, e: s + len, t });

test("timed text becomes paragraphs at pauses, keeping when each is spoken", () => {
  const long = "word ".repeat(50).trim() + ".";
  const paras = toParagraphs([seg(0, long), seg(4.2, long), seg(10, "After a pause."), seg(14.1, "Same paragraph.")]);
  assert.equal(paras.length, 2);
  assert.equal(paras[0].s, 0);
  assert.equal(paras[1].s, 10);
  assert.equal(paras[1].e, 18.1);
});

test("real chapter marks are used, and 'Chapter 3' marks get no made-up title", () => {
  const segs = [seg(0, "Opening credits."), seg(100, "First words."), seg(200, "Second words."), seg(300, "Third words.")];
  const marks = [{ start: 0, title: "Opening Credits" }, { start: 90, title: "Chapter 1" }, { start: 190, title: "The Storm" }, { start: 290, title: "Chapter 3" }];
  const ch = buildChapters({ segments: segs, marks, duration: 400 });
  assert.deepEqual(ch.map((c) => c.title), ["Opening Credits", "", "The Storm", ""]);
  assert.equal(ch[2].paragraphs[0].t, "Second words.");
});

test("without useful marks, spoken headings make the chapters", () => {
  const segs = [seg(0, "Anthem, by Ayn Rand."), seg(10, "Part One."), seg(16, "It is a sin to write this."),
    seg(500, "Part Two."), seg(506, "We lie here."), seg(900, "Part Three."), seg(906, "We are alone.")];
  const ch = buildChapters({ segments: segs, marks: [{ start: 0, title: "Chapter 1" }], duration: 1000 });
  assert.equal(ch.length, 3, "the title read first joins Part One");
  assert.deepEqual(ch.map((c) => c.title), ["", "", ""]);
  assert.match(ch[0].paragraphs[0].t, /^Anthem, by Ayn Rand\. It is a sin/);
  assert.equal(ch[1].paragraphs[0].t, "We lie here.");
});

test("a heading at the start of a piece of speech starts a chapter and is taken off its words", () => {
  const segs = [seg(0, "This is Audible."), seg(17, "Chapter One"), seg(21, "It is a sin."), seg(2249, "Chapter 2, Liberty 5-3000."),
    seg(3800, "Chapter 3, we have discovered a new power."), seg(5000, "Prologue. Long ago."), seg(5100, "the first chapter in the new history")];
  const ch = buildChapters({ segments: segs, marks: [], duration: 6000 });
  assert.equal(ch.length, 4);
  assert.equal(ch[1].paragraphs[0].t, "Liberty 5-3000.");
  assert.equal(ch[2].paragraphs[0].t.startsWith("we have discovered"), true);
  assert.equal(ch[3].title, "Prologue");
});

test("an audiobook's paragraphs keep their times in the saved book", () => {
  const { index, book } = toScribe({ id: "x", title: "X", chapters: [{ title: "", paragraphs: [{ t: "Hello.", s: 1, e: 2 }] }], audio: { duration: 2 } });
  assert.deepEqual(book.chapters[0][0], { n: 1, t: "Hello.", s: 1, e: 2 });
  assert.equal(index.audio.duration, 2);
});
