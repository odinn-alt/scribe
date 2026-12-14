// Adds a book to Scribe from a .txt, .epub or .pdf file (the app's "Add a book" does the same).
//   node texts/import_book.mjs <file> [--title "Title"] [--author "Name"] [--id slug] [--cover picture.jpg] [--no-guide] [--model name]
// Writes texts/build/<id>/ (gitignored: imported books stay on this computer), then writes the
// study guide into the book's folder in the library (see texts/study_book.mjs).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { slug } from "../server/lib/importer.mjs";
import { parseBook, saveBook, loadWords } from "../server/lib/addbook.mjs";
import { config } from "../server/lib/config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!file) {
  console.log('Usage: node texts/import_book.mjs <book.txt|book.epub|book.pdf> [--title "Title"] [--author "Name"] [--id slug] [--cover picture.jpg] [--no-guide] [--model name]');
  process.exit(1);
}

const parsed = await parseBook(file, fs.readFileSync(file), { pdftotext: config.pdftotext, words: loadWords(config.texts) });
const title = opt("title") || parsed.title;
const author = opt("author") || parsed.author || "";
const id = opt("id") || slug(title);
if (id === "bible" || id === "haydock") throw new Error(`"${id}" is reserved; pass --id`);

// Cover: --cover <picture>, or the one inside the EPUB. Without one the app draws a plain cover.
const coverOpt = opt("cover");
const cover = coverOpt ? { ext: path.extname(coverOpt).slice(1).toLowerCase().replace("jpeg", "jpg"), data: fs.readFileSync(coverOpt) } : parsed.cover;
const { book, words } = saveBook(path.join(here, "build"), { id, title, author, source: path.basename(file), chapters: parsed.chapters, cover });
if (cover) console.log(`Cover saved (cover.${cover.ext}).`);
console.log(`Imported "${title}"${author ? ` by ${author}` : ""} as "${id}": ${book.chapters.length} chapters, ${words.toLocaleString()} words.`);
book.chapterTitles.forEach((t, i) => console.log(`  Chapter ${i + 1}${t ? `: ${t}` : ""} (${book.chapters[i].length} paragraphs)`));

if (!args.includes("--no-guide")) {
  console.log("\nWriting the study guide (a large local model reads every chapter; this can take hours).");
  const extra = opt("model") ? ["--model", opt("model")] : [];
  spawnSync(process.execPath, [path.join(here, "study_book.mjs"), id, ...extra], { stdio: "inherit" });
}
