import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, isEcho, reply, unfinished } from "../app/intent.js";

test("short commands are recognised", () => {
  const cases = {
    "Let's pause here": "pause", "hold on": "pause", "Wait.": "pause",
    "continue": "continue", "okay, keep going": "continue", "read on": "continue",
    "go back a verse": "back", "repeat that": "repeat", "where are we": "where",
    "next chapter": "nextChapter", "that's enough for today": "stopSession",
  };
  for (const [said, kind] of Object.entries(cases)) assert.equal(classify(said).kind, kind, said);
});

test("questions and thoughts go to the companion", () => {
  for (const said of [
    "I have a question about this verse",
    "why does God say let us make man in our image",
    "I think this connects to the beginning of John",
    "wait, why would they go back to Egypt after all that happened to them there",
  ]) assert.equal(classify(said).kind, "talk", said);
});

test("echo of the reading is ignored, real speech is not", () => {
  const verse = "In the beginning, God created the heavens and the earth.";
  assert.equal(isEcho("God created the heavens", verse), true);
  assert.equal(isEcho("why did he create the heavens first", verse), false);
});

test("answers to 'ready to keep going?'", () => {
  for (const t of ["Yes", "yeah, let's go", "sure", "okay", "I'm ready", "go ahead"]) assert.equal(reply(t), "yes", t);
  for (const t of ["no", "not yet", "hold on", "one more question"]) assert.equal(reply(t), "no", t);
  assert.equal(reply("why did Cain kill Abel in the first place though"), null);
});

test("reactions and stray phrases do not go to the AI", () => {
  for (const said of ["Interesting.", "Ooh.", "wow", "Hmm.", "That's interesting", "I see"]) assert.equal(classify(said).kind, "remark", said);
  for (const said of ["I need to.", "The mercy of", "Repeat about me"]) assert.notEqual(classify(said).kind, "talk", said);
  for (const said of ["Who is Lamech?", "why plural", "what does firmament mean"]) assert.equal(classify(said).kind, "talk", said);
});

test("asking to go deeper", () => {
  for (const said of ["let's go deeper", "Can we dig into that?", "okay let's talk this through", "I want to discuss this more", "go deeper"]) assert.equal(classify(said).kind, "deep", said);
  assert.equal(classify("why did they dig a well in Beersheba").kind, "talk");
});

test("a thought that trails off waits for the rest", () => {
  for (const s of ["Can you take...", "So if all living creatures died except Noah and", "I wonder whether the", "Is it, um", "and the -"])
    assert.equal(unfinished(s), true, s);
  for (const s of ["What are Nephilim?", "Okay. Let's keep going.", "Who are the sons of God", "Tell me about Cain."])
    assert.equal(unfinished(s), false, s);
});
