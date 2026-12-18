// Scribe phone app: reads aloud, listens, talks, and asks the server to file notes.
import { classify, isEcho, reply, unfinished } from "./intent.js";
import { renderNotes } from "./notes.js";
import { planPassage, asText, sentenceStart, resumeLine } from "./narration.js";
import { PcSpeaker, Listener, pcVoices, transcribe } from "./voice.js";

const $ = (id) => document.getElementById(id);
const ui = {
  page: $("page"), where: $("where"), bookName: $("bookName"), chapNum: $("chapNum"), status: $("status"),
  play: $("play"), playIcon: $("playIcon"), prev: $("prev"), next: $("next"), ask: $("ask"),
  convo: $("convo"), convoRef: $("convoRef"), heard: $("heard"), log: $("log"), endSession: $("endSession"),
  goto: $("goto"), gotoTitle: $("gotoTitle"), gotoBody: $("gotoBody"),
  notes: $("notes"), notesTitle: $("notesTitle"), notesBody: $("notesBody"),
  settings: $("settings"), voices: $("voices"), rate: $("rate"), pitch: $("pitch"), pause: $("pause"),
  rateOut: $("rateOut"), progress: $("progress"), nowRef: $("nowRef"), gotoBack: $("gotoBack"), pitchOut: $("pitchOut"), pauseOut: $("pauseOut"), micInfo: $("micInfo"),
};

const prefs = {
  get voice() { return localStorage.getItem("scribe.voice") || ""; },
  set voice(v) { localStorage.setItem("scribe.voice", v); },
  get rate() { return Number(localStorage.getItem("scribe.rate") || 0.9); },
  set rate(v) { localStorage.setItem("scribe.rate", v); },
  get pitch() { return Number(localStorage.getItem("scribe.pitch") || 1); },
  set pitch(v) { localStorage.setItem("scribe.pitch", v); },
  // Scales every pause in the narration (1 = as an audiobook narrator would).
  get pauseScale() { return Number(localStorage.getItem("scribe.pauseScale") || 1); },
  set pauseScale(v) { localStorage.setItem("scribe.pauseScale", v); },
  // "pc": Kokoro voices from the computer; "phone": the phone's own text-to-speech.
  get engine() { return localStorage.getItem("scribe.engine") || "pc"; },
  set engine(v) { localStorage.setItem("scribe.engine", v); },
  get pcVoice() { return localStorage.getItem("scribe.pcVoice") || "af_heart"; },
  set pcVoice(v) { localStorage.setItem("scribe.pcVoice", v); },
  // Which microphone to listen with ("" = the phone's default).
  get mic() { return localStorage.getItem("scribe.mic") || ""; },
  set mic(v) { localStorage.setItem("scribe.mic", v); },
};
// This listening session, recorded per book in the library (see server/lib/sessions.mjs).
const session = { id: null, questions: 0, readingMs: 0, readingFrom: 0, books: new Set(), timer: null };
const pc = { ok: false, voices: [], speaker: new PcSpeaker() };
const usePcVoice = () => pc.ok && prefs.engine === "pc";

const state = {
  textId: localStorage.getItem("scribe.text") || "bible", index: null, book: null,
  chapter: 1, vi: 0,              // vi = index into the chapter's verse list
  mode: "idle",                   // idle | reading | listening | thinking | speaking
  session: false,
  history: [], stopAt: null,      // the conversation since reading stopped, and where it stopped
  earlier: [],                    // this session's earlier conversations [{ ref, role, content }]
  asking: null,                   // the answer in progress { seq, text, controller, spokeAt }
  askSeq: 0,
  spoken: "",                     // what is being said out loud now (for echo checks)
  token: 0,                       // bumps on every stop, so late speech events are ignored
};

// ---------- server ----------
async function api(path, body) {
  const res = await fetch(`api/${path}`, body ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  } : undefined);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.status);
  return data;
}

// ---------- status ----------
const LABEL = { idle: "Ready", reading: "Reading", listening: "Listening", thinking: "Thinking", speaking: "Answering" };
const PLAY = '<path d="M8 5v14l11-7z"/>', PAUSE = '<path d="M6 19h4V5H6zm8-14v14h4V5z"/>';
function setMode(mode) {
  if (state.mode === "reading" && mode !== "reading" && session.readingFrom) { session.readingMs += Date.now() - session.readingFrom; session.readingFrom = 0; }
  if (mode === "reading" && state.mode !== "reading") session.readingFrom = Date.now();
  state.mode = mode;
  ui.status.textContent = LABEL[mode];
  ui.status.className = `status ${mode}`;
  ui.playIcon.innerHTML = mode === "reading" ? PAUSE : PLAY;
  ui.play.setAttribute("aria-label", mode === "reading" ? "Pause" : "Play");
  ui.ask.classList.toggle("live", mode === "listening");
  if (mode === "reading") setTimeout(() => { if (state.mode === "reading") ui.convo.hidden = true; }, 1500);
  else if (mode !== "idle") ui.convo.hidden = false;
}
function log(role, text) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.textContent = text;
  ui.log.prepend(div);
  return div;
}

// ---------- text and page ----------
const verses = () => state.book.chapters[state.chapter - 1];
const current = () => verses()[state.vi];
const prose = () => state.index?.unit && state.index.unit !== "verse";
// "Genesis 1:9" for the Bible; "Chapter 3" for a novel (paragraph numbers mean nothing out loud).
const ref = () => (prose() ? `Chapter ${state.chapter}` : `${state.book.name} ${state.chapter}:${current().n}`);
const spokenPlace = () => (prose() ? `chapter ${state.chapter}` : `${state.book.name}, chapter ${state.chapter}, verse ${current().n}`);

function renderChapter() {
  ui.bookName.textContent = state.book.name;
  ui.chapNum.textContent = state.chapter;
  const frag = document.createDocumentFragment();
  const h = document.createElement("h2");
  const ct = state.book.chapterTitles?.[state.chapter - 1];
  h.textContent = prose() ? `Chapter ${state.chapter}${ct ? `: ${ct}` : ""}` : `${state.book.name} ${state.chapter}`;
  frag.append(h);
  verses().forEach((v, i) => {
    const s = document.createElement("span");
    s.className = "v";
    s.dataset.i = i;
    if (prose()) s.classList.add("para"); else s.innerHTML = `<sup>${v.n}</sup>`;
    s.append(document.createTextNode(v.t + " "));
    frag.append(s);
  });
  ui.page.replaceChildren(frag);
  markVerse(state.vi, false);
  if (state.vi > 0) ui.page.querySelectorAll(".v")[state.vi]?.scrollIntoView({ block: "center" });
  else ui.page.scrollTop = 0;
}
function markVerse(i, scroll = true) {
  state.vi = i;
  session.books?.add(state.book.id);
  const spans = ui.page.querySelectorAll(".v");
  spans.forEach((s, k) => { s.classList.toggle("now", k === i); s.classList.toggle("done", k < i); });
  if (scroll && spans[i]) spans[i].scrollIntoView({ block: "center", behavior: "smooth" });
  ui.convoRef.textContent = ref();
  ui.nowRef.textContent = ref();
  ui.progress.style.width = `${((i + 1) / spans.length) * 100}%`;
  saveProgress();
}
async function loadBook(bookId, chapter = 1, vi = 0) {
  state.book = await getBook(bookId);
  state.chapter = Math.max(1, Math.min(chapter, state.book.chapters.length));
  state.vi = Math.max(0, Math.min(vi, verses().length - 1));
  renderChapter();
}
let saveTimer;
function saveProgress() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api("progress", {
    textId: state.textId, bookId: state.book.id, chapter: state.chapter, verse: state.vi,
  }).catch(() => {}), 1000);
}

// ---------- voices ----------
function englishVoices() { return speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang)); }
const NATURAL = /natural|neural|premium|enhanced|wavenet|studio|journey|siri|online/i;
function voiceScore(v) {
  return (NATURAL.test(v.name) ? 4 : 0) + (v.localService === false ? 2 : 0) + (/en[-_]US/i.test(v.lang) ? 1 : 0) + (v.default ? 0.5 : 0);
}
function chosenVoice() {
  const vs = englishVoices();
  return vs.find((v) => v.name === prefs.voice) || vs.sort((a, b) => voiceScore(b) - voiceScore(a))[0] || null;
}
function renderVoices() {
  const vs = englishVoices().sort((a, b) => voiceScore(b) - voiceScore(a) || a.name.localeCompare(b.name));
  const cur = usePcVoice() ? null : chosenVoice();
  const pcItems = [];
  if (pc.ok) {
    const head = document.createElement("li");
    head.innerHTML = '<div class="group-title">From your computer (Kokoro)</div>';
    pcItems.push(head);
    for (const v of pc.voices) {
      const li = document.createElement("li"), b = document.createElement("button");
      b.className = usePcVoice() && prefs.pcVoice === v.id ? "cur" : "";
      b.innerHTML = `<span><span class="vname"></span><br><span class="vmeta"></span></span>${v.natural ? '<span class="tag">natural</span>' : v.blend ? '<span class="tag">blend</span>' : v.best ? '<span class="tag">best</span>' : ""}`;
      b.querySelector(".vname").textContent = v.name;
      b.querySelector(".vmeta").textContent = `${v.accent} ${v.gender}`;
      b.onclick = () => { prefs.engine = "pc"; prefs.pcVoice = v.id; renderVoices(); preview(); };
      li.append(b);
      pcItems.push(li);
    }
    const head2 = document.createElement("li");
    head2.innerHTML = '<div class="group-title">On this phone</div>';
    pcItems.push(head2);
  }
  ui.voices.replaceChildren(...pcItems, ...(vs.length ? vs : [null]).map((v) => {
    const li = document.createElement("li");
    if (!v) { li.innerHTML = '<p class="hint">No English voices found. Install a text-to-speech voice in the phone settings.</p>'; return li; }
    const b = document.createElement("button");
    b.className = v === cur ? "cur" : "";
    b.innerHTML = `<span><span class="vname"></span><br><span class="vmeta"></span></span>${voiceScore(v) >= 4 ? '<span class="tag">natural</span>' : ""}`;
    b.querySelector(".vname").textContent = v.name.replace(/^(Microsoft|Google|Android)\s+/i, "");
    b.querySelector(".vmeta").textContent = `${v.lang}${v.localService === false ? " · online" : ""}`;
    b.onclick = () => { prefs.engine = "phone"; prefs.voice = v.name; renderVoices(); preview(); };
    li.append(b);
    return li;
  }));
}
speechSynthesis.onvoiceschanged = () => { if (ui.settings.open) renderVoices(); };
function preview() {
  stopSpeaking();
  const k = prefs.pauseScale;
  enqueue([{ text: "The Book of Genesis.", pause: 1400 * k }, { text: "Chapter One.", pause: 1100 * k },
    { text: "In the beginning, God created the heavens and the earth.", pause: 420 * k },
    { text: "The earth was formless and empty. Darkness was on the surface of the deep, and God's Spirit was hovering over the surface of the waters.", pause: 0 }]);
}

// ---------- audiobooks: the real narrator, from the computer ----------
// The book's paragraphs carry when they are spoken (s, e in seconds), so the text follows the audio.
const player = new Audio();
player.preload = "auto";
let playerText = null;
const isAudiobook = () => Boolean(state.index?.audio);

function followAudio(t) {
  const chs = state.book.chapters;
  const startOf = (i) => chs[i]?.[0]?.s ?? Infinity;
  let c = state.chapter - 1;
  if (!(startOf(c) <= t && t < startOf(c + 1))) {
    c = chs.findIndex((_, i) => startOf(i) <= t && t < startOf(i + 1));
    if (c < 0) return;
  }
  if (c + 1 !== state.chapter) { state.chapter = c + 1; state.vi = 0; renderChapter(); }
  let vi = 0;
  chs[c].forEach((p, i) => { if (p.s <= t) vi = i; });
  if (vi !== state.vi) markVerse(vi);
  state.spoken = chs[c][vi]?.t || "";
  state.audioAt = t;
}

async function readAudio() {
  if (!state.session) await startSession();
  stopSpeaking();
  state.offered = false;
  setMode("reading");
  const token = state.token;
  if (playerText !== state.textId) { player.src = `api/audio?text=${encodeURIComponent(state.textId)}`; playerText = state.textId; }
  // Pick up a few seconds before where it stopped, if that was in this paragraph; else at its start.
  const p = verses()[state.vi];
  const at = state.audioAt != null && p && state.audioAt >= p.s && state.audioAt <= p.e + 1 ? Math.max(p.s, state.audioAt - 3) : (p?.s ?? 0);
  if (player.readyState < 1) await new Promise((r) => player.addEventListener("loadedmetadata", r, { once: true }));
  if (token !== state.token) return;
  player.currentTime = at;
  player.ontimeupdate = () => { if (token === state.token && !player.paused) followAudio(player.currentTime); };
  player.onended = () => { if (token === state.token) { setMode("listening"); log("system", `Finished ${state.index.title}.`); } };
  try { await player.play(); }
  catch (e) { if (token === state.token) { setMode("idle"); log("system", `Could not play the audiobook: ${e.message}`); } }
}

// ---------- speaking ----------
function stopSpeaking() {
  state.token++;
  speechSynthesis.cancel();
  pc.speaker.stop();
  player.pause();
  state.spoken = "";
  state.held = false;
  clearTimeout(offerTimer);
}

// Natural voices (Chatterbox) load only when needed and unload after a few idle minutes. While one
// loads, its Kokoro stand-in reads; "Loading voice" shows only if nothing is playing yet.
const natural = { watching: false, readyAt: 0 };
async function watchNaturalVoice() {
  if (!usePcVoice() || !prefs.pcVoice.startsWith("cb_") || natural.watching || Date.now() - natural.readyAt < 60_000) return;
  natural.watching = true;
  // While it loads, the voice's Kokoro stand-in reads, so this shows only if nothing is playing yet.
  const show = (on) => {
    if (on && (state.mode === "reading" || state.mode === "speaking")) on = false;
    ui.status.textContent = on ? "Loading voice" : LABEL[state.mode];
    ui.status.className = on ? "status loading" : `status ${state.mode}`;
  };
  try {
    let s = await fetch("api/voice/natural/warm", { method: "POST" }).then((r) => r.json());
    for (let i = 0; i < 180 && (s.state === "loading" || (s.state === "off" && !s.note)); i++) {
      show(true);
      await new Promise((r) => setTimeout(r, 1000));
      s = await fetch("api/voice/natural").then((r) => r.json());
    }
    if (s.state === "ready") natural.readyAt = Date.now();
  } catch { /* the reading itself reports problems */ } finally {
    natural.watching = false;
    show(false);
  }
}

// Queues speech: plain text, or narration segments [{ text, pause }] (PC voices honour the pauses).
// PC voices report the playback position (ontime); phone voices report word boundaries, if any.
function enqueue(what, { onstart, ontime, onboundary, onend } = {}) {
  const token = state.token;
  const segments = typeof what === "string" ? [{ text: what, pause: 0 }] : what;
  const plain = segments.map((s) => s.text).join(" ");
  if (usePcVoice()) {
    watchNaturalVoice();
    pc.speaker.enqueue({ segments: segments.map(({ text, pause }) => ({ text, pause })) }, { voice: prefs.pcVoice, speed: prefs.rate }, {
      onstart: () => { if (token === state.token) { state.spoken = plain; onstart?.(); } },
      ontime: (ms, marks) => { if (token === state.token) ontime?.(ms, marks); },
      onend: (ok) => { if (token === state.token) onend?.(ok); },
    });
    return;
  }
  const u = new SpeechSynthesisUtterance(plain);
  const v = chosenVoice();
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = prefs.rate;
  u.pitch = prefs.pitch;
  let ended = false, watchdog = null;
  const finish = (ok) => {
    if (ended) return;
    ended = true;
    clearTimeout(watchdog);
    if (token === state.token) onend?.(ok);
  };
  u.onstart = () => {
    if (token !== state.token) return;
    state.spoken = plain;
    onstart?.();
    // Some browsers never report the end of speech; move on if it runs far past its length.
    watchdog = setTimeout(() => finish(true), (plain.length / (14 * prefs.rate)) * 2000 + 5000);
  };
  u.onboundary = (e) => { if (token === state.token) onboundary?.(e.charIndex); };
  u.onend = () => finish(true);
  u.onerror = (e) => finish(!(e.error === "interrupted" || e.error === "canceled"));
  speechSynthesis.speak(u);
}

// Says something short; resolves when it has been said.
function speak(text) {
  return new Promise((resolve) => enqueue(text, { onend: resolve }));
}
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// ---------- reading ----------
const bookCache = new Map();
async function getBook(id) {
  if (!bookCache.has(id)) bookCache.set(id, await api(`book?text=${state.textId}&book=${id}`));
  return bookCache.get(id);
}

// Which verse is being read at a playback time: the segment playing, then how far into it.
function verseAt(passage, ms, marks) {
  let k = -1;
  for (let i = 0; i < marks.length; i++) if (marks[i][0] <= ms) k = i;
  while (k >= 0 && !passage.segments[k].verses) k--; // titles and headings: no verse yet
  if (k < 0) return null;
  const s = passage.segments[k], [a, b] = marks[k];
  const at = Math.min(1, Math.max(0, (ms - a) / Math.max(1, b - a))) * s.text.length;
  let vi = s.verses[0].vi;
  for (const v of s.verses) if (v.at <= at) vi = v.vi;
  return vi;
}

// Reads from the current verse on, one passage ahead, like an audiobook.
// reason: "start" (a session or a jump), "resume" (after a pause or a talk).
// lead: anything to say first, such as "Okay, picking it back up at verse nine."
async function read(reason = "start", lead = []) {
  if (isAudiobook()) return readAudio();
  if (!state.session) await startSession();
  stopSpeaking();
  state.offered = false;
  setMode("reading");
  const token = state.token;
  let first = true;

  const queueFrom = (book, chapter, start) => {
    if (token !== state.token) return;
    const p = planPassage({ index: state.index, book, chapter, start, reason: first ? reason : "auto",
      lead: first ? lead : [], maxChars: first ? 120 : 750, pauseScale: prefs.pauseScale });
    first = false;
    const flat = asText(p);
    let queuedNext = false, estimate = null, boundaries = false;
    const queueNext = async () => {
      if (queuedNext || !p.next) return;
      queuedNext = true;
      if (!p.next.nextBook) return queueFrom(book, p.next.chapter, p.next.start);
      const i = state.index.books.findIndex((b) => b.id === book.id);
      try { queueFrom(await getBook(state.index.books[i + 1].id), 1, 0); } catch {}
    };
    enqueue(usePcVoice() ? p.segments : flat.text, {
      onstart: () => {
        if (book !== state.book || p.chapter !== state.chapter) {
          state.book = book; state.chapter = p.chapter; state.vi = p.start; renderChapter();
        }
        markVerse(p.start);
        queueNext(); // the next passage is prepared now, so it follows without a gap
        if (!usePcVoice()) {
          // Phone voices often give no word timing: move the highlight by elapsed time.
          const t0 = performance.now();
          estimate = setInterval(() => {
            if (boundaries || token !== state.token) return clearInterval(estimate);
            const ci = ((performance.now() - t0) / 1000) * 14 * prefs.rate;
            const m = flat.marks.filter((x) => x.at <= ci).pop();
            if (m && m.vi !== state.vi) markVerse(m.vi);
          }, 400);
        }
      },
      ontime: (ms, marks) => { const vi = verseAt(p, ms, marks); if (vi != null && vi !== state.vi) markVerse(vi); },
      onboundary: (ci) => {
        boundaries = true;
        const m = flat.marks.filter((x) => x.at <= ci).pop();
        if (m && m.vi !== state.vi) markVerse(m.vi);
      },
      onend: (ok) => {
        clearInterval(estimate);
        if (!p.next && ok) { setMode("listening"); log("system", `Finished ${state.index.title}.`); }
      },
    });
  };
  queueFrom(state.book, state.chapter, state.vi);
}

// Stop reading and listen (voice, a button, or the earbuds). Remembers where, and when.
function interrupt() {
  if (state.mode === "reading" || state.mode === "speaking") stopSpeaking();
  if (!state.stopAt) {
    state.stopAt = { bookId: state.book.id, chapter: state.chapter, verse: current().n, since: Date.now() };
    state.history = [];
  }
  setMode("listening");
}

// Back to the reading after a pause or a conversation, the way a person would pick it up:
// from the start of the interrupted sentence, with a few words if there was a real break.
function resumeReading({ to = null, phrase = true } = {}) {
  const at = state.stopAt;
  const talked = state.history.some((m) => m.role === "user");
  const away = at ? Date.now() - at.since : 0;
  const long = away > 120000 || state.history.length > 4;
  closeConversation();
  const vi = sentenceStart(verses(), to ?? state.vi);
  markVerse(vi);
  const fresh = !state.session || (!talked && away > 120000);
  const lead = [];
  if (!fresh && phrase && (talked || away > 15000)) {
    lead.push(resumeLine({ book: state.book, chapter: state.chapter, verse: current().n, long, unit: state.index.unit,
      pick: vi === 0 ? pick([1, 3]) : Math.floor(Math.random() * 4) }));
  }
  return read(fresh ? "start" : "resume", lead);
}

async function say(text) {
  setMode("speaking");
  log("assistant", text);
  await speak(text);
  if (state.mode === "speaking") setMode("listening");
}

// After an answer, if the listener goes quiet, ask whether to carry on (once).
let offerTimer = null;
function offerToContinue(delay = 6000) {
  clearTimeout(offerTimer);
  offerTimer = setTimeout(async () => {
    if (state.mode !== "listening" || !state.stopAt || state.offered || listener?.active) return;
    state.offered = true;
    await say(pick(["Ready to keep going?", "Shall I pick the reading back up?",
      "Any other questions, or shall we keep going?", "Want me to carry on with the reading?"]));
  }, delay);
}

// File the conversation into the ledger, without holding up the reading.
function closeConversation() {
  const at = state.stopAt, history = state.history;
  cancelAsk();
  state.stopAt = null; state.history = []; state.offered = false; state.deep = false;
  clearTimeout(offerTimer);
  if (!at || !history.some((m) => m.role === "user")) return;
  // Keep it for the rest of the session, so a later question can refer back to it.
  const where = prose() ? `chapter ${at.chapter}` : `${state.book.name} ${at.chapter}:${at.verse}`;
  state.earlier.push(...history.map(({ role, content }) => ({ ref: where, role, content })));
  if (state.earlier.length > 60) state.earlier = state.earlier.slice(-60);
  const sources = history.flatMap((m) => m.sources || []);
  api("close", { textId: state.textId, ...at, sessionId: session.id,
    history: history.map(({ role, content }) => ({ role, content })), sources })
    .then((r) => r.saved && log("system", `Saved to your notes: ${r.file.replace(/\\/g, "/")}`))
    .catch((e) => log("system", `Could not save notes: ${e.message}`));
}

// ---------- what the listener said ----------
// said: false for commands that come from a button or the earbuds (Play), which are not the
// listener's words and so are not shown as a bubble in the conversation.
async function handle(text, { said = true } = {}) {
  const c = classify(text);
  if (c.kind === "empty") return;
  clearTimeout(offerTimer);
  const wasReading = state.mode === "reading";
  if (state.mode === "reading" || state.mode === "speaking") interrupt();
  if (said) log("user", text);
  // An answer to "ready to keep going?"
  if (state.offered) {
    state.offered = false;
    const r = reply(text);
    if (r === "yes") return resumeReading();
    if (r === "no") return say(pick(["Sure, take your time.", "No problem. Whenever you're ready."]));
  }
  switch (c.kind) {
    case "remark":
      if (!state.stopAt) return;
      state.history.push({ role: "user", content: text });
      await say(pick(["Mm-hmm.", "It is, isn't it.", "Right."]));
      return offerToContinue(4000);
    case "fragment": return;
    case "deep": {
      const first = !state.deep;
      state.deep = true;
      // Deeper on what was just discussed, or ask what to dig into.
      if (state.history.some((m) => m.role === "user")) return ask(text, { firstDeep: first });
      if (!state.stopAt) interrupt();
      await say(pick(["Sure. What would you like to dig into?", "Happy to. What's on your mind?"]));
      return;
    }
    case "continue": return resumeReading({ phrase: !wasReading });
    case "repeat": return resumeReading({ to: Math.max(0, state.vi - (wasReading ? 0 : 1)), phrase: false });
    case "back": return resumeReading({ to: Math.max(0, state.vi - 1), phrase: false });
    case "nextChapter":
      closeConversation();
      if (state.chapter < state.book.chapters.length) { state.chapter++; state.vi = 0; renderChapter(); }
      return read("start");
    case "where":
      await say(`We're in ${spokenPlace()}.`);
      return wasReading ? resumeReading({ phrase: false }) : undefined;
    case "pause": return say(pick(["Okay.", "Sure."]));
    case "stopSession": {
      closeConversation();
      await say(`Okay, stopping here, at ${spokenPlace()}. Your notes are saved.`);
      return endSession();
    }
    default: return ask(text);
  }
}

// Drops the answer in progress (the listener carried on talking, or moved on).
function cancelAsk() {
  const a = state.asking;
  if (!a) return null;
  state.asking = null;
  a.controller.abort();
  a.bubble?.remove();
  return a;
}

async function ask(text, { firstDeep = false, merged = false } = {}) {
  setMode("thinking");
  if (!merged) session.questions++;
  const at = state.stopAt;
  const me = { seq: ++state.askSeq, text, controller: new AbortController(), spokeAt: 0, bubble: null };
  state.asking = me;
  const live = () => state.asking === me && state.stopAt === at;
  let reply = "", sources = [], bubble = null, spoke = false, last = Promise.resolve(true);
  // A soft hum (a tone, not a voice) the moment it has heard you, so there is no dead air;
  // words only if the answer is slow to start. The phone's own voices cannot play it.
  if (!merged && usePcVoice()) speak("[hum]");
  const filler = setTimeout(() => {
    if (!spoke && live()) speak(state.deep
      ? pick(["Let me think that through properly.", "Give me a moment to think about that.", "Let me really think about that."])
      : pick(["Let me think about that.", "One moment.", "Let me work that out."]));
  }, state.deep ? 1500 : 3000);
  try {
    const res = await fetch("api/ask", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ textId: state.textId, bookId: at.bookId, chapter: at.chapter, verse: at.verse,
        history: state.history.map(({ role, content }) => ({ role, content })), utterance: text,
        earlier: state.earlier.slice(-24), deep: Boolean(state.deep), firstDeep }),
      signal: me.controller.signal,
    });
    if (!res.ok) throw new Error(res.status);
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (!live()) return; // they moved on or kept talking; drop the rest
        if (msg.status) log("system", msg.status);
        if (msg.say) {
          clearTimeout(filler);
          if (!bubble) { bubble = me.bubble = log("assistant", ""); me.spokeAt = Date.now(); setMode("speaking"); }
          reply += (reply ? " " : "") + msg.say;
          bubble.textContent = reply;
          spoke = true;
          last = speak(msg.say); // queued behind earlier sentences
        }
        if (msg.done) { sources = msg.sources || []; if (msg.reply) reply = msg.reply; }
        if (msg.error) throw new Error(msg.error);
      }
    }
    clearTimeout(filler);
    if (!live()) return;
    if (sources.length) log("system", `Sources: ${sources.join("; ")}`);
    state.history.push({ role: "user", content: text }, { role: "assistant", content: reply, sources });
    me.bubble = null; // the answer is complete: it stays on screen and in the conversation
    if (spoke) await last;
    if (state.asking === me) state.asking = null;
    if (state.stopAt !== at || state.asking) return;
    if (state.mode === "speaking" || state.mode === "thinking") setMode("listening");
    offerToContinue();
  } catch (e) {
    clearTimeout(filler);
    if (e.name === "AbortError" || !live()) return;
    state.asking = null;
    await say("I could not reach the AI on your computer. Check that the Scribe server is running.");
  }
}

// The listener spoke while Scribe was thinking or answering. If it came hard on the heels of
// their last words (the answer had not started, or had only just started), it is the rest of the
// same thought: drop that answer and ask again with the whole thing. Otherwise they are cutting
// in with something new: stop, keep what was said so far, and take the new words.
function cutIn(text) {
  const a = state.asking;
  if (!a) return { text, merged: false };
  const sameThought = !a.spokeAt || Date.now() - a.spokeAt < 4000;
  const said = a.bubble?.textContent || "";
  cancelAsk();
  stopSpeaking();
  // If the answer had already been written in full, it is in the conversation: take it back out.
  const h = state.history, inHistory = h.at(-2)?.role === "user" && h.at(-2).content === a.text;
  const full = inHistory ? h.splice(-2, 2)[1].content : "";
  if (sameThought) return { text: `${a.text.replace(/(\.\.\.|…)\s*$/, "")} ${text}`.trim(), merged: true };
  const heard = said || full;
  if (heard) {
    if (said) log("assistant", `${said} …`);
    h.push({ role: "user", content: a.text }, { role: "assistant", content: `${heard} (the listener cut in here)` });
  }
  return { text, merged: false };
}

// ---------- listening ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, micBlocked = false;
const MIC_FAIL = { "not-allowed": "Microphone permission is off for this site.",
  "service-not-allowed": "This browser has no speech recognition service on this phone.",
  "network": "Speech recognition needs a service this phone does not have.",
  "audio-capture": "No microphone found.", "language-not-supported": "English speech recognition is not installed." };
// Everything the listener says comes through here. A thought that trails off ("so if they all
// died in the flood...") is held for a moment in case more is coming; words spoken while Scribe
// is thinking or answering either finish the last thought or cut in (see cutIn).
let pending = null, pendingTimer = null;
const WAIT_FOR_MORE = 2500;
function flushPending() {
  clearTimeout(pendingTimer);
  const t = pending;
  pending = null;
  ui.heard.textContent = "";
  if (t) routeSpeech(t);
}
function onHeard(text) {
  clearTimeout(pendingTimer);
  if (pending) { text = `${pending.replace(/(\.\.\.|…|-)\s*$/, "")} ${text}`; pending = null; }
  if (classify(text).kind === "talk" && unfinished(text)) {
    pending = text;
    ui.heard.textContent = text;
    if (state.mode === "reading" || (state.mode === "speaking" && !state.asking)) interrupt();
    pendingTimer = setTimeout(flushPending, WAIT_FOR_MORE);
    return;
  }
  routeSpeech(text);
}
function routeSpeech(text) {
  const kind = classify(text).kind;
  if (state.asking) {
    if (kind === "talk" || kind === "fragment") {
      const next = cutIn(text);
      log("user", text);
      return ask(next.text, { merged: next.merged });
    }
    cancelAsk();
  }
  return handle(text);
}
// Names from the chapter being read, so Whisper spells "Nephilim" rather than "Nephilines".
function sttHint() {
  const verses = state.book?.chapters?.[state.chapter - 1] || [];
  const names = new Set();
  for (const v of verses) for (const m of String(v.t).matchAll(/(?<=[a-z,;]\s)([A-Z][a-z]{3,})/g)) names.add(m[1]);
  return [state.book?.name, ...[...names].slice(0, 25)].filter(Boolean).join(", ");
}

// With the PC voice service: the mic is cut into utterances on the phone and Whisper reads them.
// When someone starts talking, the reading holds; if it was only noise or our own voice, it carries on.
let listener = null;
async function startWhisper() {
  if (listener || micBlocked) return;
  listener = new Listener({
    onSpeechStart: () => {
      clearTimeout(offerTimer);
      clearTimeout(pendingTimer); // they are finishing the thought: wait for it
      if (state.mode === "reading" || state.mode === "speaking") {
        if (usePcVoice()) { pc.speaker.hold(); state.held = true; } else interrupt();
      }
      if (state.mode !== "thinking") ui.heard.textContent = "…";
    },
    onUtterance: async (pcm) => {
      let text = "";
      try { text = (await transcribe(pcm, sttHint())).trim(); } catch { text = ""; }
      ui.heard.textContent = pending || "";
      const kind = classify(text).kind;
      // Echo, a stray phrase from the room, or a reaction while it reads ("wow"): keep reading.
      // A short phrase right after an unfinished one, or while Scribe is answering, is the rest
      // of the thought, not noise.
      const midThought = Boolean(pending || state.asking);
      const noise = !text || (state.spoken && isEcho(text, state.spoken)) || (kind === "fragment" && !midThought)
        || (kind === "remark" && (state.held || state.mode === "reading" || (state.asking && !pending)));
      if (state.held) {
        state.held = false;
        if (noise && !pending) return pc.speaker.resume();
      }
      if (noise) return pending ? flushPending() : undefined;
      onHeard(text);
    },
  }, { endMs: 1300, deviceId: prefs.mic });
  try {
    await listener.start();
    ui.micInfo.textContent = `Listening with: ${listener.micName || "the phone's microphone"}. Whisper on your computer turns it into words.`;
    fillMics();
  } catch (e) {
    listener = null;
    micBlocked = true;
    ui.micInfo.textContent = `Voice control is off: ${e.name === "NotAllowedError" ? MIC_FAIL["not-allowed"] : e.message} Use the Ask button to type instead.`;
    log("system", ui.micInfo.textContent);
  }
}
// The microphone list in Settings (names are only shown once the microphone is allowed).
async function fillMics() {
  const sel = $("mic");
  if (!sel || !navigator.mediaDevices?.enumerateDevices) return;
  const mics = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === "audioinput" && d.label);
  if (!mics.length) return;
  sel.innerHTML = "";
  sel.append(new Option("Phone's choice (default)", ""));
  for (const m of mics) if (m.deviceId !== "default" && m.deviceId !== "communications") sel.append(new Option(m.label, m.deviceId));
  sel.value = [...sel.options].some((o) => o.value === prefs.mic) ? prefs.mic : "";
  $("micField").hidden = false;
  sel.onchange = () => {
    prefs.mic = sel.value;
    if (listener) { stopListening(); startListening(); }
  };
}
navigator.mediaDevices?.addEventListener?.("devicechange", () => fillMics());

function stopListening() { listener?.stop(); listener = null; rec?.stop(); rec = null; }

function startListening() {
  if (pc.ok) return startWhisper();
  if (!SR || rec || micBlocked) return;
  rec = new SR();
  rec.lang = "en-US";
  rec.continuous = true;
  rec.interimResults = true;
  rec.onresult = (ev) => {
    const r = ev.results[ev.results.length - 1];
    const heard = r[0].transcript.trim();
    if (!heard) return;
    if (state.spoken && isEcho(heard, state.spoken)) return; // our own voice through a speaker
    ui.heard.textContent = heard;
    if (!r.isFinal) {
      if ((state.mode === "reading" || state.mode === "speaking") && heard.length > 3) interrupt();
      return;
    }
    ui.heard.textContent = "";
    onHeard(heard);
  };
  rec.onerror = (e) => {
    if (MIC_FAIL[e.error]) {
      micBlocked = true;
      ui.micInfo.textContent = `Voice control is off: ${MIC_FAIL[e.error]} Use the Ask button to type instead.`;
      log("system", ui.micInfo.textContent);
    }
  };
  rec.onend = () => { rec = null; if (state.session && !micBlocked) setTimeout(startListening, 250); };
  try { rec.start(); } catch { rec = null; }
}

// ---------- session: wake lock and earbud buttons ----------
let wakeLock = null, silence = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {} }
document.addEventListener("visibilitychange", () => { if (state.session && document.visibilityState === "visible") keepAwake(); });

// A silent looping sound gives the page a media session, so the earbuds' play/pause reaches Scribe.
function silentWav() {
  const rate = 8000, n = rate, buf = new ArrayBuffer(44 + n), d = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); d.setUint32(4, 36 + n, true); w(8, "WAVEfmt "); d.setUint32(16, 16, true);
  d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, rate, true); d.setUint32(28, rate, true);
  d.setUint16(32, 1, true); d.setUint16(34, 8, true); w(36, "data"); d.setUint32(40, n, true);
  for (let i = 0; i < n; i++) d.setUint8(44 + i, 128);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}
function earbuds() {
  if (!("mediaSession" in navigator) || silence) return;
  silence = new Audio(silentWav());
  silence.loop = true;
  silence.play().catch(() => {});
  navigator.mediaSession.metadata = new MediaMetadata({ title: "Scribe", artist: state.index.title });
  // A press while reading stops and listens, and says so, since the phone is in a pocket.
  const toggle = () => {
    if (state.mode !== "reading") return handle("continue", { said: false });
    interrupt();
    say(pick(["Yes?", "Go ahead.", "I'm listening."]));
  };
  navigator.mediaSession.setActionHandler("play", toggle);
  navigator.mediaSession.setActionHandler("pause", toggle);
}

// Sends the session's progress to the server; sendBeacon survives the page closing.
function sessionReport(final = false) {
  if (!session.id) return;
  const readingMs = session.readingMs + (session.readingFrom ? Date.now() - session.readingFrom : 0);
  const body = JSON.stringify({ action: final ? "end" : "update", id: session.id, textId: state.textId,
    bookId: state.book.id, chapter: state.chapter, verse: current().n, readingSec: Math.round(readingMs / 1000),
    questions: session.questions, books: [...session.books] });
  if (final && navigator.sendBeacon) navigator.sendBeacon("api/session", new Blob([body], { type: "application/json" }));
  else fetch("api/session", { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => {});
}
window.addEventListener("pagehide", () => sessionReport(true));

async function startSession() {
  state.session = true;
  state.earlier = [];
  Object.assign(session, { id: null, questions: 0, readingMs: 0, readingFrom: 0, books: new Set([state.book.id]) });
  api("session", { action: "start", textId: state.textId, bookId: state.book.id, chapter: state.chapter, verse: current().n })
    .then((r) => { session.id = r.id; }).catch(() => {});
  clearInterval(session.timer);
  session.timer = setInterval(() => sessionReport(), 30000);
  micBlocked = false;
  await keepAwake();
  earbuds();
  startListening();
  if (!SR && !pc.ok) ui.micInfo.textContent = "This browser cannot listen. Use the Ask button to type a question.";
}
function endSession() {
  closeConversation();
  setMode("idle");
  sessionReport(true);
  clearInterval(session.timer);
  session.id = null;
  stopSpeaking();
  state.session = false;
  stopListening();
  silence?.pause(); silence = null;
  wakeLock?.release().catch(() => {}); wakeLock = null;
  saveProgress();
  setMode("idle");
  ui.convo.hidden = true;
}

// ---------- sheets ----------
document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => b.closest("dialog").close()));
document.querySelectorAll("dialog").forEach((d) => d.addEventListener("click", (e) => { if (e.target === d) d.close(); }));

async function openBooks() {
  ui.gotoTitle.textContent = prose() ? "Chapters" : "Choose a book";
  ui.gotoBack.hidden = true;
  const body = document.createDocumentFragment();
  let section = null, grid = null;
  for (const b of prose() ? [] : state.index.books) {
    if (b.section !== section) {
      section = b.section;
      const t = document.createElement("div"); t.className = "group-title"; t.textContent = section || state.index.title;
      grid = document.createElement("div"); grid.className = "list";
      body.append(t, grid);
    }
    const btn = document.createElement("button");
    btn.textContent = b.name;
    const count = document.createElement("small");
    count.textContent = b.chapters > 1 ? `${b.chapters} chapters` : "1 chapter";
    btn.append(count);
    if (b.id === state.book.id) btn.className = "cur";
    btn.onclick = () => openChapters(b);
    grid.append(btn);
  }
  // A novel is one book: show its chapters straight away.
  if (prose()) {
    const t = document.createElement("div"); t.className = "group-title"; t.textContent = `${state.index.title}: chapters`;
    body.append(t, chapterGrid(state.index.books[0]));
  }
  ui.gotoBody.replaceChildren(body);
  if (!ui.goto.open) ui.goto.showModal();
}
function openChapters(b) {
  ui.gotoTitle.textContent = b.name;
  ui.gotoBack.hidden = false;
  ui.gotoBody.replaceChildren(chapterGrid(b));
  ui.gotoBody.scrollTop = 0;
}
function chapterGrid(b) {
  const grid = document.createElement("div"); grid.className = "grid";
  for (let c = 1; c <= b.chapters; c++) {
    const btn = document.createElement("button");
    btn.textContent = c;
    if (b.id === state.book.id && c === state.chapter) btn.className = "cur";
    btn.onclick = async () => { ui.goto.close(); await jump(b.id, c, 0); };
    grid.append(btn);
  }
  return grid;
}
// Opens a text in the reader: at a given place, or where it was left.
async function openText(id, place = null) {
  if (id !== state.textId || !state.index) {
    if (state.session) endSession();
    stopSpeaking();
    bookCache.clear();
    state.index = await api(`index?text=${id}`);
    state.textId = id;
    state.audioAt = null;
    localStorage.setItem("scribe.text", id);
  }
  const p = place || (await api("progress"))[id];
  await loadBook(p?.bookId || state.index.books[0].id, p?.chapter || 1, p?.verse || 0);
  setMode(state.session ? "listening" : "idle");
}

// ---------- screens: home (your books), one book, the reader ----------
// The address says which screen is showing, so the phone's back button works.
const BACK_ICON = $("readerBack").innerHTML;
let library = [], shownText = null;
const pct = (x) => (x > 0 && x < 0.01 ? "<1%" : `${Math.round(x * 100)}%`);
const hue = (id) => 205 + ([...id].reduce((a, c) => a + c.charCodeAt(0), 0) % 6) * 6;
const TICK = '<svg class="tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';

function coverEl(t) {
  const d = document.createElement("div");
  d.className = "cover";
  const drawn = () => {
    d.classList.add("drawn");
    d.style.setProperty("--hue", t.coverHue ?? hue(t.id));
    const ct = document.createElement("span"); ct.className = "ct"; ct.textContent = t.title;
    const ca = document.createElement("span"); ca.className = "ca"; ca.textContent = t.author || "";
    d.replaceChildren(ct, ca);
  };
  if (t.cover) {
    const img = new Image(); img.alt = ""; img.src = `api/cover?text=${encodeURIComponent(t.id)}`; img.onerror = drawn;
    d.append(img);
  } else drawn();
  return d;
}
const subtitle = (t) => [t.author || (t.books > 1 ? `${t.books} books` : ""), t.audio ? "Audiobook" : ""].filter(Boolean).join(" · ");

async function showHome() {
  let preparing;
  [library, preparing] = await Promise.all([api("library").catch(() => []), api("preparing").catch(() => [])]);
  const shelf = $("shelf");
  // Audiobooks being copied and written out come first, with how far along they are.
  const prepCards = preparing.map((j) => {
    const b = document.createElement("div");
    b.className = "book-card preparing";
    const title = document.createElement("span"); title.className = "bt"; title.textContent = j.title;
    const st = document.createElement("span"); st.className = `bg${j.stage === "failed" ? " err" : ""}`; st.textContent = prepLabel(j);
    b.append(coverEl({ id: j.folder.toLowerCase().replace(/[^a-z0-9]/g, ""), title: j.title }), title, st);
    return b;
  });
  shelf.replaceChildren(...prepCards, ...library.map((t) => {
    const b = document.createElement("button");
    b.className = "book-card";
    const title = document.createElement("span"); title.className = "bt"; title.textContent = t.title;
    const by = document.createElement("span"); by.className = "ba"; by.textContent = subtitle(t);
    const bar = document.createElement("div"); bar.className = "bar";
    bar.innerHTML = `<div class="bar-fill" style="width:${t.fraction * 100}%"></div>`;
    const meta = document.createElement("span"); meta.className = "bp";
    meta.textContent = t.progress && (t.fraction > 0 || t.progress.chapter > 1) ? `${pct(t.fraction)} · ${t.place}` : "Not started";
    b.append(coverEl(t), title, by, bar, meta);
    const g = guideLabel(t.guide);
    if (g) { const gl = document.createElement("span"); gl.className = "bg"; gl.textContent = g; b.append(gl); }
    b.onclick = () => go(`#book/${t.id}`);
    return b;
  }));
  if (!library.length) shelf.innerHTML = '<p class="hint">Could not load your books. Is the Scribe server running on your computer?</p>';
  else {
    const add = document.createElement("button");
    add.className = "book-card add";
    add.innerHTML = '<div class="cover"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z"/></svg></div><span class="bt">Add a book</span>';
    add.onclick = openAddBook;
    shelf.append(add);
  }
  // While a study guide is being written, check again now and then.
  clearTimeout(homeTimer);
  const busy = preparing.some((j) => j.stage !== "failed");
  if (busy || library.some((t) => t.guide?.state)) homeTimer = setTimeout(() => { if (document.body.dataset.view === "home") showHome(); }, busy ? 15000 : 60000);
}
let homeTimer = null;
const prepLabel = (j) => ({
  waiting: "Audiobook waiting its turn",
  copying: `Copying the audiobook: ${Math.round(j.progress * 100)}%`,
  transcribing: `Writing out the words: ${Math.round(j.progress * 100)}%`,
  finishing: "Almost ready",
  failed: `Could not add it: ${j.error || "unknown error"}`,
}[j.stage] || j.stage);

// Your own audiobooks, in the Add a book sheet.
async function loadAudiobooks() {
  const list = $("abList");
  let data;
  try { data = await api("audiobooks"); } catch (e) { $("abSection").hidden = false; list.innerHTML = ""; return addMessage(`Could not list your audiobooks: ${e.message}`, true); }
  $("abSection").hidden = !data.enabled;
  list.replaceChildren(...data.books.map((b) => {
    const row = document.createElement("div"); row.className = "gut-row";
    const text = document.createElement("div"); text.className = "gt";
    const t = document.createElement("b"); t.textContent = b.title;
    const s = document.createElement("small"); s.textContent = `${(b.size / 1e6).toFixed(0)} MB`;
    text.append(t, s);
    row.append(text);
    if (b.added) {
      const open = document.createElement("button"); open.textContent = "Open";
      open.onclick = () => { addSheet.close(); go(`#book/${b.added}`); };
      row.append(open);
    } else if (b.job && b.job.stage !== "failed") {
      const st = document.createElement("span"); st.className = "ab-state"; st.textContent = prepLabel(b.job);
      row.append(st);
    } else {
      const add = document.createElement("button"); add.textContent = b.job ? "Try again" : "Add";
      add.onclick = async () => {
        add.disabled = true;
        try { await api("audiobooks", { folder: b.folder }); addSheet.close(); go("#"); showHome(); }
        catch (e) { add.disabled = false; addMessage(`Could not add it: ${e.message}`, true); }
      };
      row.append(add);
    }
    return row;
  }));
}
const guideLabel = (g) => (!g?.state ? "" : g.state === "writing" ? `Writing study guide: ${g.done} of ${g.total}` : g.state === "paused" ? "Study guide paused while you listen" : "Study guide waiting its turn");

// ---------- removing a book (asks first; notes are kept) ----------
function confirmRemove(id, title) {
  const dlg = $("removeBook");
  $("removeText").textContent = `"${title}" comes off your shelf. Your notes and study guide stay in your library folder on the computer.`;
  $("removeYes").disabled = false;
  $("removeYes").onclick = async () => {
    $("removeYes").disabled = true;
    try {
      if (state.textId === id) { if (state.session) endSession(); stopSpeaking(); state.index = null; state.textId = null; localStorage.removeItem("scribe.text"); }
      await api("remove", { textId: id });
      dlg.close();
      library = library.filter((t) => t.id !== id);
      history.replaceState(null, "", "#");
      route();
    } catch (e) {
      $("removeText").textContent = `Could not remove it: ${e.message}`;
    }
  };
  dlg.showModal();
}

// ---------- adding a book: a file, or a free one from Project Gutenberg ----------
const addSheet = $("addBook"), addStatus = $("addStatus");
function openAddBook() {
  addStatus.textContent = ""; addStatus.className = "add-status";
  if (!addSheet.open) { addSheet.showModal(); loadAudiobooks(); }
}
function addMessage(text, error = false) { addStatus.textContent = text; addStatus.className = `add-status${error ? " error" : ""}`; }
async function added(res) {
  const data = await res.json().catch(() => ({ error: `Server error ${res.status}` }));
  if (!res.ok || data.error) throw new Error(data.error || res.status);
  $("addTitle").value = ""; $("addAuthor").value = ""; $("bookFile").value = "";
  addSheet.close();
  library = await api("library").catch(() => library);
  go(`#book/${data.id}`);
}
async function uploadBook(file) {
  if (!file) return;
  if (!/\.(epub|txt|pdf)$/i.test(file.name)) return addMessage("Scribe can add EPUB, PDF and .txt files.", true);
  openAddBook();
  addMessage(`Adding ${file.name}...`);
  const q = new URLSearchParams({ name: file.name, title: $("addTitle").value.trim(), author: $("addAuthor").value.trim() });
  try { await added(await fetch(`api/import?${q}`, { method: "POST", body: file })); }
  catch (e) { addMessage(`Could not add it: ${e.message}`, true); }
}
$("bookFile").onchange = (e) => uploadBook(e.target.files[0]);
const drop = $("drop");
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove("over"); uploadBook(e.dataTransfer.files[0]); };
// On the computer, a book file can be dropped anywhere on the home page.
const hasFile = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
document.addEventListener("dragover", (e) => { if (hasFile(e) && document.body.dataset.view === "home") { e.preventDefault(); document.body.classList.add("dragging"); } });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
document.addEventListener("drop", (e) => {
  document.body.classList.remove("dragging");
  if (!hasFile(e) || document.body.dataset.view !== "home") return;
  e.preventDefault();
  uploadBook(e.dataTransfer.files[0]);
});

$("gutForm").onsubmit = async (e) => {
  e.preventDefault();
  const q = $("gutQuery").value.trim();
  if (!q) return;
  $("gutQuery").blur();
  const list = $("gutResults");
  list.replaceChildren();
  addMessage("Searching Project Gutenberg...");
  let results;
  try { results = await api(`gutenberg?q=${encodeURIComponent(q)}`); }
  catch (err) { return addMessage(`Search failed: ${err.message}`, true); }
  addMessage(results.length ? "" : "Nothing found. Try fewer words, or the author's surname.");
  list.replaceChildren(...results.map((r) => {
    const row = document.createElement("div"); row.className = "gut-row";
    const pic = r.cover ? Object.assign(new Image(), { src: r.cover, alt: "", loading: "lazy" }) : Object.assign(document.createElement("div"), { className: "noimg" });
    const text = document.createElement("div"); text.className = "gt";
    const b = document.createElement("b"); b.textContent = r.title;
    const s = document.createElement("small"); s.textContent = r.author;
    text.append(b, s);
    const btn = document.createElement("button"); btn.textContent = "Add";
    btn.onclick = async () => {
      list.querySelectorAll("button").forEach((x) => (x.disabled = true));
      addMessage(`Downloading "${r.title}"...`);
      try {
        await added(await fetch("api/gutenberg", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ gid: r.gid, title: $("addTitle").value.trim(), author: $("addAuthor").value.trim() || r.author }) }));
      } catch (err) {
        addMessage(`Could not add it: ${err.message}`, true);
        list.querySelectorAll("button").forEach((x) => (x.disabled = false));
      }
    };
    row.append(pic, text, btn);
    return row;
  }));
};

// Share of the text before a place, from the verse or paragraph counts of every chapter.
function fractionAt(sizes, p) {
  let before = 0;
  for (const b of sizes.books) {
    if (b.id === p.bookId) return Math.min(1, (before + b.chapters.slice(0, p.chapter - 1).reduce((a, c) => a + c, 0) + p.verse) / sizes.total);
    before += b.chapters.reduce((a, c) => a + c, 0);
  }
  return 0;
}

async function showBook(id) {
  shownText = id;
  const [index, sizes, progress] = await Promise.all([api(`index?text=${id}`), api(`sizes?text=${id}`), api("progress")]);
  if (shownText !== id) return;
  // Opened straight from an address (or just added): the shelf list may not have it yet.
  if (!library.some((x) => x.id === id)) library = await api("library").catch(() => library);
  const t = library.find((x) => x.id === id) || { id, title: index.title, author: index.author, books: index.books.length };
  const p = progress[id] || null;
  const isProse = index.unit && index.unit !== "verse";
  const order = index.books.map((b) => b.id);
  const at = p ? { book: order.indexOf(p.bookId), chapter: p.chapter } : { book: -1, chapter: 0 };
  const readBook = (bi) => bi < at.book;
  const readChapter = (bi, c) => bi < at.book || (bi === at.book && c < at.chapter);
  const curBook = p && index.books.find((b) => b.id === p.bookId);

  $("bookView").querySelector(".top-title").textContent = "";
  $("bvCover").replaceChildren(coverEl(t));
  $("bvTitle").textContent = index.title;
  $("bvAuthor").textContent = subtitle(t);
  const f = p ? fractionAt(sizes, p) : 0;
  $("bvBar").style.width = `${f * 100}%`;
  // A book just added has a place saved (so it shows first) but has not been listened to yet.
  const started = p && (f > 0 || p.chapter > 1);
  $("bvPlace").textContent = !started ? "Not started" : isProse ? `Chapter ${p.chapter}${curBook?.chapters ? ` of ${curBook.chapters}` : ""}` : `${curBook?.name} ${p.chapter}`;
  $("bvPct").textContent = started ? `${pct(f)} through` : "";
  $("bvPlayLabel").textContent = started ? "Continue" : "Start listening";
  $("bvGuide").textContent = guideLabel(t.guide);
  $("bvGuide").hidden = !t.guide?.state;
  $("bvRemove").hidden = id === "bible";
  $("bvRemove").onclick = () => confirmRemove(id, index.title);
  $("bvPlay").onclick = () => play(id, null);

  const list = $("bvList");
  const body = [];
  if (isProse) {
    const book = await getBookOf(id, index.books[0].id);
    const head = document.createElement("div"); head.className = "group-title"; head.textContent = "Chapters";
    const rows = document.createElement("div"); rows.className = "list ch-list";
    book.chapters.forEach((_, i) => {
      const c = i + 1, btn = document.createElement("button");
      const title = book.chapterTitles?.[i] || `Chapter ${c}`;
      btn.innerHTML = `<span class="num">${c}</span><span class="name"></span>`;
      btn.querySelector(".name").textContent = title;
      if (p && c === p.chapter) { btn.classList.add("cur"); btn.insertAdjacentHTML("beforeend", '<span class="tag">Now</span>'); }
      else if (readChapter(0, c)) { btn.classList.add("read"); btn.insertAdjacentHTML("beforeend", TICK); }
      btn.onclick = () => play(id, { bookId: "book", chapter: c, verse: 0 });
      rows.append(btn);
    });
    body.push(head, rows);
  } else {
    // A text of many books (the Bible): books by section; tap one to pick a chapter.
    let section = null, rows = null;
    index.books.forEach((b, bi) => {
      if (b.section !== section || !rows) {
        section = b.section;
        const head = document.createElement("div"); head.className = "group-title"; head.textContent = section || "Books";
        rows = document.createElement("div"); rows.className = "list ch-list";
        body.push(head, rows);
      }
      const btn = document.createElement("button");
      btn.innerHTML = '<span class="name"></span><small></small>';
      btn.querySelector(".name").textContent = b.name;
      btn.querySelector("small").textContent = b.chapters > 1 ? `${b.chapters} chapters` : "1 chapter";
      if (bi === at.book) { btn.classList.add("cur"); btn.querySelector("small").textContent = `Chapter ${p.chapter} of ${b.chapters}`; }
      else if (readBook(bi)) { btn.classList.add("read"); btn.insertAdjacentHTML("beforeend", TICK); }
      const holder = rows;
      btn.onclick = () => {
        const open = holder.querySelector(".open-grid");
        const mine = open?.previousElementSibling === btn;
        open?.remove();
        if (mine) return;
        const wrap = document.createElement("div"); wrap.className = "open-grid";
        const grid = document.createElement("div"); grid.className = "grid";
        for (let c = 1; c <= b.chapters; c++) {
          const cb = document.createElement("button");
          cb.textContent = c;
          if (bi === at.book && c === at.chapter) cb.className = "cur";
          else if (readChapter(bi, c)) cb.className = "read";
          cb.onclick = () => play(id, { bookId: b.id, chapter: c, verse: 0 });
          grid.append(cb);
        }
        wrap.append(grid);
        btn.after(wrap);
      };
      rows.append(btn);
    });
  }
  list.replaceChildren(...body);
  $("bookView").querySelector(".screen-body").scrollTop = 0;
}
// A book of a text that may not be the one open in the reader.
async function getBookOf(textId, bookId) {
  return textId === state.textId ? getBook(bookId) : api(`book?text=${textId}&book=${bookId}`);
}

// Open the reader and start reading: where it was left (place null), or at a chapter.
async function play(id, place) {
  await openText(id, place);
  go("#read");
  if (state.mode !== "reading") handle("continue", { said: false });
}

function setView(view) {
  // Leaving the reader stops the reading and ends the session (notes are saved).
  if (document.body.dataset.view === "read" && view !== "read") { if (state.session) endSession(); else stopSpeaking(); setMode("idle"); }
  document.body.dataset.view = view;
}
async function route() {
  const h = location.hash;
  if (h === "#read" && state.index) { setView("read"); renderChapter(); return; }
  if (h.startsWith("#book/")) { setView("book"); return showBook(decodeURIComponent(h.slice(6))); }
  setView("home");
  return showHome();
}
let prevHash = "";
function go(hash) {
  if (location.hash === hash) return;
  prevHash = location.hash;
  history.pushState(null, "", hash);
  route();
}
window.addEventListener("popstate", route);

async function jump(bookId, chapter, vi) {
  const wasReading = state.mode === "reading";
  closeConversation();
  stopSpeaking();
  await loadBook(bookId, chapter, vi);
  if (wasReading) read(); else setMode(state.session ? "listening" : "idle");
}

async function openNotes() {
  ui.notesTitle.textContent = `Notes: ${state.book.name} ${state.chapter}`;
  ui.notesBody.innerHTML = '<p class="hint">Loading...</p>';
  ui.notes.showModal();
  try {
    const { markdown } = await api(`notes?text=${state.textId}&book=${state.book.id}&chapter=${state.chapter}`);
    ui.notesBody.innerHTML = markdown ? renderNotes(markdown) : '<p class="hint">No notes on this chapter yet. Stop the reading and ask a question; when you say continue, it is saved here.</p>';
  } catch (e) {
    ui.notesBody.innerHTML = `<p class="hint">Could not load notes: ${e.message}</p>`;
  }
}

function openSettings() {
  const sync = () => {
    ui.rateOut.textContent = `${prefs.rate.toFixed(2)}x`;
    ui.pitchOut.textContent = prefs.pitch.toFixed(2);
    ui.pauseOut.textContent = prefs.pauseScale === 1 ? "natural" : prefs.pauseScale < 1 ? `shorter (${prefs.pauseScale.toFixed(1)}x)` : `longer (${prefs.pauseScale.toFixed(1)}x)`;
  };
  ui.rate.value = prefs.rate; ui.pitch.value = prefs.pitch; ui.pause.value = prefs.pauseScale;
  ui.rate.oninput = () => { prefs.rate = ui.rate.value; sync(); };
  ui.pitch.oninput = () => { prefs.pitch = ui.pitch.value; sync(); };
  ui.pause.oninput = () => { prefs.pauseScale = ui.pause.value; sync(); };
  ui.rate.onchange = ui.pitch.onchange = ui.pause.onchange = preview;
  sync();
  renderVoices();
  if (!SR && !ui.micInfo.textContent) ui.micInfo.textContent = "This browser cannot listen. Use the Ask button to type a question.";
  ui.settings.showModal();
}

// ---------- buttons ----------
ui.play.onclick = () => (state.mode === "reading" ? interrupt() : handle("continue", { said: false }));
ui.prev.onclick = () => { const r = state.mode === "reading"; stopSpeaking(); if (state.vi > 0) markVerse(state.vi - 1); if (r) read(); };
ui.next.onclick = () => { const r = state.mode === "reading"; stopSpeaking(); if (state.vi + 1 < verses().length) markVerse(state.vi + 1); if (r) read(); };
ui.ask.onclick = async () => {
  if (!state.session) await startSession();
  interrupt();
  if ((!SR && !pc.ok) || micBlocked) { const q = prompt("Your question or note"); if (q) handle(q); }
};
ui.endSession.onclick = endSession;
ui.where.onclick = openBooks;
// Back from the reader: to the book page (back in history if that is where we came from).
$("readerBack").onclick = () => (prevHash === `#book/${state.textId}` ? history.back() : go(`#book/${state.textId}`));
$("bookBack").onclick = () => (prevHash === "" || prevHash === "#" ? history.back() : go("#"));
document.querySelectorAll(".gear").forEach((b) => { b.innerHTML = $("openSettings").innerHTML; b.onclick = openSettings; });
ui.gotoBack.onclick = openBooks;
$("openNotes").onclick = openNotes;
$("openSettings").onclick = openSettings;
ui.page.addEventListener("click", (e) => {
  const v = e.target.closest(".v");
  if (!v) return;
  const r = state.mode === "reading";
  stopSpeaking();
  markVerse(Number(v.dataset.i));
  if (r) read();
});

// ---------- start ----------
(async function init() {
  try { pc.voices = await pcVoices(); pc.ok = pc.voices.length > 0; } catch { pc.ok = false; }
  try {
    // The reader holds the last text read (or the Bible if that text is gone); the app opens on the home page.
    await openText(state.textId).catch(() => openText("bible"));
  } catch (e) {
    ui.page.innerHTML = '<p class="empty">Could not load the text. Is the Scribe server running on your computer?</p>';
  }
  route();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();

// For testing without a microphone.
window.scribe = { handle, heard: onHeard, state, read, interrupt, pc, prefs };
