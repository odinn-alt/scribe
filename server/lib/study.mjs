// The study guide for an imported book: chapter summaries, characters, places, themes and
// discussion questions, written once by a large local model from the book's own text.
// It lives in the book's folder in the library (_guide.json for Scribe, _guide.md to read).
// While listening, Scribe uses only the guide for chapters already heard, so nothing is spoiled.
import fs from "node:fs";
import path from "node:path";
import { bookDir } from "./ledger.mjs";

export const guidePaths = (library, index, book) => {
  const dir = bookDir(library, index, book);
  return { dir, json: path.join(dir, "_guide.json"), md: path.join(dir, "_guide.md") };
};

export function readGuide(library, index, book) {
  const { json } = guidePaths(library, index, book);
  try { return JSON.parse(fs.readFileSync(json, "utf8")); } catch { return null; }
}

// ---------- writing it ----------
export function chapterNotesPrompt({ index, chapter, title, known }) {
  return [
    `You are writing a study guide for "${index.title}"${index.author ? ` by ${index.author}` : ""}, one chapter at a time, from the text you are given.`,
    "Use only what is in this chapter's text. Do not use anything you may remember about the book, and never mention later events.",
    known.length ? `People already met in earlier chapters (use the same names): ${known.join(", ")}.` : "",
    `Return JSON for chapter ${chapter}${title ? ` ("${title}")` : ""} with these fields:`,
    '"summary": what happens, in order, 5 to 9 plain sentences.',
    '"events": the key events, each one short sentence.',
    '"characters": [{"name": "...", "about": "who they are and what we learn about them in this chapter"}] for everyone who matters here.',
    '"places": [{"name": "...", "about": "..."}].',
    '"themes": ideas the chapter raises, each a short phrase.',
    '"questions": 2 or 3 good discussion questions about this chapter.',
    "Plain text inside the fields, no markdown.",
  ].filter(Boolean).join("\n");
}

// Long chapters are cut to fit the model's context; the end of the chapter matters as much as
// the start, so keep both.
export function fitText(paragraphs, maxChars = 40000) {
  const text = paragraphs.map((p) => p.t).join("\n\n");
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  return `${text.slice(0, half)}\n\n[... middle of the chapter left out for length ...]\n\n${text.slice(-half)}`;
}

export function guideMarkdown(index, guide) {
  const out = [`# ${index.title}: study guide`, "", index.edition, "",
    `Written by ${guide.model} from the book's own text, ${guide.chapters.length} chapters. Scribe only uses the chapters you have already heard.`, ""];
  for (const c of guide.chapters) {
    out.push(`## Chapter ${c.chapter}${c.title ? `: ${c.title}` : ""}`, "", c.summary || "", "");
    if (c.characters?.length) out.push("**People:** " + c.characters.map((p) => `${p.name} (${p.about})`).join("; "), "");
    if (c.places?.length) out.push("**Places:** " + c.places.map((p) => `${p.name} (${p.about})`).join("; "), "");
    if (c.themes?.length) out.push("**Themes:** " + c.themes.join("; "), "");
    if (c.questions?.length) out.push("**To discuss:**", "", ...c.questions.map((q) => `- ${q}`), "");
  }
  return out.join("\n");
}

// ---------- using it while listening ----------
// Everything up to (not including) the current chapter: summaries, and each person as last described.
export function guideContext(guide, chapter, maxChars = 5000) {
  if (!guide?.chapters?.length) return "";
  const before = guide.chapters.filter((c) => c.chapter < chapter).sort((a, b) => a.chapter - b.chapter);
  if (!before.length) return "";
  const people = new Map();
  for (const c of before) for (const p of c.characters || []) people.set(p.name, `${p.about} (chapter ${c.chapter})`);
  let summaries = before.map((c) => `Chapter ${c.chapter}${c.title ? ` (${c.title})` : ""}: ${c.summary}`);
  // Keep the most recent chapters whole; drop the oldest first if it is too long.
  while (summaries.join("\n").length > maxChars * 0.7 && summaries.length > 1) summaries = summaries.slice(1);
  const who = [...people].map(([n, a]) => `${n}: ${a}`).join("\n").slice(0, maxChars * 0.3);
  return `Story so far (from Scribe's study guide):\n${summaries.join("\n")}\n\nPeople so far:\n${who}`;
}

// Earlier passages of the book that share the question's words (only what has been read).
export function searchBook(book, { chapter, upTo, query, limit = 4, maxChars = 2400 }) {
  const words = queryWords(query);
  if (!words.length) return [];
  const hits = [];
  book.chapters.forEach((paras, ci) => {
    const c = ci + 1;
    if (c > chapter) return;
    paras.forEach((p, pi) => {
      if (c === chapter && pi >= upTo) return; // the current chapter so far is given separately
      const lower = p.t.toLowerCase();
      let score = 0;
      // Names count double: a capitalised word in the passage is usually who or where.
      for (const w of words) if (lower.includes(w)) score += p.t.includes(w[0].toUpperCase() + w.slice(1)) ? 2 : 1;
      if (score) hits.push({ score, c, t: p.t });
    });
  });
  hits.sort((a, b) => b.score - a.score || b.c - a.c);
  const out = [];
  let used = 0;
  for (const h of hits.slice(0, limit)) {
    const t = h.t.length > 700 ? `${h.t.slice(0, 700)}...` : h.t;
    if (used + t.length > maxChars) break;
    used += t.length;
    out.push({ chapter: h.c, text: t });
  }
  return out;
}

const STOP = new Set(("the and was were what when where which who whom whose why how does did that this with from have has had " +
  "they them their there then than into about also just like said says tell remember can could would should will shall are " +
  "been being his her him she you your our out not but for any all its one again know think").split(" "));
export function queryWords(text) {
  return [...new Set((String(text).toLowerCase().match(/[a-z']{3,}/g) || [])
    .map((w) => w.replace(/'s$/, "").replace(/'/g, "")).filter((w) => w.length > 2 && !STOP.has(w)))];
}
