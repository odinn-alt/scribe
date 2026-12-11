import { test } from "node:test";
import assert from "node:assert/strict";
import { numberWords, chapterHeading, planPassage, headingFor, sentenceStart, resumeLine, forSpeech, PAUSE } from "../app/narration.js";

const index = {
  narration: { opening: "The Holy Bible.", sections: true, chapterWord: { psa: "Psalm", "*": "Chapter" }, bookEnd: "Here ends {title}.", closing: "The end." },
  books: [{ id: "gen", section: "Old Testament" }, { id: "psa", section: "Old Testament" }, { id: "mat", section: "New Testament" }, { id: "jud", section: "New Testament" }],
};
const v = (...ts) => ts.map((t, i) => ({ n: i + 1, t }));
const gen = { id: "gen", name: "Genesis", title: "The Book of Genesis", section: "Old Testament",
  chapters: [v("In the beginning, God created the heavens and the earth.", "The earth was formless and empty."), v("Thus the heavens were finished,", "and all their army.")] };
const mat = { id: "mat", name: "Matthew", title: "The Gospel According to Matthew", section: "New Testament", chapters: [v("The book of the genealogy of Jesus Christ.")] };
const jud = { id: "jud", name: "Jude", title: "The Letter of Jude", section: "New Testament", chapters: [v("Jude, a servant of Jesus Christ.")] };
const psa = { id: "psa", name: "Psalms", title: "The Book of Psalms", section: "Old Testament", chapters: Array.from({ length: 23 }, () => v("The LORD is my shepherd.", "I shall lack nothing.")) };

test("numbers are spoken as words", () => {
  assert.equal(numberWords(1), "one");
  assert.equal(numberWords(23), "twenty-three");
  assert.equal(numberWords(119), "one hundred and nineteen");
  assert.equal(chapterHeading(index, gen, 3), "Chapter Three.");
  assert.equal(chapterHeading(index, psa, 23), "Psalm Twenty-Three.");
});

test("the very start opens like an audiobook: opening, section, title, chapter", () => {
  const p = planPassage({ index, book: gen, chapter: 1, start: 0, reason: "start" });
  assert.deepEqual(p.segments.slice(0, 4).map((s) => s.text),
    ["The Holy Bible.", "The Old Testament.", "The Book of Genesis.", "Chapter One."]);
  assert.ok(p.segments[2].pause >= PAUSE.title);
  assert.equal(p.segments[4].verses[0].vi, 0);
});

test("a new testament is announced once, a one-chapter book has no chapter heading", () => {
  const m = planPassage({ index, book: mat, chapter: 1, start: 0 });
  assert.equal(m.segments[0].text, "The New Testament.");
  const j = planPassage({ index, book: jud, chapter: 1, start: 0 });
  assert.deepEqual(j.segments.slice(0, 2).map((s) => s.text), ["The Letter of Jude.", "Jude, a servant of Jesus Christ."]);
});

test("chapters flow on with a heading; a session starting mid-chapter says where", () => {
  assert.equal(headingFor({ index, book: gen, chapter: 2, start: 0, reason: "auto" })[0].text, "Chapter Two.");
  assert.equal(headingFor({ index, book: gen, chapter: 2, start: 0, reason: "start" })[0].text, "Genesis. Chapter Two.");
  assert.equal(headingFor({ index, book: gen, chapter: 2, start: 1, reason: "start" })[0].text, "Genesis, chapter two, from verse two.");
  assert.equal(headingFor({ index, book: psa, chapter: 23, start: 0, reason: "start" })[0].text, "Psalm Twenty-Three.");
  assert.equal(headingFor({ index, book: gen, chapter: 2, start: 1, reason: "auto" }).length, 0);
  assert.equal(headingFor({ index, book: gen, chapter: 1, start: 0, reason: "resume" }).length, 0);
});

test("a sentence split across verses is read as one piece", () => {
  const p = planPassage({ index, book: gen, chapter: 2, start: 0, reason: "auto" });
  const body = p.segments.filter((s) => s.verses);
  assert.equal(body.length, 1);
  assert.equal(body[0].text, "Thus the heavens were finished, and all their army.");
  assert.deepEqual(body[0].verses.map((x) => x.vi), [0, 1]);
  assert.equal(sentenceStart(gen.chapters[1], 1), 0);
});

test("chapter end rests longer; book end says so; the last book closes", () => {
  const c1 = planPassage({ index, book: gen, chapter: 1, start: 0 });
  assert.equal(c1.segments.at(-1).pause, PAUSE.chapterEnd);
  assert.deepEqual(c1.next, { chapter: 2, start: 0 });
  const c2 = planPassage({ index, book: gen, chapter: 2, start: 0 });
  assert.equal(c2.segments.at(-1).text, "Here ends the Book of Genesis.");
  assert.deepEqual(c2.next, { nextBook: true });
  const end = planPassage({ index, book: jud, chapter: 1, start: 0 });
  assert.deepEqual(end.segments.slice(-2).map((s) => s.text), ["Here ends the Letter of Jude.", "The end."]);
  assert.equal(end.next, null);
});

test("pauses scale with the setting; LORD is read as a word; resume lines name the verse", () => {
  const slow = planPassage({ index, book: gen, chapter: 2, start: 0, pauseScale: 1.5 });
  assert.equal(slow.segments[0].pause, Math.round(PAUSE.heading * 1.5));
  assert.equal(forSpeech("The LORD is my shepherd"), "The Lord is my shepherd");
  assert.equal(resumeLine({ book: gen, chapter: 3, verse: 9, long: false, pick: 0 }).text, "Okay, picking it back up at verse nine.");
  assert.match(resumeLine({ book: gen, chapter: 3, verse: 9, long: true, pick: 0 }).text, /Genesis, chapter three, verse nine/);
});
