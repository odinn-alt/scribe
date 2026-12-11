// Turns a book file (.txt or .epub) into Scribe's text format: chapters of paragraphs.
// Pure parsing, no network. Used by texts/import_book.mjs and the tests.
import fs from "node:fs";
import zlib from "node:zlib";

// ---------- plain text ----------
const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty";
const HEADING = new RegExp(`^\\s*(chapter|chap\\.)\\s+([0-9]+|[ivxlcdm]+|(?:${NUMBER_WORDS})(?:[- ](?:${NUMBER_WORDS}))?)\\b[.:]?\\s*(.*)$`, "i");

// Project Gutenberg files wrap the book in a licence header and footer.
export function stripGutenberg(text) {
  const start = text.search(/\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG[^\n]*\n/i);
  let t = start >= 0 ? text.slice(text.indexOf("\n", start) + 1) : text;
  const end = t.search(/\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i);
  if (end >= 0) t = t.slice(0, end);
  return t;
}

// Blank lines separate paragraphs; single line breaks inside a paragraph are just wrapping.
export function paragraphs(block) {
  return block.replace(/\r/g, "").split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").replace(/_/g, "").trim())
    .filter((p) => p && /[a-z0-9]/i.test(p) && !/^(the end|finis)[.!]?$/i.test(p));
}

// Splits on "Chapter 1", "CHAPTER IV. The Storm", "Chapter Twelve". Text before the first
// heading (title page, contents) is dropped. Without headings, cuts about every 4000 words.
export function chaptersFromText(text) {
  const lines = stripGutenberg(text).replace(/\r/g, "").split("\n");
  const found = [];
  lines.forEach((line, i) => { const m = line.match(HEADING); if (m && line.trim().length < 90) found.push({ i, title: m[3].trim() }); });
  // A contents page lists every heading close together; keep the run that has text between headings.
  const real = found.filter((h, k) => {
    const next = found[k + 1]?.i ?? lines.length;
    return lines.slice(h.i + 1, next).join(" ").trim().split(/\s+/).length > 150;
  });
  if (real.length >= 2) {
    return real.map((h, k) => {
      const body = lines.slice(h.i + 1, real[k + 1]?.i ?? lines.length).join("\n");
      // A title on the next line ("CHAPTER I" then "The Old Sea-dog"): use it when short.
      let title = h.title, paras = paragraphs(body);
      if (!title && paras[0] && paras[0].length < 70 && !/[.!?]["']?$/.test(paras[0])) { title = paras[0]; paras = paras.slice(1); }
      return { title: cleanTitle(title), paragraphs: paras };
    }).filter((c) => c.paragraphs.length);
  }
  const all = paragraphs(lines.join("\n"));
  const out = [];
  let cur = [], words = 0;
  for (const p of all) {
    cur.push(p); words += p.split(" ").length;
    if (words >= 4000) { out.push({ title: "", paragraphs: cur }); cur = []; words = 0; }
  }
  if (cur.length) out.push({ title: "", paragraphs: cur });
  return out;
}

const cleanTitle = (t) => String(t || "").replace(/[_*]/g, "").replace(/\s+/g, " ").replace(/^[\s.:\-–—]+|[\s.:\-–—]+$/g, "").trim();

// ---------- EPUB (a zip of XHTML files) ----------
function unzip(buf) {
  const files = new Map();
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < count; k++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    files.set(name, () => (method === 8 ? zlib.inflateRawSync(raw) : raw));
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

const decode = (s) => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
const stripTags = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

export function chaptersFromEpub(buf) {
  const files = unzip(buf);
  const read = (name) => files.get(name)?.().toString("utf8");
  const container = read("META-INF/container.xml") || "";
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  const opf = opfPath && read(opfPath);
  if (!opf) throw new Error("no package file in this EPUB");
  const base = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const manifest = new Map([...opf.matchAll(/<item\b[^>]*>/g)].map(([tag]) =>
    [tag.match(/\bid="([^"]+)"/)?.[1], decodeURIComponent(tag.match(/\bhref="([^"]+)"/)?.[1] || "")]));
  const spine = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)].map((m) => manifest.get(m[1])).filter(Boolean);
  const meta = {
    title: decode(opf.match(/<dc:title[^>]*>([^<]+)</)?.[1] || "").trim(),
    author: decode(opf.match(/<dc:creator[^>]*>([^<]+)</)?.[1] || "").trim(),
  };
  // The cover picture: EPUB 3 "cover-image", or EPUB 2 <meta name="cover" content="id">.
  const items = [...opf.matchAll(/<item\b[^>]*>/g)].map(([tag]) => tag);
  const coverId = opf.match(/<meta\b[^>]*name="cover"[^>]*content="([^"]+)"/)?.[1] || opf.match(/<meta\b[^>]*content="([^"]+)"[^>]*name="cover"/)?.[1];
  const coverTag = items.find((t) => /properties="[^"]*cover-image/.test(t)) || items.find((t) => coverId && t.includes(`id="${coverId}"`));
  const coverHref = coverTag && decodeURIComponent(coverTag.match(/\bhref="([^"]+)"/)?.[1] || "");
  const coverExt = coverHref?.match(/\.(jpe?g|png|webp)$/i)?.[1].toLowerCase();
  const cover = coverExt && files.has(base + coverHref) ? { ext: coverExt === "jpeg" ? "jpg" : coverExt, data: files.get(base + coverHref)() } : null;
  // Each spine file's text, without Project Gutenberg's header and footer.
  const bodies = spine.map((href) => {
    let body = (read(base + href) || "").replace(/[\s\S]*?<body[^>]*>/i, "").replace(/<\/body>[\s\S]*/i, "");
    const start = body.search(/\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG[^*]*\*\*\*/i);
    if (start >= 0) body = body.slice(body.indexOf("***", start + 3) + 3);
    const end = body.search(/\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i);
    if (end >= 0) body = body.slice(0, end);
    return body;
  });
  const sectionsOf = (body, level) => {
    // level 0: the whole file is one section; otherwise cut before every heading h1..h<level>.
    const cuts = level ? [...body.matchAll(new RegExp(`<h[1-${level}][^>]*>`, "gi"))].map((m) => m.index) : [];
    if (!cuts.length || cuts[0] > 0) cuts.unshift(0);
    return cuts.map((c, i) => body.slice(c, cuts[i + 1] ?? body.length)).map((part) => {
      const heading = stripTags(part.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i)?.[1] || "");
      const paras = [...part.replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, "").matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
        .map((m) => stripTags(m[1])).filter((p) => /[a-z0-9]/i.test(p));
      return { heading, paras, words: paras.length ? paras.join(" ").split(/\s+/).length : 0 };
    });
  };
  // Most EPUBs have one file per chapter. Older Gutenberg ones put many chapters in one long file:
  // then cut at the heading level that gives the most chapter-sized sections.
  const content = bodies.map((b) => sectionsOf(b, 0)[0]).filter((s) => s.words >= 300);
  const avg = content.reduce((n, s) => n + s.words, 0) / (content.length || 1);
  let level = 0;
  if (avg > 12000) {
    const count = (l) => bodies.flatMap((b) => sectionsOf(b, l)).filter((s) => s.words >= 300).length;
    level = [1, 2, 3].reduce((best, l) => (count(l) > count(best) ? l : best), 1);
  }
  const chapters = [];
  for (const { heading, paras, words } of bodies.flatMap((b) => sectionsOf(b, level))) {
    // The licence, contents, copyright and other front matter are skipped.
    if (/project gutenberg/i.test(heading) || /^(contents|table of contents|copyright|dedication|acknowledg|about the author|also by|transcriber)/i.test(heading)) continue;
    // Short sections are usually front matter, but a short numbered chapter ("Record 33") is kept.
    const numbered = HEADING.test(heading) || /^\s*(record|part|book|letter|section|act|scene|epilogue|prologue)\b/i.test(heading) || /^\s*[0-9]+|^\s*[ivxlc]+\.?\s*$/i.test(heading);
    if (words < 300 && !(numbered && words > 0)) continue;
    chapters.push({ title: cleanTitle(heading.replace(HEADING, (m, a, n, rest) => rest) || heading), paragraphs: paras });
  }
  return { ...meta, chapters, cover };
}

// ---------- to Scribe's format ----------
export const slug = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "book";

// A single-book text: one "book" whose chapters are lists of paragraphs ({ n, t }).
export function toScribe({ id, title, author, source, chapters, audio = null }) {
  const book = {
    id: "book", name: title, title, order: 1,
    // A paragraph is text, or for an audiobook { t, s, e }: the text and when it is spoken (seconds).
    chapters: chapters.map((c) => c.paragraphs.map((p, i) => (typeof p === "string" ? { n: i + 1, t: p } : { n: i + 1, ...p }))),
    chapterTitles: chapters.map((c) => c.title || ""),
  };
  const index = {
    id, title, author: author || "", edition: [author && `by ${author}`, source && `imported from ${source}`].filter(Boolean).join(", "),
    unit: "paragraph",
    narration: { opening: `${title}.${author ? ` By ${author}.` : ""}`, chapterWord: "Chapter", bookEnd: "", closing: "The end." },
    books: [{ id: "book", name: title, title, order: 1, chapters: book.chapters.length }],
    ...(audio ? { audio } : {}),
  };
  return { index, book };
}

export function readBookFile(file) {
  if (/\.epub$/i.test(file)) return chaptersFromEpub(fs.readFileSync(file));
  const text = fs.readFileSync(file, "utf8");
  const title = text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() || "";
  const author = text.match(/^Author:\s*(.+)$/m)?.[1]?.trim() || "";
  return { title, author, chapters: chaptersFromText(text) };
}
