# Overview

## What it does

Scribe reads a book aloud, one verse or paragraph at a time, on a phone with earbuds. It listens
while it reads. When you speak it stops at once, works out whether you asked a question, made a
note, or gave a command (go back, repeat, continue), and answers by voice using the passage you
stopped on as context. Each exchange is written to that chapter's ledger: the reference, your
question, the answer in short, your understanding afterwards, and anything left open. Then it
resumes reading. Notes are plain Markdown in a folder per book, so they open in any notes app.

The first text is the Catholic Bible. Any other book can be added from the app: an EPUB, PDF or text
file, a public-domain book from Project Gutenberg, or one of your own audiobooks, which plays with
its real narrator while Scribe follows the words.

## Status (2026-12-11)

| Part | State |
|---|---|
| Text | Built: World English Bible (Catholic), 73 books (46 Old Testament, 27 New Testament), 35,379 verses |
| Commentary | Built: Haydock (1859), 73 books, 20,992 notes, mapped to modern book names and Hebrew psalm numbers |
| Lookups | Wikipedia and the 1913 Catholic Encyclopedia (Wikisource), called by the model when it needs a fact |
| AI | Default `gemma4:12b` on Ollama with an 8k context, fully on the graphics card: sources looked up first, whole answer in about 2 seconds. Gemini with Google Search is opt-in and untested (needs a key) |
| App | Reads verse by verse, stops on speech, commands, questions, streams answers, files notes with sources on "continue" |
| Books | Add a book from the app: file upload (EPUB, PDF, TXT), Project Gutenberg search, or your own audiobooks; a study guide is written for each by the local model; books can be removed |
| Audiobooks | Played with the original narrator; words written out on the PC with Whisper (about an hour per 10-hour book) so the text follows along and questions work |
| Tests | 40 unit tests pass (`npm test`); each feature also checked in the browser at phone size |
| Phone | Used daily on an Android phone as an installed app, over USB or HTTPS through a home VPN; iPhone not tried |
| GitHub repo | Being prepared as a public, open-source repo (MIT) |

## Roadmap

1. Tune stop-on-speech on the treadmill; try the iPhone.
2. A `_book-notes.md` summary when a book is finished, and "quiz me on last week".
3. Audiobooks split across many files; a read-only way to reach a network audiobook folder.
4. Catena Aurea (Aquinas, the Fathers on each Gospel verse) as a second commentary; it is public domain but only as scans, so it needs OCR clean-up first.

## Who does what

| Who | Part |
|---|---|
| Odinn | Idea, requirements, testing on the treadmill, all decisions |
| Claude | Design drafts, code and docs, credited in commit trailers |
