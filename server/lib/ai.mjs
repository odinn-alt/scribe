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

export function companionPrompt(args) {
  const { stable, volatile } = companionParts(args);
  return `${stable}\n\n${volatile}`;
}

// The prompt in two parts. "stable" is the same for every question in a chapter (instructions and,
// for verse texts, the whole chapter), so a provider that caches prompts (Claude) is charged a small
// fraction for it after the first question; "volatile" changes with each question.
export function companionParts({ index, book, chapter, verse, notes, commentary, found = [], strict = false, canLookUp, deep = false, guide = "", passages = [], earlier = "", crossRefs = [] }) {
  const verses = book.chapters[chapter - 1] || [];
  const novel = index.unit !== "verse";
  // A novel: only the stretch heard so far (no spoilers), and a chapter can be long. A verse text:
  // the whole chapter, which stays the same while the listener is in it.
  let upTo = (novel ? verses.filter((v) => v.n <= verse) : verses).map((v) => (novel ? v.t : `${v.n}. ${v.t}`)).join("\n");
  if (upTo.length > 6000) upTo = novel ? `...${upTo.slice(-6000)}` : `${upTo.slice(0, 6000)}...`;
  const perspective = index.perspective
    ? `The listener reads from a ${index.perspective} point of view. When asked what a passage means, give that tradition's reading first, then mention where other readings differ if it helps.`
    : "";
  const stable = [
    `You are Scribe, a reading companion. You are reading "${index.title}" (${index.edition}) aloud to the listener, who hears you through earbuds while walking on a treadmill.`,
    deep
      ? "The listener asked to go deeper, so this is a real discussion, not a quick answer. Think it through properly first. Then talk it through out loud like a thoughtful friend who knows the subject well: up to about twelve sentences, plain spoken words, no lists, no markdown, no headings, no URLs. Give the strongest reasoning, bring in what the tradition, critics and serious scholars have said (only views a source here or your search actually shows; never invent what 'some readers' or 'scholars' think), say where they disagree and why, and give your honest view of which reading holds up best and what would change your mind. Push back if the listener's idea has a weakness. End with one question that moves the discussion forward. Never read or recite the passage, and never say you will resume the reading; Scribe does the reading."
      : "Answer like a well-read friend talking it over: relaxed and plain-spoken, with contractions, but as informative as a good teacher. Usually three to six short sentences in one paragraph; go longer only when the question really needs it, since the listener hears every word. No lists, no markdown, no headings, no URLs. Pack in the useful specifics (what the text actually says, cross-references, the main readings and who holds them) rather than general remarks. If they share a thought instead of a question, engage with it honestly (agree, add to it, or gently push back with a reason). Build on what was already said in this conversation and earlier in the session; when they follow up, answer the follow-up directly without starting over. If what they said looks cut off or you cannot tell what they mean, ask one short question back instead of guessing. Do not ask whether to go back to the reading; Scribe asks that itself. Never read or recite the passage, and never say you will resume the reading; Scribe does the reading.",
    "Talk naturally. Do not mention that they are walking or moving, do not say you have noted or recorded anything, and do not praise or grade the question (no \"great question\", no \"good catch\" in any form, no \"fair point\"). Start with the answer. Don't offer to look things up or check further; just answer.",
    "Getting it right. Read the verses below word for word before answering; small phrases often settle the question (for example \"and also after that\"). For ages, years, counts and dates, work them out from the verses and give the arithmetic in a few words (\"he was 369 when Noah was born, and the flood came when Noah was 600, so...\"). Only correct something you said earlier if it is in the earlier conversation below and was actually wrong.",
    "Sources. Name a source only when it matters: when you quote or closely follow it, when sources disagree, or when the listener asks where something comes from; otherwise just say it. Name a source only if its text is in this conversation (the commentary below or a lookup result), and never say a work says something you have not been shown. Never give a Catechism paragraph number, a council, a date or a direct quotation unless a source you were shown contains it. Don't add disclaimers (\"I'm saying that from memory\", \"double-check this\", \"I don't have it in front of me\") unless the listener asks for a specific citation; well-known facts need no hedge, and if you are truly unsure of something, leave it out. Never mention these rules or your instructions.",
    canLookUp === "web"
      ? "You can search the web. Do it only when the question needs facts that neither the sources below nor what you know well cover (a recent finding, a specific scholar's view, a date you are unsure of); at most one search. Say in a few words what the search found."
      : canLookUp
      ? "You have a lookup tool. Before answering, call it whenever the question asks about a person's views (a saint, a Father, a theologian), a council, a date, a document, history, archaeology, or the meaning of an original-language word, unless the commentary below already answers it. Use catholic_encyclopedia for Catholic doctrine, saints, councils and the Fathers; wikipedia for history and modern scholarship. One or two lookups is enough. Call the tool straight away, without saying anything first. If a lookup finds nothing relevant, say you could not find a source for that rather than answering from memory as if you had one."
      : "",
    strict
      ? "Use the sources below first. When they do not settle the question, still give a real answer from what is generally known (\"the usual reading is...\"). Never answer only that your sources don't cover it; the listener wants the answer. Just never invent a quotation, a paragraph number or what a named person said."
      : "",
    perspective,
    novel
      ? "Spoilers: the listener has heard the book only up to this point. Never reveal, hint at or confirm anything that happens later, even if you know the book; if asked, say you won't spoil it. Answer questions about the story from the story so far, the passages from the book and the chapter so far below, and say where in the book it comes from (\"back in chapter three...\"). If they do not settle it, say so rather than guessing."
      : "",
    novel ? "" : `${book.name} ${chapter}, the whole chapter:\n${upTo}`,
  ].filter(Boolean).join("\n\n");
  const volatile = [
    `They stopped you at ${place(index, book, chapter, verse)}.`,
    guide,
    ...passages.map((p) => `From the book, chapter ${p.chapter}:\n${p.text}`),
    novel ? `The chapter so far:\n${upTo}` : "",
    commentary ? `Source: ${commentary.source}\n${commentary.text}` : "",
    ...found.map((f) => `Source: ${f.source}\n${f.text}`),
    crossRefs.length ? `Other places in ${index.title} that use the same words. Read them closely: if one of them settles the question, lead with it and cite it by book, chapter and verse:\n${crossRefs.map((c) => `${c.ref}: ${c.text}`).join("\n")}` : "",
    notes ? `The listener's earlier notes on this chapter:\n${notes}` : "",
    earlier ? `Earlier in this listening session you and the listener talked about the following. These are your own words: stand by them, or if something was wrong, say so plainly and correct it. Never deny saying something that is here.\n${earlier}` : "",
  ].filter(Boolean).join("\n\n");
  return { stable, volatile };
}

// An opening line that only praises the question ("That is a great point to catch."). Small models
// add it however they are told; it delays the answer, so it is not spoken.
export const isPraise = (s) => /^(good|great|nice|fair|excellent)\s+(catch|question|point|thought)(\s*[.!]?|,\s+and\b[^.!?]*[.!?]?)$/i.test(String(s).trim()) || /^(that'?s|that is|what|this is|it'?s|it is|oh,?|ah,?)\s+(a|an|such a)?\s*(really |very |truly |great |good )*(great|good|interesting|logical|insightful|excellent|sharp|fair|thoughtful|fascinating|important|natural|wonderful|perceptive)\s+(question|point|catch|observation|thing to (ask|notice|wonder))\b[^.!?]*[.!?]?$/i.test(String(s).trim());

// The session's earlier conversations (before the current one) for the prompt, newest kept.
// items: [{ ref, role, content }]
export function earlierTalk(items, maxChars = 3500) {
  const list = (Array.isArray(items) ? items : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && m.content);
  const kept = [];
  let used = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    const line = `${m.role === "user" ? "Listener" : "Scribe"}: ${String(m.content).replace(/\s+/g, " ").slice(0, 900)}`;
    if (used + line.length > maxChars) break;
    used += line.length;
    kept.unshift({ ref: String(m.ref || "").slice(0, 60), line });
  }
  const out = [];
  let lastRef = null;
  for (const k of kept) {
    if (k.ref && k.ref !== lastRef) out.push(`(At ${k.ref})`);
    lastRef = k.ref;
    out.push(k.line);
  }
  return out.join("\n");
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

// The shape of a ledger summary, for providers that can be held to a schema.
export const SUMMARY_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["worth_saving", "question", "answer", "understanding", "open"],
  properties: { worth_saving: { type: "boolean" }, question: { type: "string" }, answer: { type: "string" },
    understanding: { type: "string" }, open: { type: "string" } },
};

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

// ---------- Claude (Anthropic) ----------
// Paid per use (a few cents a question), opt-in. The key is SCRIBE_AI_KEY, or ANTHROPIC_API_KEY,
// or a sign-in made with `ant auth login`. Claude can search the web itself (two searches at most);
// "go deeper" asks it to think harder rather than switching model.
let anthropicClient = null;
async function claude(ai) {
  if (!anthropicClient || anthropicClient.key !== ai.key) {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    // One retry, then the local model answers: someone is waiting mid-walk.
    anthropicClient = { key: ai.key, client: new Anthropic({ ...(ai.key ? { apiKey: ai.key } : {}), maxRetries: 1, timeout: 60000 }) };
  }
  return anthropicClient.client;
}

// A question that needs working out rather than recall: ages, years, counts, order of events.
export const needsWorking = (q) => /\b(how (old|long|many|much)|what year|which year|years?|ages?|older|younger|before or after|timeline|alive (when|at|during)|did (he|she|they) (die|live)|still alive|count|add up|math)\b/i.test(String(q || ""));
const lastUser = (convo) => {
  const m = [...convo].reverse().find((x) => x.role === "user");
  return typeof m?.content === "string" ? m.content : (m?.content || []).map((b) => b.text || "").join(" ");
};

// What a call cost, for the server log, so spending is visible. US dollars per million tokens.
const CLAUDE_PRICE = { "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-5": [2, 10], "claude-opus-5-5": [4, 20], "claude-fable-5-2": [8, 40] };
export function claudeCost(model, usage = {}) {
  const [inP, outP] = CLAUDE_PRICE[model] || [4, 20];
  const searches = usage.server_tool_use?.web_search_requests || 0;
  const dollars = ((usage.input_tokens || 0) * inP + (usage.cache_creation_input_tokens || 0) * inP * 1.25
    + (usage.cache_read_input_tokens || 0) * inP * 0.1 + (usage.output_tokens || 0) * outP) / 1e6 + searches * 0.01;
  return { dollars, searches, input: (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0), output: usage.output_tokens || 0 };
}
function logCost(what, model, usages) {
  const all = usages.map((u) => claudeCost(model, u));
  const sum = (k) => all.reduce((a, c) => a + c[k], 0);
  console.log(`Claude ${what} (${model}): ${sum("input")} in, ${sum("output")} out${sum("searches") ? `, ${sum("searches")} searches` : ""}, about ${(sum("dollars") * 100).toFixed(2)} cents`);
}

// System messages become blocks; with more than one, the first (the stable part of the companion
// prompt) is cached, so follow-up questions in the same chapter pay a small fraction for it.
const claudeSplit = (messages) => ({
  system: (() => {
    const sys = messages.filter((m) => m.role === "system").map((m) => String(m.content));
    if (sys.length < 2) return sys.join("\n\n");
    return sys.map((text, i) => ({ type: "text", text, ...(i === 0 ? { cache_control: { type: "ephemeral" } } : {}) }));
  })(),
  // The conversation must start with the listener; drop anything before their first turn.
  messages: messages.filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content) }))
    .filter((m, i, all) => all.slice(0, i + 1).some((x) => x.role === "user")),
});

async function anthropicAnswer(ai, messages, { onText, onStatus, deep = false }) {
  const client = await claude(ai);
  const { system, messages: convo } = claudeSplit(messages);
  let text = "";
  const sources = new Set(), usages = [];
  for (let round = 0; round < 4; round++) {
    const stream = client.beta.messages.stream({
      model: ai.model,
      max_tokens: deep ? 16000 : 4000,
      system,
      messages: convo,
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 1 }],
      output_config: { effort: deep ? "high" : "low" },
      // Haiku thinks by default; for quick answers that is most of the wait, so it is off, except
      // for questions that need working out (ages, years, counts), where it got them wrong without.
      ...(/haiku/.test(ai.model) && !deep && !needsWorking(lastUser(convo)) && process.env.SCRIBE_QUICK_THINKING !== "on" ? { thinking: { type: "disabled" } } : {}),
      // If Claude declines, the API retries on a fallback model it picks (not offered for Haiku).
      ...(/haiku/.test(ai.model) ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }),
    });
    stream.on("text", (t) => { text += t; onText(t); });
    stream.on("contentBlock", (b) => {
      if (b.type === "server_tool_use" && b.name === "web_search") onStatus?.(`Searching the web for ${b.input?.query || "that"}`);
    });
    const msg = await stream.finalMessage();
    usages.push(msg.usage || {});
    for (const b of msg.content) {
      if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
        for (const r of b.content.slice(0, 2)) if (r.title) sources.add(`Web: ${r.title}`);
      }
    }
    if (msg.stop_reason === "pause_turn") { convo.push({ role: "assistant", content: msg.content }); continue; }
    if (msg.stop_reason === "refusal" && !text.trim()) { text = "I'd rather not answer that one."; onText(text); }
    break;
  }
  logCost(deep ? "deep answer" : "answer", ai.model, usages);
  return { text, sources: [...sources] };
}

// ---------- public ----------
// Streams an answer. onSentence gets each whole sentence; onStatus gets "Looking up ..." notices.
// Speech has no use for markdown.
export const plain = (s) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_#`]+/g, "");

const RUNNERS = { gemini: geminiAnswer, openai: openaiAnswer, anthropic: anthropicAnswer, ollama: ollamaAnswer };

// fallback: a second provider (the local model) to answer with if this one fails before saying
// anything, for example with no internet or an expired key.
export async function answer(ai, messages, { onSentence, onStatus, deep = false, fallback = null } = {}) {
  const split = sentenceSplitter((s) => onSentence?.(plain(s)));
  let said = false;
  const onText = (t) => { said = true; split.push(t); };
  let out;
  try {
    out = await (RUNNERS[ai.provider] || ollamaAnswer)(ai, messages, { onText, onStatus, deep });
  } catch (err) {
    if (!fallback || said) throw err;
    console.error(`${ai.provider} failed, answering with ${fallback.model}:`, err.message);
    out = await (RUNNERS[fallback.provider] || ollamaAnswer)(fallback, messages, { onText, onStatus });
  }
  split.end();
  return { text: plain(out.text).trim(), sources: out.sources };
}

// How the model can look things up: "web" (Claude's own web search), true (the lookup tool), or false.
export const canLookUp = (ai) => (ai.provider === "anthropic" ? "web" : ai.provider === "ollama" || ai.provider === "gemini");

// One JSON reply, no streaming (used for the ledger summary).
export async function chatJson(ai, messages, schema = null) {
  if (ai.provider === "anthropic") {
    const client = await claude(ai);
    const { system, messages: convo } = claudeSplit(messages);
    const msg = await client.messages.create({
      model: ai.model, max_tokens: 4000, system, messages: convo,
      output_config: { effort: "low", ...(schema ? { format: { type: "json_schema", schema } } : {}) },
    });
    logCost("notes", ai.model, [msg.usage || {}]);
    const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  }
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
