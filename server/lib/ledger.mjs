// The library: plain Markdown, one folder per reading, one file per chapter.
// Writes only append, so a bad answer never overwrites earlier notes.
import fs from "node:fs";
import path from "node:path";

export function pad(n, total) {
  return String(n).padStart(Math.max(2, String(total).length), "0");
}

// Folder names keep canon order in any file browser: "Old Testament/01 Genesis".
// A text with one book (a novel) keeps everything straight in its own folder: "The Hobbit/ch03.md".
export function bookDir(library, index, book) {
  const parts = [library, index.title];
  if (index.books?.length === 1) return path.join(...parts);
  if (book.section) parts.push(book.section);
  parts.push(`${pad(book.order, index.books.length)} ${book.name}`);
  return path.join(...parts);
}

export function chapterPath(library, index, book, chapter) {
  return path.join(bookDir(library, index, book), `ch${pad(chapter, book.chapters.length)}.md`);
}

export function formatEntry(e) {
  const lines = [`### ${e.ref} (${e.date})`, ""];
  if (e.question) lines.push(`**Question:** ${e.question}`, "");
  if (e.answer) lines.push(`**Answer:** ${e.answer}`, "");
  if (e.understanding) lines.push(`**My understanding:** ${e.understanding}`, "");
  if (e.open) lines.push(`**Open:** ${e.open}`, "");
  if (e.sources?.length) lines.push(`**Sources:** ${e.sources.join("; ")}`, "");
  if (e.transcript?.length) {
    lines.push("<details><summary>Conversation</summary>", "");
    for (const t of e.transcript) lines.push(`- **${t.role === "user" ? "Me" : "Scribe"}:** ${t.content}`);
    lines.push("", "</details>", "");
  }
  return lines.join("\n") + "\n";
}

export function appendEntry({ library, index, book, chapter, entry }) {
  const file = chapterPath(library, index, book, chapter);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file,
      `# ${index.books?.length === 1 ? `${book.name}, chapter` : book.name} ${chapter}\n\n${index.edition}\n\nFirst read: ${entry.date}\n\n## Ledger\n\n`, "utf8");
  }
  fs.appendFileSync(file, formatEntry(entry), "utf8");

  // One line per entry in the reading's overview, so the whole read can be scanned at once.
  const overview = path.join(library, index.title, "_overview.md");
  if (!fs.existsSync(overview)) {
    fs.writeFileSync(overview, `# ${index.title}\n\n${index.edition}\n\n## Log\n\n`, "utf8");
  }
  const rel = path.relative(path.dirname(overview), file).split(path.sep).join("/");
  const what = entry.question || entry.understanding || "note";
  fs.appendFileSync(overview, `- ${entry.date} ${entry.ref}: ${what} ([notes](<${rel}>))\n`, "utf8");
  return file;
}

// Earlier entries for this chapter, so answers can build on past notes.
export function readChapterNotes({ library, index, book, chapter, maxChars = 3000 }) {
  const file = chapterPath(library, index, book, chapter);
  if (!fs.existsSync(file)) return "";
  const text = fs.readFileSync(file, "utf8").replace(/<details>[\s\S]*?<\/details>/g, "");
  return text.length > maxChars ? text.slice(-maxChars) : text;
}

export function readProgress(library) {
  const f = path.join(library, "_progress.json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
}

export function writeProgress(library, progress) {
  fs.mkdirSync(library, { recursive: true });
  fs.writeFileSync(path.join(library, "_progress.json"), JSON.stringify(progress, null, 1), "utf8");
}
