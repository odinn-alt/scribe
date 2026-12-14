// Adding a book from the app: reading an upload, cleaning PDF text, saving, and the guide queue.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseBook, cleanPdfText, joinLineBreaks, isWord, uniqueId, saveBook, guideJobs, parseGutenbergFeed, removeBook } from "../server/lib/addbook.mjs";

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "the-lantern-keeper.txt");
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "scribe-add-"));

test("an uploaded .txt becomes chapters, with its own title", async () => {
  const b = await parseBook("the-lantern-keeper.txt", fs.readFileSync(fixture));
  assert.equal(b.title, "The Lantern Keeper");
  assert.ok(b.chapters.length >= 2);
});

test("unknown file types are refused with a plain message", async () => {
  await assert.rejects(parseBook("book.docx", Buffer.from("x")), /epub, \.txt and \.pdf/);
});

test("PDF text loses page numbers and running headers, and joins split words", () => {
  const words = ["north", "south", "east", "west", "high", "low", "near", "far"];
  const page = (n) => `THE LANTERN KEEPER\n\nOn the ${words[n - 1]} side the keeper climbed the stair.\nHe lit the lamp of the ${words[n - 1]} tower, as he had done for many long win-\nters.\n\nThe sea lay ${words[n - 1]} and quiet.\n\n${n}`;
  const text = Array.from({ length: 8 }, (_, i) => page(i + 1)).join("\f");
  const out = cleanPdfText(text);
  assert.ok(!/LANTERN KEEPER/.test(out), "running header removed");
  assert.ok(!/^\s*\d+\s*$/m.test(out), "page numbers removed");
  assert.match(out, /many long winters/);
});

test("new books get an id of their own and are saved with their cover", () => {
  const dir = scratch();
  fs.mkdirSync(path.join(dir, "dracula"));
  assert.equal(uniqueId(dir, "Dracula"), "dracula-2");
  assert.equal(uniqueId(dir, "Bible"), "bible-book");
  const saved = saveBook(dir, { id: "test-book", title: "Test Book", author: "A. Writer", source: "t.txt",
    chapters: [{ title: "One", paragraphs: ["First words here.", "More words."] }], cover: { ext: "png", data: Buffer.from("png") } });
  assert.equal(saved.chapters, 1);
  assert.equal(saved.words, 5);
  assert.ok(fs.existsSync(path.join(dir, "test-book", "index.json")));
  assert.ok(fs.existsSync(path.join(dir, "test-book", "cover.png")));
});

test("the study guide queue is kept on disk and reports its state", () => {
  const library = scratch();
  fs.writeFileSync(path.join(library, "_jobs.json"), JSON.stringify(["a-book"]));
  const jobs = guideJobs({ library, root: path.join(library, "no-such-root"), log: () => {} });
  assert.equal(jobs.state("a-book"), "waiting");
  assert.equal(jobs.state("other"), null);
});

test("Gutenberg search results are read from its feed, skipping entries that are not books", () => {
  const feed = `<feed><entry><id>https://www.gutenberg.org/ebooks/search.opds/?sort_order=title</id><title>Sort by title</title></entry>
<entry><id>https://www.gutenberg.org/ebooks/902.opds</id><title>The Happy Prince, and Other Tales</title><content type="text">Oscar Wilde</content></entry>
<entry><id>https://www.gutenberg.org/ebooks/5.opds</id><title>Standard selections</title><content type="text">349 downloads</content></entry>
<entry><id>https://www.gutenberg.org/ebooks/84.opds</id><title>Frankenstein; Or, The Modern Prometheus</title><content type="text">Mary Wollstonecraft Shelley</content></entry></feed>`;
  const r = parseGutenbergFeed(feed);
  assert.equal(r.length, 3);
  assert.equal(r[1].author, "");
  assert.deepEqual([r[0].gid, r[0].author], [902, "Oscar Wilde"]);
  assert.match(r[2].cover, /pg84\.cover/);
});

test("removing a book sets its text aside, off the shelf, and never removes the Bible", () => {
  const dir = scratch();
  saveBook(dir, { id: "gone", title: "Gone", author: "", source: "", chapters: [{ title: "", paragraphs: ["Some words."] }] });
  fs.mkdirSync(path.join(dir, "bible")); fs.writeFileSync(path.join(dir, "bible", "index.json"), "{}");
  const to = removeBook(dir, "gone");
  assert.ok(!fs.existsSync(path.join(dir, "gone")));
  assert.ok(fs.existsSync(path.join(to, "book.json")));
  assert.match(path.relative(dir, to), /^_removed/);
  assert.throws(() => removeBook(dir, "bible"), /Bible/);
  assert.throws(() => removeBook(dir, "../x"), /No such book/);
});

// A stand-in for the guide process: exits when killed, or when told to finish.
import { EventEmitter } from "node:events";
const fakeGuide = (started) => (id) => {
  const c = new EventEmitter();
  c.kill = () => setImmediate(() => c.emit("exit", 1));
  c.finish = () => c.emit("exit", 0);
  started.push({ id, c });
  return c;
};
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test("a listener pauses the guide at once; it resumes after a quiet spell and stays queued", async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-hold-"));
  const started = [], holds = [];
  const jobs = guideJobs({ library, root: ".", log: () => {}, quietMs: 120, endedMs: 40, onHold: () => holds.push(1), spawnGuide: fakeGuide(started) });
  jobs.add("we");
  assert.equal(jobs.state("we"), "writing");
  jobs.hold();                                   // a question arrives
  await tick();
  assert.equal(jobs.state("we"), "paused", "stopped, but still in the queue");
  assert.equal(started.length, 1);
  assert.equal(holds.length, 1, "the model server is freed once");
  jobs.hold(); jobs.hold();                      // 30-second reports while listening
  assert.equal(holds.length, 1, "no extra unloads while already held");
  await tick(60);
  assert.equal(started.length, 1, "still waiting during the quiet spell");
  await tick(150);
  assert.equal(started.length, 2, "picked up again after the quiet spell");
  assert.equal(started[1].id, "we");
  started[1].c.finish();
  await tick();
  assert.equal(jobs.state("we"), null, "finished and gone from the queue");
});

test("the end of a listening session shortens the wait", async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), "scribe-hold-"));
  const started = [];
  const jobs = guideJobs({ library, root: ".", log: () => {}, quietMs: 10000, endedMs: 40, spawnGuide: fakeGuide(started) });
  jobs.hold();
  jobs.add("anthem");
  assert.equal(started.length, 0, "a book added while listening waits");
  assert.equal(jobs.state("anthem"), "paused");
  jobs.hold({ ended: true });
  await tick(100);
  assert.equal(started.length, 1);
});

test("a word broken at a line end is joined, but a real hyphenated word keeps its hyphen", () => {
  const out = joinLineBreaks([
    "The trans-\nport left, sixty-\nfive miles out, a self-\nevident truth, a well-\nknown shop,",
    "the Anglo-\nSaxon kings, a mother-in-\nlaw, a fire-\nplace, a back-\nyard, the govern-\nment.",
    "Later: a fire-place and a backyard.",
  ].join("\n"));
  assert.match(out, /transport left, sixty-five miles out, a self-evident truth, a well-known shop/);
  assert.match(out, /Anglo-Saxon kings, a mother-in-law, a fire-place, a backyard, the government\./);
});

test("in a short text with no other use of the word, a word list decides", () => {
  const words = new Set(["ice", "cream", "transport", "govern", "for", "ward", "forward", "sun", "light", "sunlight", "run", "carry", "make"]);
  const text = "an ice-\ncream, the trans-\nport, look for-\nward, the sun-\nlight, ice-\ncreams, re-\nrunning.";
  assert.equal(joinLineBreaks(text, { words }), "an ice-cream, the transport, look forward, the sunlight, ice-creams, rerunning.");
  // Without a word list, breaks are joined as before.
  assert.equal(joinLineBreaks("an ice-\ncream", {}), "an icecream");
  assert.ok(isWord(words, "carried") && isWord(words, "making") && isWord(words, "runs") && !isWord(words, "icecream"));
});
