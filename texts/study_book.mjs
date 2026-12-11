// Writes the study guide for an imported book: a large local model reads it chapter by chapter.
//   node texts/study_book.mjs <textId> [--model qwen3.8:27b] [--library <path>] [--redo]
// Slow on purpose (it runs once per book, quality over speed). Safe to stop and run again:
// finished chapters are kept and it carries on from the next one.
import fs from "node:fs";
import { config } from "../server/lib/config.mjs";
import { readIndex, readBook } from "../server/lib/texts.mjs";
import { chapterNotesPrompt, fitText, guidePaths, guideMarkdown, readGuide } from "../server/lib/study.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const textId = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!textId) { console.log("Usage: node texts/study_book.mjs <textId> [--model name] [--redo]"); process.exit(1); }

const model = opt("model") || process.env.SCRIBE_STUDY_MODEL || "qwen3.8:27b";
const index = readIndex(config.texts, textId);
const paths = new Map();
for (const b of index.books) {
  const book = readBook(config.texts, textId, b.id);
  const p = guidePaths(config.library, index, book);
  fs.mkdirSync(p.dir, { recursive: true });
  let guide = (!args.includes("--redo") && readGuide(config.library, index, book)) || { model, chapters: [] };
  guide.model = model;
  paths.set(b.id, p);
  const done = new Set(guide.chapters.map((c) => c.chapter));
  const started = Date.now();
  for (let c = 1; c <= book.chapters.length; c++) {
    if (done.has(c)) continue;
    const title = book.chapterTitles?.[c - 1] || "";
    const known = [...new Set(guide.chapters.filter((g) => g.chapter < c).flatMap((g) => (g.characters || []).map((p) => p.name)))].slice(0, 60);
    const t = Date.now();
    process.stdout.write(`${b.name}, chapter ${c} of ${book.chapters.length}${title ? ` (${title})` : ""}... `);
    let notes;
    for (let attempt = 1; attempt <= 2 && !notes; attempt++) {
      try {
        const res = await fetch(`${config.ai.url.replace(/\/$/, "")}/api/chat`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ model, stream: false, think: false, format: "json", keep_alive: "10m",
            options: { temperature: 0.2, num_ctx: 16384 },
            messages: [
              { role: "system", content: chapterNotesPrompt({ index, chapter: c, title, known }) },
              { role: "user", content: fitText(book.chapters[c - 1]) },
            ] }),
        });
        if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
        notes = JSON.parse((await res.json()).message.content);
      } catch (e) {
        console.log(`\n  failed (${e.message})${attempt === 1 ? ", trying again" : ", skipping for now"}`);
      }
    }
    if (!notes) continue;
    guide.chapters = guide.chapters.filter((g) => g.chapter !== c)
      .concat({ chapter: c, title, ...notes }).sort((a, b2) => a.chapter - b2.chapter);
    guide.written = new Date().toISOString();
    fs.writeFileSync(p.json, JSON.stringify(guide, null, 1));
    fs.writeFileSync(p.md, guideMarkdown(index, guide));
    console.log(`${Math.round((Date.now() - t) / 1000)}s`);
  }
  console.log(`${b.name}: ${guide.chapters.length} of ${book.chapters.length} chapters in the guide (${Math.round((Date.now() - started) / 60000)} min).`);
  console.log(`  ${p.md}`);
}
