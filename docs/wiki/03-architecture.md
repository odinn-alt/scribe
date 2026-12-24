# Architecture

Built 2026-12-09 (first version). Phone behaviour is not tested yet.

## Components

| Part | Runs on | Does |
|---|---|---|
| Reader | Phone (installable web app) | Speaks the text with the phone's built-in voice, one verse or paragraph at a time; keeps the place |
| Listener | Phone | Speech recognition while reading. Any speech stops reading at once. AirPods play/pause (squeeze) is the backup control |
| Screen lock | Phone | Keeps the screen awake while a session runs (iPhone web apps stop listening when locked) |
| Conversation | Backend + AI model | Sorts what you said (question, note, command), answers with the current passage and past notes as context |
| Scribe | Backend | Writes each exchange to the chapter ledger and updates the book and library summaries |
| Texts | Backend | Book / chapter / verse JSON built from public-domain sources by scripts in `texts/` |

The AI model is a setting: a model on your own computer or a free online tier. Nothing paid by default.

## API (server/server.mjs)

| Call | Does |
|---|---|
| `GET /api/texts`, `/api/index?text=`, `/api/book?text=&book=` | The texts and their books |
| `GET /api/progress`, `POST /api/progress` | Where you are in each text, kept in `_progress.json` in the library |
| `GET /api/library` | The home page: every text, most recently read first, with place, share read, whether it has a cover, and study guide progress |
| `GET /api/sizes?text=` | Verses or paragraphs per chapter, for the progress bars |
| `POST /api/import?name=&title=&author=` | Adds a book from the uploaded file (raw body: .epub, .pdf or .txt), queues its study guide |
| `GET /api/gutenberg?q=` / `POST /api/gutenberg` | Searches Project Gutenberg; adds a book by its number (`{gid}`) |
| `POST /api/remove` | `{textId}`: takes a book off the shelf (text to `texts/build/_removed/`, notes kept, guide stopped); not the Bible |
| `GET /api/audiobooks` / `POST /api/audiobooks` | Your audiobooks (which are on the shelf, which are being prepared); `{folder}` adds one |
| `GET /api/preparing` | Audiobooks being copied or written out, with stage and share done |
| `GET /api/audio?text=` | An audiobook's audio, with byte ranges |
| `GET /api/cover?text=` | The book's cover picture (`texts/build/<id>/cover.jpg` or `.png`); 404 means the app draws one |
| `POST /api/ask` | One conversation turn, streamed as lines of JSON (`{say}` per sentence, `{status}` during a lookup, then `{done, reply, sources}`). Context: the chapter up to two verses past the stop, Haydock notes near the verse, earlier notes on the chapter |
| `POST /api/close` | Summarizes the conversation (question, answer, understanding, open) and appends it; skips it if nothing was asked |

## Sources and accuracy

| Source | How it is used |
|---|---|
| Haydock Catholic Bible Commentary (1859) | Always: the notes within two verses of where you stopped go into the prompt (about 2,500 characters). Built by `texts/build_haydock.py`; Douay book names and Vulgate psalm numbers are mapped to modern ones |
| Catholic Encyclopedia (1913), Wikisource | On demand: the model calls the `lookup` tool for doctrine, saints, councils, the Fathers |
| Wikipedia | On demand: history, archaeology, modern scholarship |
| Google Search | Only with the Gemini provider |

Lookups first try an article titled exactly as the query (following redirects), then keep the best of the top five search hits by word overlap with the question, return "nothing
relevant" rather than an unrelated article, and are cached. The prompt forbids naming a source the
model was not shown, and forbids Catechism paragraph numbers, councils, dates and quotations unless a
source contains them. If the model announces a lookup out loud before calling it, that sentence is
dropped (`ANNOUNCES_LOOKUP` in `server/lib/ai.mjs`).

### Cross-references and session memory

- **Cross-references** (`server/lib/scripture.mjs`, verse texts only): the question's names
  ("Nephilim", "Cain"), words of the current chapter that are rare in the whole text ("expanse"),
  and three- or four-word phrases the text uses only a few times ("sons of God") are looked up in a
  word index of the whole text, built once per server run (about 0.2 s for the Bible). Up to six
  verses from outside the current chapter go into the prompt, and the model is told to lead with
  one that settles the question. Everyday words ("later", "explain") are not used: they only find
  unrelated verses. Cited verses are listed in the sources.
- **Session memory**: each conversation is filed to its chapter when the reading resumes, but the
  app keeps it for the rest of the listening session (`state.earlier`) and sends the last 24 turns
  with every question; the server keeps the newest 3,500 characters with where each was said
  (`earlierTalk` in `server/lib/ai.mjs`). The prompt tells the model to stand by what it said
  there or correct it, never to deny it. Before this, a follow-up two chapters later got "I
  haven't mentioned the book of Numbers".
- **Answers, not hedges**: when the sources do not settle a question, the model answers from what
  is generally known and says so in a few words, instead of only "my sources don't cover that".
  An opening sentence that only praises the question is not spoken (`isPraise`).

## Providers

| `SCRIBE_AI_PROVIDER` | Model default | Lookups | Leaves the computer |
|---|---|---|---|
| `ollama` (default) | `gemma4:12b` | Wikipedia, Catholic Encyclopedia | Only the lookups |
| `anthropic` | `claude-opus-5-5`, or `SCRIBE_AI_MODEL` (effort low; "go deeper" uses `SCRIBE_DEEP_MODEL` at effort high) | Web search, two at most | Yes: questions, passage and conversation go to Anthropic; paid per use. Falls back to the local model if unreachable. Also writes the chapter notes, held to a JSON schema (`SUMMARY_SCHEMA`) |
| `gemini` | `gemini-flash-latest` | Google Search | Yes: questions and passage go to Google |
| `openai` | (set it) | None | Depends on the endpoint |

## Taking turns

- The listener (`app/voice.js`) counts you as finished after 1.3 s of quiet (it was 0.9 s), so a
  pause to think mid-sentence does not end the question.
- A thought that trails off ("so if they all died in the flood and", or Whisper's "...") is held for
  2.5 s in case more is coming, and the reading stops meanwhile (`unfinished` in `app/intent.js`).
- Words said while Scribe is thinking, or within 4 s of it starting to answer, are the rest of the
  same thought: that answer is dropped and the whole question is asked again. Later than that, they
  cut in: the answer stops where it was, and what was said so far stays in the conversation.
  (Before, anything said while it was thinking was thrown away.)
- One press on the earbuds while it reads stops the reading and Scribe says "Yes?"; another press
  carries on. Settings shows which microphone is listening and can switch to the earbuds' own.
- Whisper is given the names in the chapter being read, so it writes "Nephilim", not "Nephilines".

## Echo and stalls

- While the model reads the prompt (several seconds on a 16 GB card), the app says a short filler ("Let me think about that.").
- The listener ignores what it hears if three quarters of the words are in what Scribe is saying (`isEcho` in `app/intent.js`), so a speaker does not stop the reading. Earbuds avoid this anyway.
- Some browsers never report that speech finished. Each sentence has a timer (about twice its expected length plus four seconds) that moves on.

## Data flow

```mermaid
flowchart LR
  T[Text: book / chapter / verse] --> R[Reader speaks]
  R --> L{You speak?}
  L -- no --> R
  L -- yes --> S[Stop reading]
  S --> C[Conversation: sort and answer]
  C -- question or note --> W[Write ledger entry]
  W --> C
  C -- continue --> R
  C -- go back / repeat --> R
```

## What you can say

| You say (examples) | Scribe does |
|---|---|
| "Let's pause here", "hold on", "wait" | Stops, waits for you |
| "I have a question about this verse", any question | Answers using the verse, chapter and your past notes; logs it |
| "Note that ...", "I think this means ..." | Records it as your understanding, reads it back in one line |
| "Go back a verse", "repeat that" | Rereads |
| "Where are we?" | Says book, chapter, verse |
| "Continue", "keep going", "okay, read on" | Writes the entry and resumes |
| "Let's go deeper", "can we dig into that", "let's talk this through" | Deep mode for the rest of this conversation: the stronger model (Gemini by default) gives a longer, reasoned answer and ends with a question back. "Continue" ends it |
| "Interesting", "wow", "I see" | While reading: nothing, the reading carries on. After an answer: a short "Mm-hmm." with no AI call |

## Library layout

The library lives outside the repo (default `../scribe-library`, next to the repo). One folder per reading:

```
scribe-library/
  _library.md                    every reading, progress, last session
  _progress.json                 where you are in each text
  Bible/
    _overview.md                 one line per ledger entry, linked
    Old Testament/
      01 Genesis/                numbered so folders sort in canon order
        ch01.md                  ledger for chapter 1 (Psalms uses ch001)
    New Testament/
      47 Matthew/ ...
  <Any imported book>/            a one-book text: everything in one folder
    _overview.md
    _guide.md                    study guide written at import (chapter summaries, people, places, themes, questions)
    _guide.json                  the same, for Scribe
    _sessions.json
    ch01.md ...
```

The Catholic canon has 73 books: 46 in the Old Testament (including Tobit, Judith, 1 and 2
Maccabees, Wisdom, Sirach, Baruch, and the longer Esther and Daniel) and 27 in the New Testament.

## Ledger entry format

Each chapter file starts with a header (book, chapter, translation, dates read) and gets one entry
per exchange, newest last:

```
### Genesis 1:26 (2026-12-10)

**Question:** Why does God say "let us make man" in the plural?

**Answer:** (two to four sentences summarizing what was said)

**My understanding:** I think it points to the Trinity.

**Open:** (only if something was left unresolved)

**Sources:** Haydock Catholic Bible Commentary (1859) on Genesis 1; Catholic Encyclopedia (1913): ...

<details><summary>Conversation</summary> (the full exchange, word for word) </details>
```

**My understanding** is only what you said you took from it, kept in the first person. If you
did not say, the line is left out; the summary is never written about "the listener".

## Schedules

None.

## Safety design

- Notes are personal: they stay in the library folder, never in git.
- The repo holds only public-domain texts; copyrighted translations are refused by the text scripts.
- Keys for any optional online AI live in an ignored `.env`.
- The server listens on 127.0.0.1 only. A phone reaches it through an HTTPS proxy on your own private network (runbook), never by opening it to the internet. It has no login, so it must stay that way.
- Text and book ids are checked against `[a-z0-9-]` and static files must sit inside `app/`, so a request cannot read other files.
- Every ledger write is append-only, so a bad answer never overwrites earlier notes.

## Reading engine (how it stays smooth)

- Verses are grouped into passages of about 260 to 650 characters that end on a full sentence,
  and each passage is one utterance, so the voice keeps its intonation across verse breaks.
- The next passage is queued while the current one plays, so there is no gap between them
  (unless "Pause between passages" is set in Settings).
- LORD and GOD (small capitals in print) are read as words.
- The current verse is highlighted from word-boundary events, or from elapsed time when the
  voice gives none (the GrapheneOS voice gives none). Stopping resumes from that verse.
- Voice, pace, pitch and pause are saved on the device. Voices with natural, neural or enhanced
  in the name are listed first.

## Voice on the PC (Kokoro and Whisper)

`voice/service.py` runs on 127.0.0.1:8142 and the Scribe server forwards `/api/voice/*` to it
(`GET /voices`, `POST /tts` returns WAV, `POST /stt` takes 16 kHz PCM). Both models run on the CPU
so the GPU stays free for the answering model: Kokoro makes speech about 6 times faster than it
plays; Whisper `small.en` turns a 4 second phrase into text in under a second.

The service itself is on demand too, so an idle Scribe holds only the web server (about 40 MB
instead of about 0.5 GB). The Scribe server does not start it at launch (`SCRIBE_VOICE=on`): the
first `/api/voice/*` request starts it and waits for `/health` (about 2 s), and requests that arrive
meanwhile wait on the same start. The service exits by itself after
`SCRIBE_VOICE_SERVICE_IDLE_MINUTES` (default 10, `0` keeps it running) with no requests and the
natural voice off; exiting the process is what reliably returns Kokoro's and Whisper's memory. If
it exits just as a request comes in, the server starts it again and sends the request once more.
The app asks for the voice list when it opens, so opening Scribe is what loads it.
`SCRIBE_VOICE=always` starts it with the server as before.

Natural voices (optional) come from Chatterbox, which needs the graphics card: a second service,
`voice/chatterbox_service.py` on 127.0.0.1:8145, in its own environment because it needs a newer
PyTorch than anything Kokoro uses. `voice/service.py` lists its voices (ids `cb_...`)
and sends their text to it; each voice is a clip it copies (built-in ones are made once from a
Kokoro voice into `voice/clips/_<name>.wav`). On an RTX 5070 Ti it makes about 18 s of reading in
6 to 7 s with about 4 GB of graphics memory.

Its lifetime is on demand, so it holds nothing while Scribe is only open (rules in
`voice/lifecycle.py`, tested by `tests/voice_lifecycle_test.py`):

| Event | What happens |
|---|---|
| Server starts | Chatterbox is not started (`GET /natural` says `off`) |
| A natural voice must speak, or the app sends `POST /natural/warm` on play | Starts loading if the card has `SCRIBE_CHATTERBOX_MIN_FREE_MB` free (about 11 s); every request until it is `ready` is read at once by the voice's Kokoro stand-in (`STAND_IN_PACE`, `STAND_IN_GAIN`), and the next request after that by Chatterbox; one request is always one voice |
| Card too full | Not started; the passage is read by the voice's Kokoro stand-in; checked again after 30 s |
| Idle for `SCRIBE_VOICE_IDLE_MINUTES` (default 5) with nothing in flight | Stopped (`POST /quit`, then the process tree), memory returned; not restarted until the next speak |

Memory: starting CUDA normally takes about 3.9 GB of RAM before any model loads; with
`CUDA_MODULE_LOADING=LAZY` it is about 0.65 GB, and after loading and after each passage the
service empties its working set (Windows), so while loaded it holds about 0.01 GB of RAM. Its
reserved (private) memory stays high, 10 to 16 GB, but that is address space backed by the page
file, not RAM in use, and it goes when the voice unloads.

- Speaking: each passage is requested when it is queued, one passage ahead, so the next one is
  ready when the current one ends (about 8 ms apart). The highlight follows the audio's position.
- Listening: the phone keeps the mic open (with echo cancellation) and cuts it into utterances
  by loudness against an adaptive noise floor. When speech starts, reading holds in place. If
  Whisper finds no words, or only Scribe's own words, reading resumes from the same spot; else
  the words go to the usual command or question handling. Whisper is primed with the commands
  and the book name, and drops phrases it tends to invent from noise.
- Without the service, the app falls back to the phone's own voices and speech recognition.

## Narration (the audiobook flow)

`app/narration.js` writes the script; the voice service performs it. The aim is a produced
audiobook, not a machine reading lines.

- Opening at the very start: the text's `narration.opening` ("The Holy Bible. ..."), the section
  ("The Old Testament."), the book's spoken title ("The Gospel According to Matthew."), then
  "Chapter One." Psalms say "Psalm Twenty-Three."; one-chapter books have no chapter heading.
- Verses are grouped into sentences (a sentence split across verses is read as one piece).
  Pauses are set per piece and scaled by the Pauses setting: 420 ms after a sentence, 480 after
  a question, 1.1 s after a heading, 1.9 s between chapters, then "Here ends the Book of
  Genesis." with 2.6 s after it, and "The end." after the last book.
- The voice service trims each piece's own silence and inserts the exact pause, so timing is
  the script's, and returns where each piece starts (`x-scribe-marks`) for the highlight.
- The first passage is short so the voice starts in about 3 seconds; later passages are about
  750 characters, prepared while the one before plays.
- Starting a session mid-chapter: "Genesis, chapter three, from verse nine."
- Back from a conversation or a pause over 15 seconds: one short line ("Okay, picking it back up
  at verse nine."; the full reference after a long break), then the reading resumes from the
  start of the interrupted sentence. A quick pause resumes without a word.
- After an answer, if the listener says nothing for 6 seconds, Scribe asks once "Ready to keep
  going?"; "yes", "sure", "let's go" resume, "not yet" waits. The model is told not to ask this
  itself.
- Any text can set its own `narration` block and book `title`s in its index; without them the
  defaults are the book name, "Chapter N", and "The end."

## Sessions and review

`server/lib/sessions.mjs` keeps `<library>/<Text>/_sessions.json`: start, end, from and to,
listening seconds, questions, notes filed, and every book read in. The app reports every 30
seconds and when the page closes. `/review.html` shows totals, sessions per book and all notes
by chapter (`GET /api/review`, `GET /api/booknotes`).

## Deep mode ("let's go deeper")

Quick answers come from the local model (`gemma4:12b`, about 2 seconds) so they keep up with
follow-ups. Saying "let's go deeper" switches the rest of that conversation to `config.deep`
(default Gemini `gemini-flash-latest` on the free tier, with Google Search). The prompt changes too:
up to about twelve sentences, the strongest reasoning, where scholars or critics disagree, an
honest view, push-back, and one question back. "Continue" closes the conversation and ends deep
mode. Without `SCRIBE_DEEP_KEY` Scribe says once that the deeper model is not set up and answers
with the local one.

## Other scripture (Quran, Enoch, Jubilees)

`texts/build_sacred.py` builds three more texts read verse by verse like the Bible, so a question
is placed at "The Quran 2:255" and the verse number is said on resume. Each is one book: the Quran
has 114 suras with their names (`chapterTitles`, spoken as "Surah Two. Al-Baqara, The Cow."),
Enoch 108 chapters with Charles's section titles where he gives one, Jubilees 50 chapters. With no
cover picture, each gets its own colour on the drawn cover (`coverHue` in its `index.json`: green,
brown, plum) instead of the blues the other drawn covers use; the home card shows the place as
"Surah 2" or "Chapter 20".

- **Quran:** Pickthall's lines are taken from a Gutenberg file that sets three translations side by
  side. Verses are numbered by order, because a few of the file's labels are mistyped.
- **Enoch:** where Charles prints the Ethiopic and Greek side by side, the Ethiopic is kept (the
  Ethiopian Church's text). His editorial marks, line letters, superscripts and section headings are
  removed so they are not read aloud; the words inside his brackets stay.
- **Jubilees:** from Sefaria's copy of Charles's 1917 translation.

No study guide (they are verse texts, like the Bible) and no commentary; questions use lookups
(Wikipedia first, the Catholic Encyclopedia only for Christian topics). The full Ethiopian canon
(81 books) has no public-domain English edition; the books of Meqabyan exist only in recent
translations under copyright.

## Other books (import and study guide)

**Add a book** in the app (`server/lib/addbook.mjs`), or `node texts/import_book.mjs <file>`,
with the same code (`server/lib/importer.mjs`):

1. Reads the file (.epub, .txt or .pdf; Project Gutenberg books come as EPUB from its own search
   feed): Project Gutenberg header, footer and licence removed; PDFs through `pdftotext`, with page
   numbers and running headers dropped, a word broken at a line end joined (a real hyphenated
   word such as "sixty-five" keeps its hyphen, judged from how the book writes it elsewhere, or, when the book never uses the word again, from the
   word list `texts/build_words.py` builds: joined if the joined word is a word, kept if both halves are); chapters found from "Chapter 1",
   "CHAPTER IV. Title", "Chapter Twelve" headings (a contents page is skipped because it has no
   text between headings), otherwise cut every 4000 words. EPUB: the spine's XHTML files, front
   matter skipped, `<p>` as paragraphs.
2. Writes `texts/build/<id>/` (gitignored; imported books stay on this computer): one book whose
   units are paragraphs (`unit: "paragraph"`), chapter titles, and narration ("Title. By Author.",
   "Chapter One. Title.", "The end.").
3. Runs `texts/study_book.mjs`: a large local model (`SCRIBE_STUDY_MODEL`, default `qwen3.8:27b`)
   reads each chapter and writes summary, events, people, places, themes and discussion questions,
   using only that chapter's text (not what it remembers of the book). Output: `_guide.json` and
   `_guide.md` in the book's library folder. Resumable: finished chapters are kept.

While listening to an imported book, each answer gets:

- the study guide for chapters **before** the current one (summaries, people as last described),
- up to four earlier paragraphs that share the question's words (`searchBook`, names count double),
- the current chapter up to where you are,
- Wikipedia only for outside facts (the author, history, real places); questions about the story
  are answered from the book.

Nothing after your position is ever in the prompt, and the prompt forbids spoilers. The phone shows
"Chapter 3" instead of verse numbers, paragraphs as blocks, and resume lines without numbers. The
book picker lists every text under Library; each keeps its own place.


### Questions first

Guides and answers share one local model server, which serves one request at a time. Measured
2026-12-12: a question during a guide took 89 seconds (the chapter finished, then the 27b guide
model was swapped out), against 0.5 seconds idle. So the guide queue (`guideJobs` in
`server/lib/addbook.mjs`) holds whenever someone is listening: a session starting, its 30-second
reports, or a question. The guide being written is stopped at once (finished chapters are kept),
the guide model is unloaded and the quick model loaded with the same context size questions use.
The queue carries on after `SCRIBE_GUIDE_QUIET_MIN` quiet minutes (default 3), or 30 seconds
after a session ends. Measured after: 0.6 to 0.7 seconds to first words with a guide queued.
A question asked with no session open (only from scripts) can still wait about 35 seconds while
the model server finishes its current step.

## Audiobook mode

`server/lib/audiobooks.mjs`, `voice/transcribe.py`. A book from your audiobook folder is copied to
`SCRIBE_AUDIO_CACHE` (over ssh when the folder is on another machine), then ffmpeg decodes it in
20-minute pieces for Whisper (`small.en`, CPU int8 by default), which writes `{s, e, t}` segments.
Segments become paragraphs at pauses; chapters come from the file's marks when there are at least
three, else from spoken headings, else every 25 minutes. The book is saved like any other, but each
paragraph also has `s` and `e` (seconds) and `index.audio` is set; `audio.json` names the file.
One audiobook is prepared at a time (`_audiobooks.json` in the library, resumed after a restart).

In the app, `read()` hands an audiobook to `readAudio()`: an `<audio>` element plays
`/api/audio` (byte ranges, so it can seek), and its time picks the chapter and paragraph to
highlight. Stopping pauses it; going on starts a few seconds before where it stopped. Echo checks
use the paragraph being played.

## Screens

The app has three screens; the address (`#`, `#book/<id>`, `#read`) says which, so the phone's
back button moves between them.

1. **Home**: every book as a cover card, most recently read first, with a blue progress line and
   "12% · Genesis 3". Covers come from the EPUB (or `--cover` at import); otherwise the app draws
   one in the app's blues with the title and author.
2. **Book page**: big cover, title, a Continue (or Start listening) button that picks up where you
   left off, a progress line with the place and share read. Below it a novel lists its chapters
   (read ones ticked, the current one marked Now); a text of many books (the Bible) lists its books
   by section, and tapping one opens its chapter numbers. Tapping a chapter starts reading there.
3. **Reader**: the page, the player and the conversation, as before. Back goes to the book page;
   leaving the reader stops the reading and ends the session (notes are saved).
