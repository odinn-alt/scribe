# Scribe: map

A phone app that reads books aloud, stops when you speak, talks through your questions, and files
the notes per book and chapter. First use: reading the Catholic Bible (73 books) on a treadmill
with AirPods. Works for any book whose text is available.

Status (2026-12-10): working on the PC; the Pixel reaches it over USB (adb reverse) or, away from home, over HTTPS through the home WireGuard tunnel (`SCRIBE_HTTPS_PORT` in `.env`, runbook); a "Scribe server" logon task starts it. Quick answers on `gemma4:12b`; "let's go deeper" uses Gemini (free key in `.env`). Other books via **Add a book** in the app (file or Project Gutenberg) or `texts/import_book.mjs`. iPhone not tried.
Design: `docs/wiki/03-architecture.md`. How to run it: `docs/wiki/05-runbook.md`.

## Layout

| Path | What |
|---|---|
| `README.md` | Front page |
| `LICENSE` | MIT |
| `.github/workflows/gitleaks.yml` | Secret scan of the full history on every push and pull request |
| `docs/wiki/` | Six-page wiki. Architecture (03) is the one home for the design, voice commands and ledger format |
| `docs/walkthrough.md` | Build from zero, checks after each step |
| `docs/worklog/` | One file per month, newest entry first |
| `app/` | The phone app (installable web app): `app.js` home page (your books with covers and progress, Add a book sheet), book page (play, progress, chapters or books), passage reader, voices, listener, talk loop, book/notes/settings sheets; `narration.js` the audiobook script (titles, headings, pauses, endings, resume lines); `review.html` notes and sessions per book, for the PC; `voice.js` plays PC voices and cuts the mic into utterances for Whisper; `intent.js` sorts commands from questions; `icon.svg` the logo (white S on blue) and PNG icons for install; `style.css` the white and blue theme |
| `server/start-hidden.vbs` | Starts the server with no window; run by the "Scribe server" logon task (runbook) |
| `server/server.mjs` | Serves the app and the API on port 8140; `server/lib/` has config, texts, ledger writer, `ai.mjs` (streaming, lookups, providers: Ollama, Claude, Gemini, OpenAI-compatible), `sources.mjs` (commentary and lookups), `sessions.mjs` (listening sessions per book), `importer.mjs` (.txt and .epub to chapters of paragraphs), `audiobooks.mjs` (audiobook mode: your audiobooks copied, written out with timings by `voice/transcribe.py`, played with the real narrator), `addbook.mjs` (Add a book: uploads incl. PDF, Project Gutenberg search, study guide queue; Remove sets a book aside in `texts/build/_removed/`), `study.mjs` (study guide prompts, spoiler-safe guide context and book search), `scripture.mjs` (cross-references: other verses that use the question's names and phrases) |
| `texts/build_bible.py` | Downloads the Catholic Bible (WEB Catholic, public domain) into `texts/build/bible/` (gitignored, rebuilt), with the spoken book titles and `narration` settings |
| `texts/build_haydock.py` | Downloads the Haydock commentary (1859) into `texts/build/haydock/`, keyed by modern book, chapter, verse (gitignored, rebuilt) |
| `texts/build_sacred.py` | Downloads the Quran (Pickthall 1930), the Book of Enoch and the Book of Jubilees (both R. H. Charles 1917), all public domain, into `texts/build/quran`, `enoch`, `jubilees`, read verse by verse (gitignored, rebuilt) |
| `texts/build_words.py` | Downloads an English word list (LibreOffice's US Hunspell dictionary) into `texts/build/_words.txt` for PDF words broken at a line end (gitignored, rebuilt; optional) |
| `texts/pronounce.json` | Names the reading voice says wrong and the spelling it reads instead ("Lamech" as "Laymek"); used by `voice/service.py`, reloaded on change. Add words as you hear mistakes |
| `texts/import_book.mjs` | Adds a book from a .txt or .epub into `texts/build/<id>/` (gitignored, stays on this computer), then runs `texts/study_book.mjs`: a large local model writes the study guide into the book's library folder (`_guide.md`, `_guide.json`) |
| `voice/service.py` | Kokoro (reading voices and blends, the thinking hum) and Whisper (listening) on 127.0.0.1:8142, started by the server on the first voice request and exiting after `SCRIBE_VOICE_SERVICE_IDLE_MINUTES` idle; `voice/.venv` and `voice/models` are gitignored and rebuilt (walkthrough 3b). Natural voices: `voice/chatterbox_service.py` (Chatterbox on the graphics card, port 8145, its own `voice/chatterbox/.venv`, walkthrough 3c), started by the voice service only when a natural voice speaks and stopped after `SCRIBE_VOICE_IDLE_MINUTES` idle (rules in `voice/lifecycle.py`); voice clips to copy go in `voice/clips/` (gitignored) |
| `voice/transcribe.py` | Writes out an audiobook as timed text for audiobook mode (Whisper on this computer, ffmpeg decoding); run by the server |
| `tests/` | `node --test` tests for commands, echo check, ledger paths, narration, sessions, book import and spoiler-safe context; `tests/fixtures/` holds a short original story for them |
| `.env.example` | Every setting with its default; copy to `.env` (ignored) |

## Where notes live

The **library** (your notes, ledgers, conversations) lives outside this repo, default
`../scribe-library` next to the repo (`SCRIBE_LIBRARY` in `.env`). It is personal and never committed. `library/` is also
gitignored in case a copy lands here.

## Test

`npm test` (53 tests, no AI or network needed; one runs the Python checks in `tests/voice_lifecycle_test.py`). Full check: `node server/server.mjs --library <scratch folder>`,
open http://localhost:8140, start reading, ask a question, say or click continue, and check that
`Bible/Old Testament/01 Genesis/ch01.md` in the scratch folder gained one entry.

## Rules

- Free to run. No paid APIs or subscriptions by default; a paid option may exist only as an opt-in setting.
- Only public-domain or properly licensed texts go in the repo. NABRE, RSV-2CE and the Catechism are copyrighted: never commit them. Downloaded texts and commentary stay in `texts/build/` (gitignored), built on each machine.
- The companion may name a source only if its text was in the conversation. Keep that rule and its test when changing prompts.
- Personal notes, keys and tokens never go in git. Secrets live in an ignored `.env`; name where they go, never what they are.
- The repo is public and open source (MIT, `LICENSE`). Nothing private in files or history: no IPs, hostnames, keys, personal paths or emails (STANDARDS section 6). `gitleaks` checks every push.
- No em dashes in docs or app copy.
- End each working session with a worklog entry.
- If this map changes (a folder, key file, port, schedule or rule), update it in the same change.
- Changes land by pull request; nothing is pushed until Odinn says so.
