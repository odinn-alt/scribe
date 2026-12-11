// The review page: every session, question and note, per book, for reading back at a desk.
import { renderNotes } from "./notes.js";

const $ = (id) => document.getElementById(id);
const textId = new URLSearchParams(location.search).get("text") || localStorage.getItem("scribe.text") || "bible";
let prose = false;
const get = (p) => fetch(`api/${p}`).then((r) => r.json());
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

const time = (sec) => {
  if (!sec) return "0 min";
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const day = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

let data, current = null;
const names = {};

function renderTotals() {
  const s = data.sessions;
  const all = data.books;
  const stat = (v, l) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`;
  $("totals").innerHTML = stat(s.length, "sessions") + stat(time(all.reduce((a, b) => a + b.readingSec, 0)), "listened")
    + stat(all.reduce((a, b) => a + b.questions, 0), "questions") + stat(all.reduce((a, b) => a + b.entries, 0), "notes")
    + stat(all.filter((b) => b.sessions).length, "books opened");
}

function renderBooks() {
  const showAll = $("showAll").checked;
  let section = null, html = "";
  for (const b of data.books) {
    if (!showAll && !b.sessions && !b.entries) continue;
    if (b.section !== section) { section = b.section; html += `<div class="group-title">${esc(section || data.title)}</div>`; }
    const meta = b.sessions ? `${b.sessions} session${b.sessions > 1 ? "s" : ""} · ${b.entries} note${b.entries === 1 ? "" : "s"}` : "";
    html += `<button class="book-row${b.id === current ? " cur" : ""}" data-id="${b.id}"><span>${esc(b.name)}</span><small>${meta}</small></button>`;
  }
  $("books").innerHTML = html || '<p class="hint">Nothing read yet. Start a session on the phone; it shows up here.</p>';
  $("books").querySelectorAll(".book-row").forEach((el) => (el.onclick = () => showBook(el.dataset.id)));
}

function sessionRows(list) {
  if (!list.length) return '<p class="hint">No sessions yet.</p>';
  const place = (p) => (prose ? `Chapter ${p.chapter}` : `${esc(names[p.bookId] || p.bookId)} ${p.chapter}:${p.verse}`);
  return `<table class="sessions"><tr><th>When</th><th>Listened</th><th>From</th><th>To</th><th>Questions</th><th>Notes</th></tr>${list.map((s) =>
    `<tr><td>${day(s.startedAt)}, ${clock(s.startedAt)}</td><td>${time(s.readingSec)}</td><td>${place(s.from)}</td><td>${place(s.to)}</td>`
    + `<td>${s.questions}</td><td>${s.notes.map((n) => esc(n.ref)).join(", ")}</td></tr>`).join("")}</table>`;
}

function showRecent() {
  current = null;
  renderBooks();
  $("detail").innerHTML = `<h2>Recent sessions</h2>${sessionRows(data.sessions)}`;
}

async function showBook(id) {
  current = id;
  renderBooks();
  const b = data.books.find((x) => x.id === id);
  const sessions = data.sessions.filter((s) => s.from.bookId === id || s.to.bookId === id || (s.books || []).includes(id));
  $("detail").innerHTML = `<h2>${esc(b.name)}</h2>
    <p class="hint">${b.sessions} session${b.sessions === 1 ? "" : "s"} · ${time(b.readingSec)} listened · ${b.questions} questions · ${b.entries} notes${b.lastRead ? ` · last read ${day(b.lastRead)}` : ""}</p>
    <h3 class="section">Sessions</h3>${sessionRows(sessions)}
    <h3 class="section">Notes by chapter</h3><div id="bookNotes"><p class="hint">Loading...</p></div>
    <div id="guide"></div>`;
  get(`guide?text=${textId}&book=${id}`).then(({ markdown }) => {
    if (current === id && markdown) $("guide").innerHTML = `<h3 class="section">Study guide</h3><details class="chap-notes notes"><summary>Chapter summaries, people, places, themes and questions (written when the book was added)</summary>${renderNotes(markdown)}</details>`;
  }).catch(() => {});
  const { chapters } = await get(`booknotes?text=${textId}&book=${id}`);
  if (current !== id) return;
  $("bookNotes").innerHTML = chapters.length
    ? chapters.map((c) => `<article class="chap-notes notes">${renderNotes(c.markdown)}</article>`).join("")
    : '<p class="hint">No notes in this book yet.</p>';
}

(async function init() {
  const [texts, index] = await Promise.all([get("texts"), get(`index?text=${textId}`)]);
  prose = index.unit && index.unit !== "verse";
  if (texts.length > 1) {
    $("textPick").innerHTML = texts.map((t) => `<option value="${esc(t.id)}"${t.id === textId ? " selected" : ""}>${esc(t.title)}</option>`).join("");
    $("textPick").hidden = false;
    $("textPick").onchange = () => { location.href = `?text=${encodeURIComponent($("textPick").value)}`; };
  }
  data = await get(`review?text=${textId}`);
  for (const b of data.books) names[b.id] = b.name;
  $("title").textContent = `Your reading: ${data.title}`;
  $("edition").textContent = data.edition || "";
  renderTotals();
  $("showAll").onchange = renderBooks;
  $("recent").onclick = showRecent;
  const first = data.books.find((b) => b.entries) || data.books.find((b) => b.sessions);
  if (location.hash.slice(1) && names[location.hash.slice(1)]) showBook(location.hash.slice(1));
  else if (prose && data.books.length === 1) showBook(data.books[0].id);
  else showRecent();
  if (!first) $("detail").innerHTML += '<p class="empty-state">When you read with Scribe and ask questions, your sessions and notes collect here, book by book.</p>';
})();
