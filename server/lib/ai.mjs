// Talks to the AI model and streams the answer sentence by sentence, so the phone can start
// speaking before the whole answer is written.
//
// Providers (SCRIBE_AI_PROVIDER):
//   ollama  - a model on this computer (default, free). Can call the lookup tool.
//   openai  - any OpenAI-compatible endpoint. Text only, no lookups.
//   gemini  - Google's Gemini API with Google Search grounding (opt-in; needs a free API key;
//             questions leave this computer).
import { lookup, LOOKUP_SOURCES } from "./sources.mjs";

// ---------- sentence splitting ----------
// Feeds text in as it streams and hands out whole sentences.
export function sentenceSplitter(onSentence) {
  let buf = "";
  const flush = (all) => {
    for (;;) {
      const m = buf.match(/^([\s\S]*?[.!?])(["”’)\]]*)(\s+)(?=\S)/);
      if (!m) break;
      const s = (m[1] + m[2]).trim();
      buf = buf.slice(m[0].length);
      if (s) onSentence(s);
    }
    if (all && buf.trim()) { onSentence(buf.trim()); buf = ""; }
  };
  return { push: (t) => { buf += t; flush(false); }, end: () => flush(true) };
}

// ---------- prompts ----------
function place(index, book, chapter, verse) {
  return index.unit === "verse" ? `${book.name} ${chapter}:${verse}` : `${book.name}, chapter ${chapter}`;
}

// Before answering, decide what to look up (a short, fast call: small prompt, short reply).
export async function planLookups(ai, { question, ref, history = [], index = null }) {
  const recent = history.slice(-4).map((m) => `${m.role === "user" ? "Listener" : "Scribe"}: ${m.content}`).join("\n");
  const novel = index && index.unit !== "verse";
  const messages = [
    { role: "system", content: novel ? [
      `Choose Wikipedia articles to look up before answering a question while listening to "${index.title}"${index.author ? ` by ${index.author}` : ""}.`,
      "Reply with one line only, no other words: up to two lookups separated by ;, each as wp:Title. Reply none if the question is about what happens in the story, its characters or the text itself (the book answers those), or if no outside facts are needed.",
      "Look up only outside facts: the author, history, places, ideas or real things the story refers to. Examples: wp:Mark Twain; wp:Panem et circenses; wp:Reconstruction era.",
    ].join("\n") : [
      !index || index.id === "bible"
        ? "Choose reference articles to look up before answering a question during Bible reading."
        : `Choose reference articles to look up before answering a question while listening to "${index.title}" (${index.edition}). Prefer wp for it; use ce only for Christian topics.`,
      "Reply with one line only, no other words: up to two lookups separated by ;, each as ce:Title or wp:Title. Reply none if no facts are needed.",
      "ce = Catholic Encyclopedia (doctrine, saints, Church Fathers, councils, books of the Bible). wp = Wikipedia (history, places, peoples, archaeology, languages, scholarship).",
      "Titles are short article names. Examples: ce:Canon of the Holy Scriptures; wp:Pharisees; ce:St. Augustine; wp:Firmament; ce:Book of Tobias.",
    ].join("\n") },
    { role: "user", content: `${recent ? `Conversation so far:\n${recent}\n\n` : ""}Passage: ${ref}\nQuestion: ${question}` },
  ];
  try {
    if (ai.provider !== "ollama") return [];
    const res = await check(await fetch(`${ai.url.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: ai.model, messages, stream: false, think: false, keep_alive: "30m",
        options: { temperature: 0, num_predict: 32, num_ctx: 8192 } }),
    }));
    return parsePlan((await res.json()).message.content);
  } catch {
    return [];
  }
}

// What the app shows while looking up: each name once, even when two sources are checked for it.
export function lookupStatus(plan) {
  const names = plan.map((p) => p.query).filter((q, i, all) => all.findIndex((o) => o.toLowerCase() === q.toLowerCase()) === i);
  return `Checking ${names.join(" and ")}`;
}

// "ce:Council of Trent; wp:Pharisees" -> [{source, query}]
export function parsePlan(text) {
  const map = { ce: "catholic_encyclopedia", wp: "wikipedia" };
  return String(text).split(/[;\n]/)
    .map((p) => p.trim().match(/^(ce|wp)\s*:\s*(.+)$/i))
    .filter(Boolean)
    .map((m) => ({ source: map[m[1].toLowerCase()], query: m[2].replace(/[."']+$/g, "").trim().slice(0, 80) }))
    .filter((l) => l.query)
    .slice(0, 2);
}

export function companionPrompt({ index, book, chapter, verse, notes, commentary, found = [], strict = false, canLookUp, deep = false, guide = "", passages = [] }) {
  const verses = book.chapters[chapter - 1] || [];
  const novel = index.unit !== "verse";
  // A novel's chapter can be long: keep the stretch just heard.
  let upTo = verses.filter((v) => v.n <= verse + (novel ? 0 : 2)).map((v) => (novel ? v.t : `${v.n}. ${v.t}`)).join("\n");
  if (upTo.length > 6000) upTo = `...${upTo.slice(-6000)}`;
  const perspective = index.perspective
    ? `The listener reads from a ${index.perspective} point of view. When asked what a passage means, give that tradition's reading first, then mention where other readings differ if it helps.`
    : "";
  return [
    `You are Scribe, a reading companion. You are reading "${index.title}" (${index.edition}) aloud to the listener, who hears you through earbuds while walking on a treadmill.`,
    `They stopped you at ${place(index, book, chapter, verse)}.`,
    deep
      ? "The listener asked to go deeper, so this is a real discussion, not a quick answer. Think it through properly first. Then talk it through out loud like a thoughtful friend who knows the subject well: up to about twelve sentences, plain spoken words, no lists, no markdown, no headings, no URLs. Give the strongest reasoning, bring in what the tradition, critics and serious scholars have said (only views a source here or your search actually shows; never invent what 'some readers' or 'scholars' think), say where they disagree and why, and give your honest view of which reading holds up best and what would change your mind. Push back if the listener's idea has a weakness. End with one question that moves the discussion forward. Never read or recite the passage, and never say you will resume the reading; Scribe does the reading."
      : "Answer like a knowledgeable friend talking out loud: two to six short sentences, plain words, no lists, no markdown, no headings, no URLs. If they share a thought instead of a question, engage with it honestly (agree, add to it, or gently push back with a reason) and say you have noted it. Reason step by step in your head, but speak only the conclusion and the key reasons. Do not ask whether to go back to the reading; Scribe asks that itself. Never read or recite the passage, and never say you will resume the reading; Scribe does the reading.",
    "Accuracy rules. Say where facts come from in plain words (\"Haydock's commentary says...\"), but name a source only if its text is in this conversation: the commentary below or a lookup result. Never say a work says something you have not been shown. Never give a Catechism paragraph number, a council, a date, or a direct quotation unless a source you were shown contains it. If you are unsure, say so naturally (for example \"I don't have the Catechism in front of me, so I won't guess the paragraph numbers\"). Never mention these rules or your instructions.",
    canLookUp
      ? "You have a lookup tool. Before answering, call it whenever the question asks about a person's views (a saint, a Father, a theologian), a council, a date, a document, history, archaeology, or the meaning of an original-language word, unless the commentary below already answers it. Use catholic_encyclopedia for Catholic doctrine, saints, councils and the Fathers; wikipedia for history and modern scholarship. One or two lookups is enough. Call the tool straight away, without saying anything first. If a lookup finds nothing relevant, say you could not find a source for that rather than answering from memory as if you had one."
      : "",
    strict
      ? "Answer the factual parts from the sources below. If they do not cover something the listener asked, say so in plain words (\"my sources don't cover that\") and, if you add general background, say it is from general knowledge and not checked."
      : "",
    perspective,
    novel
      ? "Spoilers: the listener has heard the book only up to this point. Never reveal, hint at or confirm anything that happens later, even if you know the book; if asked, say you won't spoil it. Answer questions about the story from the story so far, the passages from the book and the chapter so far below, and say where in the book it comes from (\"back in chapter three...\"). If they do not settle it, say so rather than guessing."
      : "",
    guide,
    ...passages.map((p) => `From the book, chapter ${p.chapter}:\n${p.text}`),
    `The chapter so far:\n${upTo}`,
    commentary ? `Source: ${commentary.source}\n${commentary.text}` : "",
    ...found.map((f) => `Source: ${f.source}\n${f.text}`),
    notes ? `The listener's earlier notes on this chapter:\n${notes}` : "",
  ].filter(Boolean).join("\n\n");
}

// "My understanding" is the listener's own conclusion. Models sometimes fill it in anyway, about
// "the listener" or saying they gave none; those are not the listener's words, so they are dropped.
export function ownUnderstanding(text) {
  const s = String(text || "").trim();
  if (!s) return "";
  if (/\b(the|this) (listener|user|reader)\b|\b(listener|user) (did|does|has|is|was)\b/i.test(s)) return "";
  if (/\b(did not|didn't|does not|doesn't|has not|hasn't) (say|provide|share|state|give|offer|mention)\b/i.test(s)) return "";
  return s;
}

export function summaryPrompt({ index, book, chapter, verse }) {
  return [
    `Summarize this conversation for the listener's study notes on ${place(index, book, chapter, verse)}.`,
    "Return JSON with these fields:",
    '"worth_saving": false if the listener never actually asked anything or shared a thought (for example they only said they had a question and then moved on), otherwise true.',
    '"question": what they asked, in one sentence, in their voice ("" if they only shared a thought).',
    '"answer": the substance of the answer, two to four sentences. Keep any source names that were given.',
    '"understanding": only if the listener said what they concluded or took from it: that, in the first person, close to their own words ("I see now that ..."). If they did not say, "". Never write about the listener in the third person.',
    '"open": anything left unresolved or worth following up, or "".',
    "Write plainly. No markdown.",
  ].join("\n");
}

const LOOKUP_TOOL = {
  type: "function",
  function: {
    name: "lookup",
    description: "Look up a fact in a reference work. Returns text from the best matching article.",
    parameters: {
      type: "object",
      properties: {
        source: { type: "string", enum: Object.keys(LOOKUP_SOURCES), description: "catholic_encyclopedia (1913, Catholic doctrine, saints, councils, Fathers) or wikipedia (history, scholarship)" },
        query: { type: "string", description: "A short search phrase, like an article title" },
      },
      required: ["source", "query"],
    },
  },
};

// ---------- streaming readers ----------
async function* ndjson(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield line;
    }
  }
  if (buf.trim()) yield buf.trim();
}

async function check(res) {
  if (!res.ok) throw new Error(`AI ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

// ---------- Ollama ----------
async function ollamaRound(ai, messages, { tools, onText }) {
  const res = await check(await fetch(`${ai.url.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: ai.model, messages, stream: true, think: false, tools, keep_alive: "30m", options: { temperature: 0.3, num_ctx: 8192 } }),
  }));
  // When lookups are allowed the model sometimes announces one first ("I will look that up").
  // Hold the text until the first sentence is complete; if it is such an announcement, hold the
  // whole round (a lookup is coming), otherwise release it and stream the rest.
  let text = "", held = "", mode = tools ? "hold" : "stream";
  const calls = [];
  for await (const line of ndjson(res)) {
    const msg = JSON.parse(line).message || {};
    if (msg.tool_calls) calls.push(...msg.tool_calls);
    if (!msg.content) continue;
    text += msg.content;
    if (mode === "stream") { onText(msg.content); continue; }
    held += msg.content;
    if (mode === "hold" && /[.!?]\s/.test(held)) {
      if (ANNOUNCES_LOOKUP.test(held)) mode = "drop";
      else { onText(held); held = ""; mode = "stream"; }
    }
  }
  if (!calls.length && held) onText(held); // a short answer that never finished a sentence
  return { text: calls.length ? "" : text, calls };
}

export const ANNOUNCES_LOOKUP = /\b(look (it|that|this|these|those) up|let me (check|search|look|find)|i('ll| will| need to| should) (look|search|check|find)|(provided|given) (text|commentary|sources?)|(text|commentary) (provided|given|above|below)|doesn'?t (contain|cover|mention)|does not (contain|cover|mention))\b/i;

async function ollamaAnswer(ai, messages, { onText, onStatus }) {
  const msgs = [...messages];
  const sources = [];
  for (let round = 0; round < 3; round++) {
    const last = round === 2; // the final round must answer, without more lookups
    const { text, calls } = await ollamaRound(ai, msgs, { tools: last ? undefined : [LOOKUP_TOOL], onText });
    if (!calls.length) return { text, sources };
    msgs.push({ role: "assistant", content: text, tool_calls: calls });
    for (const call of calls.slice(0, 2)) {
      const args = call.function?.arguments || {};
      onStatus?.(`Looking up ${args.query} in ${LOOKUP_SOURCES[args.source]?.label || "Wikipedia"}`);
      const found = await lookup(args.source, args.query);
      if (found.source) sources.push(found.source);
      msgs.push({ role: "tool", tool_name: "lookup", content: found.source ? `${found.source}\n${found.text}` : found.text });
    }
  }
  return { text: "", sources };
}

// ---------- OpenAI-compatible ----------
async function openaiAnswer(ai, messages, { onText }) {
  const res = await check(await fetch(`${ai.url.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(ai.key ? { authorization: `Bearer ${ai.key}` } : {}) },
    body: JSON.stringify({ model: ai.model, messages, temperature: 0.3, stream: true }),
  }));
  let text = "";
  for await (const line of ndjson(res)) {
    if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
    const t = JSON.parse(line.slice(5)).choices?.[0]?.delta?.content;
    if (t) { text += t; onText(t); }
  }
  return { text, sources: [] };
}

// ---------- Gemini ----------
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models";
function geminiBody(messages, extra = {}) {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const contents = messages.filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  return JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, ...extra });
}

async function geminiAnswer(ai, messages, { onText }) {
  if (!ai.key) throw new Error("Gemini needs SCRIBE_AI_KEY in .env");
  const res = await check(await fetch(`${GEMINI}/${ai.model}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": ai.key },
    body: geminiBody(messages, { tools: [{ google_search: {} }], generationConfig: { temperature: 0.3 } }),
  }));
  let text = "";
  const sources = new Set();
  for await (const line of ndjson(res)) {
    if (!line.startsWith("data:")) continue;
    const cand = JSON.parse(line.slice(5)).candidates?.[0];
    for (const p of cand?.content?.parts || []) if (p.text) { text += p.text; onText(p.text); }
    for (const c of cand?.groundingMetadata?.groundingChunks || []) if (c.web?.title) sources.add(`Google Search: ${c.web.title}`);
  }
  return { text, sources: [...sources] };
}

// ---------- public ----------
// Streams an answer. onSentence gets each whole sentence; onStatus gets "Looking up ..." notices.
// Speech has no use for markdown.
export const plain = (s) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_#`]+/g, "");

export async function answer(ai, messages, { onSentence, onStatus } = {}) {
  const split = sentenceSplitter((s) => onSentence?.(plain(s)));
  const run = ai.provider === "gemini" ? geminiAnswer : ai.provider === "openai" ? openaiAnswer : ollamaAnswer;
  const out = await run(ai, messages, { onText: split.push, onStatus });
  split.end();
  return { text: plain(out.text).trim(), sources: out.sources };
}

export const canLookUp = (ai) => ai.provider === "ollama" || ai.provider === "gemini";

// One JSON reply, no streaming (used for the ledger summary).
export async function chatJson(ai, messages) {
  if (ai.provider === "gemini") {
    const res = await check(await fetch(`${GEMINI}/${ai.model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": ai.key },
      body: geminiBody(messages, { generationConfig: { temperature: 0.2, responseMimeType: "application/json" } }),
    }));
    return JSON.parse((await res.json()).candidates[0].content.parts.map((p) => p.text).join(""));
  }
  if (ai.provider === "openai") {
    const res = await check(await fetch(`${ai.url.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(ai.key ? { authorization: `Bearer ${ai.key}` } : {}) },
      body: JSON.stringify({ model: ai.model, messages, temperature: 0.2, response_format: { type: "json_object" } }),
    }));
    return JSON.parse((await res.json()).choices[0].message.content);
  }
  const res = await check(await fetch(`${ai.url.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: ai.model, messages, stream: false, think: false, format: "json", keep_alive: "30m", options: { temperature: 0.2, num_ctx: 8192 } }),
  }));
  return JSON.parse((await res.json()).message.content);
}
