// The narrator's script: what to announce, how verses group into sentences, and how long to
// pause after each piece. It aims to sound like a produced audiobook: the book's title, then
// "Chapter One", a breath between sentences, a longer rest between chapters, and "Here ends ..."
// at the end of a book. Pure functions, also loaded by the tests in Node.

// Base pauses in milliseconds; the listener's "Pauses" setting scales them all.
export const PAUSE = {
  opening: 1800, section: 1500, title: 1400, heading: 1100, lead: 650,
  sentence: 420, question: 480, clause: 260, paragraph: 750,
  chapterEnd: 1900, beforeBookEnd: 1500, afterBookEnd: 2600,
};

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
export function numberWords(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  const rest = n % 100;
  return `${ONES[Math.floor(n / 100)]} hundred${rest ? ` and ${numberWords(rest)}` : ""}`;
}
const cap = (s) => s.replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

// Read "LORD" and "GOD" (small capitals in print) as words, not letters.
export function forSpeech(t) {
  return String(t).replace(/\bLORD\b/g, "Lord").replace(/\bGOD\b/g, "God").replace(/[[\]]/g, "").replace(/\s+/g, " ").trim();
}

export const endsSentence = (t) => /[.!?]["'”’)\]]*\s*$/.test(t);
const endsClause = (t) => /[;:,]["'”’)\]]*\s*$/.test(t);

function chapterWord(index, book) {
  const w = index.narration?.chapterWord;
  if (typeof w === "string") return w;
  return (w && (w[book.id] || w["*"])) || "Chapter";
}
const singleChapter = (book) => (book.chapters.length ?? book.chapters) === 1;
const title = (book) => book.title || book.name;
const lowerThe = (s) => s.replace(/^The /, "the ");

// "Chapter Three." / "Psalm Twenty-Three."
export function chapterHeading(index, book, chapter) {
  const name = book.chapterTitles?.[chapter - 1];
  return `${chapterWord(index, book)} ${cap(numberWords(chapter))}.${name ? ` ${name.replace(/[.s]*$/, "")}.` : ""}`;
}
// Bibles count verses; novels and other prose count paragraphs and never say their numbers.
const prose = (index) => index.unit && index.unit !== "verse";

// Where to begin reading so we never start mid-sentence: back up to the verse that opens it.
export function sentenceStart(verses, vi) {
  let i = vi;
  while (i > 0 && !endsSentence(verses[i - 1].t)) i--;
  return i;
}

// Spoken when reading begins somewhere: the right amount of "where we are" for the moment.
// reason: "auto" (the reading flowed here), "start" (a new session or a jump), "resume"
// (back from a pause or a talk: nothing here, the resume line does the job).
export function headingFor({ index, book, chapter, start, reason }) {
  const out = [];
  const verses = book.chapters[chapter - 1];
  if (reason === "resume") return out; // the resume line says where; never re-announce titles
  if (start === 0 && chapter === 1) {
    const books = index.books || [];
    const pos = books.findIndex((b) => b.id === book.id);
    if (pos === 0 && index.narration?.opening) out.push({ text: index.narration.opening, pause: PAUSE.opening });
    if (index.narration?.sections && book.section && (pos <= 0 || books[pos - 1]?.section !== book.section)) {
      out.push({ text: `The ${book.section}.`, pause: PAUSE.section });
    }
    // A single-book text whose opening already gives the title does not repeat it.
    if (!(books.length === 1 && index.narration?.opening)) {
      out.push({ text: `${title(book)}.`, pause: singleChapter(book) ? PAUSE.heading : PAUSE.title });
    }
    if (!singleChapter(book)) out.push({ text: chapterHeading(index, book, 1), pause: PAUSE.heading });
  } else if (start === 0) {
    const word = chapterWord(index, book);
    const lead = reason === "auto" || word !== "Chapter" || (index.books || []).length === 1 ? "" : `${book.name}. `;
    out.push({ text: `${lead}${chapterHeading(index, book, chapter)}`, pause: PAUSE.heading });
  } else if (reason === "start" && prose(index)) {
    out.push({ text: `${chapterWord(index, book)} ${numberWords(chapter)}, continued.`, pause: PAUSE.heading });
  } else if (reason === "start") {
    const where = chapterWord(index, book) === "Chapter"
      ? `${book.name}, chapter ${numberWords(chapter)}` : `${chapterWord(index, book)} ${numberWords(chapter)}`;
    out.push({ text: `${where}, from verse ${numberWords(verses[start].n)}.`, pause: PAUSE.heading });
  }
  return out;
}

// What the narrator says when picking the reading back up after a pause or a conversation.
// long: the break was long enough that the listener needs the full reference.
export function resumeLine({ book, chapter, verse, long, pick = 0, unit = "verse" }) {
  const v = numberWords(verse);
  const lines = unit !== "verse"
    ? (long ? [`Okay. Back to chapter ${numberWords(chapter)}.`, `Alright, picking it back up in chapter ${numberWords(chapter)}.`]
      : ["Okay, picking it back up.", "Alright, back to the reading.", "Picking it back up.", "Okay, where were we."])
    : long
    ? [`Okay. Back to ${book.name}, chapter ${numberWords(chapter)}, verse ${v}.`,
       `Alright, picking it back up in ${book.name} ${numberWords(chapter)}, at verse ${v}.`]
    : [`Okay, picking it back up at verse ${v}.`, "Alright, back to the reading.", `Okay. From verse ${v}.`, "Picking it back up."];
  return { text: lines[pick % lines.length], pause: PAUSE.lead };
}

// Groups verses into sentence-sized segments, each with the pause that follows it.
// Each segment lists where its verses start, so the page can follow along.
const FLOW_CHARS = 300;

function segmentVerses(verses, start, end, paragraphs = false) {
  const segs = [];
  let cur = null;
  for (let i = start; i <= end; i++) {
    const t = forSpeech(verses[i].t);
    if (!cur) cur = { text: "", verses: [] };
    cur.verses.push({ vi: i, at: cur.text.length ? cur.text.length + 1 : 0 });
    cur.text += (cur.text ? " " : "") + t;
    const last = i === end;
    if (paragraphs) {
      cur.pause = /[?!]["'”’)]]*s*$/.test(t) ? Math.max(PAUSE.question, PAUSE.paragraph) : PAUSE.paragraph;
    } else if (endsSentence(t)) {
      // Several sentences go to the voice together, so its rhythm carries across them
      // instead of starting fresh at every verse.
      if (!last && cur.text.length < FLOW_CHARS) continue;
      cur.pause = /[?!]["'”’)\]]*\s*$/.test(t) ? PAUSE.question : PAUSE.sentence;
    } else if ((cur.text.length > 380 && endsClause(t)) || cur.text.length > 600 || last) {
      cur.pause = PAUSE.clause;
    } else continue;
    segs.push(cur);
    cur = null;
  }
  return segs;
}

// One passage: the next stretch of reading, sized to start quickly and play without gaps.
// Returns the segments to speak, the verse range, and where the following passage starts
// ({ chapter, start }, { nextBook: true }, or null at the very end).
export function planPassage({ index, book, chapter, start, reason = "auto", lead = [], maxChars = 700, pauseScale = 1 }) {
  const verses = book.chapters[chapter - 1];
  const segments = [...lead, ...headingFor({ index, book, chapter, start, reason })];
  // Grow the passage a sentence at a time until it is long enough.
  let end = start, chars = 0;
  for (let i = start; i < verses.length; i++) {
    end = i;
    chars += verses[i].t.length + 1;
    if (chars >= maxChars && endsSentence(verses[i].t)) break;
    if (chars >= maxChars * 1.6) break;
  }
  const body = segmentVerses(verses, start, end, prose(index));
  segments.push(...body);
  let next;
  if (end + 1 < verses.length) next = { chapter, start: end + 1 };
  else if (chapter < book.chapters.length) {
    next = { chapter: chapter + 1, start: 0 };
    segments[segments.length - 1].pause = PAUSE.chapterEnd;
  } else {
    // End of the book.
    const books = index.books || [];
    const last = books.findIndex((b) => b.id === book.id) === books.length - 1;
    segments[segments.length - 1].pause = PAUSE.beforeBookEnd;
    const bookEnd = index.narration?.bookEnd ?? (books.length > 1 ? "Here ends {title}." : "");
    if (bookEnd) segments.push({ text: bookEnd.replace("{title}", lowerThe(title(book))), pause: PAUSE.afterBookEnd });
    if (last) segments.push({ text: index.narration?.closing ?? "The end.", pause: 0 });
    next = last ? null : { nextBook: true };
  }
  for (const s of segments) s.pause = Math.round((s.pause ?? PAUSE.sentence) * pauseScale);
  return { chapter, start, end, segments, next };
}

// The same passage as one plain string with verse offsets, for the phone's own voice.
export function asText(passage) {
  let text = "";
  const marks = [];
  for (const s of passage.segments) {
    const base = text.length ? text.length + 1 : 0;
    for (const v of s.verses || []) marks.push({ vi: v.vi, at: base + v.at });
    text += (text ? " " : "") + s.text;
  }
  return { text, marks };
}
