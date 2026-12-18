import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sentenceSplitter, plain, companionPrompt, summaryPrompt, ownUnderstanding, earlierTalk, isPraise } from "../server/lib/ai.mjs";
import { crossReferences } from "../server/lib/scripture.mjs";
import { bestParagraphs, commentaryFor } from "../server/lib/sources.mjs";

test("streamed text comes out as whole sentences", () => {
  const out = [];
  const s = sentenceSplitter((x) => out.push(x));
  for (const chunk of ["Haydock says the plu", "ral points to the Trinity. Some Jew", "s read it as angels! Is that ", "right?"]) s.push(chunk);
  s.end();
  assert.deepEqual(out, ["Haydock says the plural points to the Trinity.", "Some Jews read it as angels!", "Is that right?"]);
});

test("markdown is stripped before speaking", () => {
  assert.equal(plain("In *The Confessions* and [this](http://x) **book**"), "In The Confessions and this book");
});

test("the prompt forbids invented references and includes the commentary", () => {
  const book = { name: "Genesis", chapters: [[{ n: 1, t: "In the beginning" }]] };
  const p = companionPrompt({ index: { title: "Bible", edition: "E", unit: "verse", perspective: "Catholic" }, book,
    chapter: 1, verse: 1, commentary: { source: "Haydock", text: "Ver. 1: note" }, canLookUp: true });
  assert.match(p, /Never give a Catechism paragraph number/);
  assert.match(p, /Source: Haydock\nVer\. 1: note/);
  assert.match(p, /lookup tool/);
});

test("long articles keep the opening and the most relevant paragraphs", () => {
  const text = ["Opening paragraph about the subject in general terms here.", "x".repeat(80), "The Council of Trent defined the canon in its fourth session firmly.", "y".repeat(80)].join("\n");
  const out = bestParagraphs(text, "council trent canon", 140);
  assert.match(out, /^Opening/);
  assert.match(out, /Trent/);
});

const built = path.join(import.meta.dirname, "..", "texts", "build", "haydock", "about.json");
test("commentary is found for a verse, including a long first note", { skip: !fs.existsSync(built) && "run texts/build_haydock.py first" }, () => {
  const textsDir = path.join(import.meta.dirname, "..", "texts", "build");
  for (const verse of [16, 26]) {
    const c = commentaryFor({ textsDir, bookId: "gen", bookName: "Genesis", chapter: 1, verse });
    assert.ok(c && c.text.length > 50, `Genesis 1:${verse}`);
  }
});

test("an announced lookup is recognised, a real answer is not", async () => {
  const { ANNOUNCES_LOOKUP } = await import("../server/lib/ai.mjs");
  for (const s of ["The provided text does not contain that. ", "I will look that up in the Catholic Encyclopedia. ", "Let me check that. "])
    assert.ok(ANNOUNCES_LOOKUP.test(s), s);
  for (const s of ["Haydock says the rest means God ceased creating new kinds. ", "Augustine read the days as one instant. "])
    assert.ok(!ANNOUNCES_LOOKUP.test(s), s);
});

test("the lookup plan is parsed from the model's one-line reply", async () => {
  const { parsePlan } = await import("../server/lib/ai.mjs");
  assert.deepEqual(parsePlan("ce:Council of Trent; wp:Pharisees."), [
    { source: "catholic_encyclopedia", query: "Council of Trent" }, { source: "wikipedia", query: "Pharisees" }]);
  assert.deepEqual(parsePlan("none"), []);
  assert.equal(parsePlan("ce:A; ce:B; wp:C").length, 2);
});

test("the lookup status names a topic once when two sources are checked", async () => {
  const { lookupStatus, parsePlan } = await import("../server/lib/ai.mjs");
  assert.equal(lookupStatus(parsePlan("wp:Archangel; ce:archangel")), "Checking Archangel");
  assert.equal(lookupStatus(parsePlan("wp:Psalm 23; ce:Psalms")), "Checking Psalm 23 and Psalms");
});

test("My understanding keeps only the listener's own words", () => {
  assert.equal(ownUnderstanding("I see now that it is God who brings me back."), "I see now that it is God who brings me back.");
  assert.equal(ownUnderstanding("The listener did not provide a specific conclusion, but the main takeaway is grace."), "");
  assert.equal(ownUnderstanding("The listener is exploring the meaning of soul restoration."), "");
  assert.equal(ownUnderstanding("They didn't say what they took from it."), "");
  assert.equal(ownUnderstanding(""), "");
  const prompt = summaryPrompt({ index: { unit: "verse", title: "Bible" }, book: { name: "Psalms" }, chapter: 23, verse: 3 });
  assert.match(prompt, /first person/);
  assert.doesNotMatch(prompt, /main takeaway/);
});

test("earlier talk in the session is kept, newest first to stay, with where it happened", () => {
  const items = [
    { ref: "Genesis 6:4", role: "user", content: "Do Nephilim come up anywhere else?" },
    { ref: "Genesis 6:4", role: "assistant", content: "Yes, in the book of Numbers." },
    { ref: "Genesis 8:1", role: "user", content: "How did they survive the flood?" },
  ];
  const text = earlierTalk(items);
  assert.match(text, /\(At Genesis 6:4\)\nListener: Do Nephilim come up anywhere else\?\nScribe: Yes, in the book of Numbers\.\n\(At Genesis 8:1\)/);
  assert.equal(earlierTalk(items, 60).includes("Numbers"), false); // too long: only the newest fits
  assert.equal(earlierTalk("nonsense"), "");
});

test("cross-references find the question's rare words elsewhere in the text", () => {
  const dir = path.join(import.meta.dirname, "fixtures", "scripture");
  const refs = crossReferences(dir, "tiny", { bookId: "gen", chapter: 3, query: "How are the Nephilim still around after the flood?" });
  assert.deepEqual(refs.map((r) => r.ref), ["Genesis 2:1", "Numbers 1:33"]);
  // The current chapter is given separately.
  assert.deepEqual(crossReferences(dir, "tiny", { bookId: "gen", chapter: 2, query: "Nephilim" }).map((r) => r.ref), ["Numbers 1:33"]);
});

test("an opening that only praises the question is dropped", () => {
  for (const s of ["That is a great point to catch.", "That's a really interesting question.", "What a good question!", "That is a really logical question to ask about the timeline."])
    assert.equal(isPraise(s), true, s);
  for (const s of ["That is one of the most debated parts of this passage.", "Good point, but the text says otherwise.", "The Nephilim appear in Numbers 13:33."])
    assert.equal(isPraise(s), false, s);
});

test("a 'good catch' opener is dropped, but not one that goes on to answer", () => {
  assert.equal(isPraise("Good catch, and it's a fair thing to press on."), true);
  assert.equal(isPraise("Good catch."), true);
  assert.equal(isPraise("Good point, but the text says otherwise."), false);
});

test("questions that need working out are spotted", async () => {
  const { needsWorking } = await import("../server/lib/ai.mjs");
  assert.equal(needsWorking("How old was Methuselah, and did he die in the flood?"), true);
  assert.equal(needsWorking("Was Noah alive when Abraham was born?"), true);
  assert.equal(needsWorking("What is the firmament?"), false);
});
