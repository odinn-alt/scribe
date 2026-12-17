// Other places in the same text that speak of what the question is about, so "do the Nephilim
// come up anywhere else?" is answered from the text itself (Numbers 13:33) rather than from memory.
// For verse texts (the Bible, the Quran, Enoch, Jubilees); novels use searchBook in study.mjs.
import { readBook, readIndex } from "./texts.mjs";
import { queryWords } from "./study.mjs";

// textId -> { verses, words: Map(word -> [verse numbers]), names: Set(words written as names) }.
const cache = new Map();

const tokens = (t) => (String(t).toLowerCase().match(/[a-z']{3,}/g) || []).map((w) => w.replace(/'s$/, "").replace(/'/g, ""));

export function wordIndex(dir, textId) {
  const index = readIndex(dir, textId);
  const key = `${textId}:${index.books.length}`;
  if (cache.has(key)) return cache.get(key);
  const verses = [], words = new Map(), names = new Set();
  for (const b of index.books) {
    const book = readBook(dir, textId, b.id);
    book.chapters.forEach((vs, ci) => vs.forEach((v) => {
      const i = verses.push({ bookId: b.id, book: book.name, chapter: ci + 1, n: v.n, t: v.t, lower: v.t.toLowerCase() }) - 1;
      for (const w of new Set(tokens(v.t))) {
        if (!words.has(w)) words.set(w, []);
        words.get(w).push(i);
      }
      // A capitalised word in mid-sentence is a name: a person, a people, a place.
      for (const m of v.t.matchAll(/(?<=[a-z,;]\s)([A-Z][a-z']{2,})/g)) names.add(m[1].toLowerCase().replace(/'s$/, ""));
    }));
  }
  const built = { verses, words, names };
  cache.set(key, built);
  return built;
}

const hitsFor = (words, w) => words.get(w) || (w.endsWith("s") ? words.get(w.slice(0, -1)) : null) || [];

// What the question is about, rarest first: names ("Nephilim", "Cain"), and words of the chapter
// being read that are rare in the whole text ("expanse"). Everyday words ("later", "explain")
// would only find unrelated verses.
export function rareWords({ words, names }, query, { chapterWords = new Set(), maxHits = 40, limit = 3 } = {}) {
  return queryWords(query)
    .map((w) => ({ w, hits: hitsFor(words, w) }))
    .filter(({ w, hits }) => hits.length > 0 && hits.length <= maxHits
      && (names.has(w) || names.has(w.replace(/s$/, "")) || chapterWords.has(w) || chapterWords.has(w.replace(/s$/, ""))))
    .sort((a, b) => a.hits.length - b.hits.length)
    .slice(0, limit);
}

const FUNCTION = new Set(("the and but for not you your our they them their those these this that there here then than " +
  "were was are is been being have has had will would could should can may might did does what when where which who whom " +
  "why how all any some its his her him she one out into from with about like just also very more most such only own same").split(" "));

// Three- and four-word phrases from the question that the text uses only a few times
// ("sons of God", "tree of life").
export function rarePhrases({ verses }, query, { maxHits = 12 } = {}) {
  const w = String(query).toLowerCase().replace(/[^a-z' ]+/g, " ").split(/\s+/).filter(Boolean);
  const out = [];
  for (const len of [4, 3]) {
    for (let i = 0; i + len <= w.length; i++) {
      const phrase = w.slice(i, i + len).join(" ");
      if (/^(the|a|an|of|and|to|in|is|are|was|what|who|how|why|do|does|did|it|that|this|i|you|we|they) /.test(phrase)) continue;
      if (/ (the|a|an|of|and|to|in|is|are)$/.test(phrase) || out.some((o) => o.phrase.includes(phrase))) continue;
      // At least two real words: "sons of God" counts, "if they were" does not.
      if (phrase.split(" ").filter((x) => x.length > 2 && !FUNCTION.has(x)).length < 2) continue;
      const re = new RegExp(`\\b${phrase}\\b`);
      const hits = [];
      for (let k = 0; k < verses.length && hits.length <= maxHits; k++) if (verses[k].lower.includes(phrase) && re.test(verses[k].lower)) hits.push(k);
      if (hits.length > 0 && hits.length <= maxHits) out.push({ phrase, hits });
    }
  }
  return out;
}

// Up to `limit` verses outside the current chapter.
export function crossReferences(dir, textId, { bookId, chapter, query, limit = 6, maxChars = 2400 }) {
  let idx;
  try { idx = wordIndex(dir, textId); } catch { return []; }
  const chapterWords = new Set(idx.verses.filter((v) => v.bookId === bookId && v.chapter === chapter).flatMap((v) => tokens(v.t)));
  const groups = [...rarePhrases(idx, query), ...rareWords(idx, query, { chapterWords })];
  const out = [], seen = new Set();
  let used = 0;
  // Round-robin, so one common-ish word cannot crowd out the rest.
  for (let round = 0; out.length < limit; round++) {
    let any = false;
    for (const g of groups) {
      const fresh = g.hits.filter((i) => !seen.has(i) && !(idx.verses[i].bookId === bookId && idx.verses[i].chapter === chapter));
      const i = fresh[0];
      if (i === undefined) continue;
      any = true;
      seen.add(i);
      const v = idx.verses[i];
      const t = v.t.length > 400 ? `${v.t.slice(0, 400)}...` : v.t;
      if (used + t.length > maxChars) return out;
      used += t.length;
      out.push({ ref: `${v.book} ${v.chapter}:${v.n}`, text: t });
      if (out.length >= limit) break;
    }
    if (!any) break;
  }
  return out;
}
