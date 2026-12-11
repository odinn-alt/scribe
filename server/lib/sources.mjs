// Sources the companion answers from, so it does not have to rely on memory.
//  - Commentary on the exact verse (Haydock 1859, built by texts/build_haydock.py)
//  - Live lookups: Wikipedia, and the 1913 Catholic Encyclopedia on Wikisource
import fs from "node:fs";
import path from "node:path";

// Wikimedia asks automated clients to identify themselves; SCRIBE_CONTACT can add a URL or email.
const UA = `Scribe/0.1 (personal reading companion${process.env.SCRIBE_CONTACT ? `; ${process.env.SCRIBE_CONTACT}` : ""})`;
const lookups = new Map(); // same question, same answer: no second request
const cache = new Map();

function loadCommentary(dir, bookId) {
  const key = `${dir}|${bookId}`;
  if (!cache.has(key)) {
    const f = path.join(dir, `${bookId}.json`);
    cache.set(key, fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null);
  }
  return cache.get(key);
}

// Notes from a small window around the verse (Douay verse numbers can differ by one or two).
export function commentaryFor({ textsDir, bookId, bookName, chapter, verse, maxChars = 2000 }) {
  const dir = path.join(textsDir, "haydock");
  if (!fs.existsSync(path.join(dir, "about.json"))) return null;
  const book = loadCommentary(dir, bookId);
  const notes = book?.[String(chapter)];
  if (!notes?.length) return null;
  const hits = notes.filter((n) => (n.from === 0 && verse <= 3) || (n.from <= verse + 1 && n.to >= verse - 2));
  // Closest notes first, so trimming drops the least relevant.
  hits.sort((a, b) => Math.abs(a.from - verse) - Math.abs(b.from - verse));
  let out = "";
  for (const n of hits) {
    const label = n.from === 0 ? "Introduction" : n.from === n.to ? `Ver. ${n.from}` : `Ver. ${n.from}-${n.to}`;
    let line = `${label}: ${n.t}\n`;
    if (out.length + line.length > maxChars) {
      if (out) continue; // keep looking for shorter notes that fit
      line = line.slice(0, maxChars).replace(/\s+\S*$/, "") + " ...\n"; // trim a long first note
    }
    out += line;
  }
  return out ? { source: `Haydock Catholic Bible Commentary (1859) on ${bookName} ${chapter}`, text: out.trim() } : null;
}

async function getJson(url) {
  const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(8000) });
  if (res.status === 429) throw new Error("the reference site is busy, try again in a minute");
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

// Keep the opening paragraph plus the paragraphs that share the most words with the question.
export function bestParagraphs(text, query, maxChars) {
  if (text.length <= maxChars) return text;
  const words = new Set(String(query).toLowerCase().match(/[a-z]{4,}/g) || []);
  const paras = text.split(/\n+/).map((p) => p.trim()).filter((p) => p.length > 40);
  const score = (p) => (p.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => words.has(w)).length;
  const order = paras.map((p, i) => ({ p, i, s: i === 0 ? Infinity : score(p) })).sort((x, y) => y.s - x.s || x.i - y.i);
  const keep = [];
  let len = 0;
  for (const x of order) {
    if (len + x.p.length > maxChars) continue;
    keep.push(x); len += x.p.length;
  }
  return keep.sort((x, y) => x.i - y.i).map((x) => x.p).join("\n");
}

const STOP = new Set(["what", "when", "where", "which", "about", "does", "said", "says", "with", "this", "that",
  "from", "have", "their", "there", "they", "were", "would", "could", "should", "into", "views", "view", "early"]);
export function contentWords(text) {
  return new Set((String(text).toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !STOP.has(w))
    .map((w) => w.replace(/(ies|es|s)$/, "")));
}

// An article whose title is the query itself ("Council of Trent", "St. Athanasius"), following redirects.
async function exactTitle(host, query, prefix) {
  const t = String(query).trim().replace(/\s+/g, " ");
  if (!t || t.split(" ").length > 6) return null;
  const title = (prefix ? `${prefix}/` : "") + t.replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\b(Of|The|And|In|On|To)\b/g, (w) => w.toLowerCase());
  const page = await getJson(`https://${host}/w/api.php?action=query&prop=extracts&explaintext=1&redirects=1&titles=${encodeURIComponent(title)}&format=json&formatversion=2`);
  const p = page.query?.pages?.[0];
  return p && !p.missing && p.extract && p.extract.length > 200 ? { title: p.title, text: p.extract } : null;
}

async function wikiSearch(host, query, prefix = "") {
  const exact = await exactTitle(host, query, prefix);
  if (exact) return exact;
  const q = encodeURIComponent(prefix ? `intitle:"${prefix}" ${query}` : query);
  const data = await getJson(`https://${host}/w/api.php?action=query&list=search&srsearch=${q}&srlimit=5&srprop=snippet&format=json&formatversion=2`);
  // Search engines return something for almost anything; keep the hit that shares the most words
  // with the question, and none if nothing does.
  const words = contentWords(query);
  const scored = (data.query?.search || []).map((h, i) => {
    const title = contentWords(h.title.replace(`${prefix}/`, ""));
    const snippet = contentWords(h.snippet.replace(/<[^>]+>/g, ""));
    const s = [...words].reduce((n, w) => n + (title.has(w) ? 3 : 0) + (snippet.has(w) ? 1 : 0), 0)
      - [...title].filter((w) => !words.has(w)).length * 0.5; // "Athanasius" over "Athanasius Kircher"
    return { title: h.title, s: s - i * 0.1 };
  }).sort((a, b) => b.s - a.s);
  const title = scored[0]?.s >= 2 ? scored[0].title : null;
  if (!title) return null;
  const page = await getJson(`https://${host}/w/api.php?action=query&prop=extracts&explaintext=1&titles=${encodeURIComponent(title)}&format=json&formatversion=2`);
  return { title, text: page.query?.pages?.[0]?.extract || "" };
}

export const LOOKUP_SOURCES = {
  wikipedia: { label: "Wikipedia", host: "en.wikipedia.org", prefix: "" },
  catholic_encyclopedia: { label: "Catholic Encyclopedia (1913)", host: "en.wikisource.org", prefix: "Catholic Encyclopedia (1913)" },
};

// Picks lookups straight from the question, with no AI call (the AI planner costs several seconds).
// Names in the question ("Council of Trent", "Augustine") become exact-title lookups; otherwise the
// question's main words go to search, and the relevance check in wikiSearch drops weak hits.
const CATHOLIC = /\b(saint|st\.?|father|fathers|church|council|pope|catechism|doctrine|sacrament|mass|liturgy|tradition|augustine|aquinas|jerome|ambrose|chrysostom|athanasius|basil|gregory|origen|irenaeus|justin|tertullian|cyril|bede|mary|trinity|grace|purgatory|apostle|deuterocanonical|canon|vulgate|douay|haydock|theolog\w*|heresy|heretic\w*|monk|bishop|martyr)\b/i;
const SKIP = /^(i|i'm|im|ok|okay|so|and|but|why|what|who|how|when|where|which|is|are|was|were|does|do|did|can|could|would|should|tell|explain|the|a|an|this|that|these|those|it|in|on|of|god|lord|jesus|christ|me|my|you|your)$/i;

export function quickPlan(question, bookName) {
  const q = String(question);
  const names = [...q.matchAll(/\b([A-Z][a-z]+(?:\s+(?:of|the|de|van|von)?\s*[A-Z][a-z]+)*)/g)]
    .map((m) => m[1].trim()).filter((n) => !SKIP.test(n) && n.length > 2);
  const plan = [];
  for (const n of [...new Set(names)].slice(0, 2)) {
    plan.push({ source: CATHOLIC.test(n) || CATHOLIC.test(q) ? "catholic_encyclopedia" : "wikipedia", query: n });
  }
  if (!plan.length) {
    const words = (q.toLowerCase().match(/[a-z']{3,}/g) || []).filter((w) => !SKIP.test(w) && !STOP.has(w)).slice(0, 5);
    if (words.length >= 1) {
      plan.push({ source: CATHOLIC.test(q) ? "catholic_encyclopedia" : "wikipedia", query: `${words.join(" ")} ${bookName || ""}`.trim() });
    }
  }
  return plan;
}

export async function lookup(sourceKey, query, maxChars = 1800) {
  const key = `${sourceKey}|${String(query).toLowerCase().trim()}`;
  if (lookups.has(key)) return lookups.get(key);
  const out = await lookupUncached(sourceKey, query, maxChars);
  if (out.source) lookups.set(key, out);
  return out;
}

async function lookupUncached(sourceKey, query, maxChars) {
  const src = LOOKUP_SOURCES[sourceKey] || LOOKUP_SOURCES.wikipedia;
  try {
    const hit = await wikiSearch(src.host, String(query).slice(0, 200), src.prefix);
    if (!hit || !hit.text) return { source: null, text: `Nothing relevant found in ${src.label}.` };
    const title = hit.title.replace(`${src.prefix}/`, "");
    return { source: `${src.label}: ${title}`, text: bestParagraphs(hit.text, query, maxChars) };
  } catch (e) {
    return { source: null, text: `The ${src.label} lookup failed (${e.message}).` };
  }
}
