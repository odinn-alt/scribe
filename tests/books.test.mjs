// Imported books: parsing a text file, the spoken script for a novel, and spoiler-safe context.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readBookFile, toScribe, chaptersFromText, slug } from "../server/lib/importer.mjs";
import { guideContext, searchBook } from "../server/lib/study.mjs";
import { planPassage, resumeLine } from "../app/narration.js";
import { chapterPath } from "../server/lib/ledger.mjs";

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "the-lantern-keeper.txt");

test("a text file becomes chapters of paragraphs, skipping the contents page", () => {
  const b = readBookFile(fixture);
  assert.equal(b.title, "The Lantern Keeper");
  assert.equal(b.chapters.length, 3);
  assert.deepEqual(b.chapters.map((c) => c.title), ["The Storm", "The Stranger", "The Light"]);
  assert.match(b.chapters[0].paragraphs[0], /^Maren Holt had kept the lantern/);
  assert.ok(!b.chapters[2].paragraphs.some((p) => /THE END/.test(p)));
  // Wrapped lines inside a paragraph are joined.
  assert.ok(b.chapters[0].paragraphs.every((p) => !p.includes("\n")));
});

test("no chapter headings: cut into parts of about 4000 words", () => {
  const para = "word ".repeat(500).trim();
  const chapters = chaptersFromText(Array(20).fill(para).join("\n\n"));
  assert.equal(chapters.length, 3);
});

test("a novel's narration: title and author once, chapter titles, no verse numbers", () => {
  const b = readBookFile(fixture);
  const { index, book } = toScribe({ id: slug(b.title), title: b.title, author: b.author, chapters: b.chapters });
  const p = planPassage({ index, book, chapter: 1, start: 0, reason: "start" });
  const said = p.segments.map((s) => s.text);
  assert.equal(said[0], "The Lantern Keeper. By Scribe Test Fixture.");
  assert.equal(said[1], "Chapter One. The Storm.");
  assert.ok(!said.slice(2).some((t) => t === "The Lantern Keeper."));
  const mid = planPassage({ index, book, chapter: 2, start: 3, reason: "start" });
  assert.equal(mid.segments[0].text, "Chapter two, continued.");
  assert.doesNotMatch(resumeLine({ book, chapter: 2, verse: 4, long: true, unit: "paragraph" }).text, /verse/);
  // Notes for a one-book text sit straight in its folder.
  assert.equal(chapterPath("L", index, book, 2), path.join("L", "The Lantern Keeper", "ch02.md"));
});

test("answers about a novel only see what has been read", () => {
  const b = readBookFile(fixture);
  const { book } = toScribe({ id: "x", title: b.title, chapters: b.chapters });
  const guide = { model: "m", chapters: [
    { chapter: 1, summary: "Maren keeps the light in a storm.", characters: [{ name: "Maren", about: "the keeper" }] },
    { chapter: 2, summary: "A stranger, Elias Venn, asks a question.", characters: [{ name: "Elias Venn", about: "a stranger" }] },
    { chapter: 3, summary: "The Kittiwake comes home.", characters: [] },
  ] };
  const ctx = guideContext(guide, 2);
  assert.match(ctx, /Maren keeps the light/);
  assert.doesNotMatch(ctx, /Elias|Kittiwake comes home/);
  // Searching from chapter 2, paragraph 2: chapter 3 is never returned.
  const hits = searchBook(book, { chapter: 2, upTo: 2, query: "Who is Tom Avery and the Kittiwake?" });
  assert.ok(hits.length > 0);
  assert.ok(hits.every((h) => h.chapter <= 2));
});

test("how far through: counts every verse or paragraph before the place", async () => {
  const { fractionAt } = await import("../server/lib/texts.mjs");
  const sizes = { books: [{ id: "a", chapters: [10, 10] }, { id: "b", chapters: [20] }], total: 40 };
  assert.equal(fractionAt(sizes, { bookId: "a", chapter: 1, verse: 0 }), 0);
  assert.equal(fractionAt(sizes, { bookId: "a", chapter: 2, verse: 5 }), 15 / 40);
  assert.equal(fractionAt(sizes, { bookId: "b", chapter: 1, verse: 10 }), 30 / 40);
  assert.equal(fractionAt(sizes, { bookId: "zzz", chapter: 1, verse: 0 }), 0);
});
