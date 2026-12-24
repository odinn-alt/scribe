# Runbook

Commands here are checked against the code (2026-12-09).

## Run

1. Ollama running on the PC with the model pulled: `ollama pull gemma4:12b`.
2. Text and commentary built once: `py -3 texts/build_bible.py` and `py -3 texts/build_haydock.py`.
3. `npm start`. It prints the address, library folder and model.
4. On the PC: open http://localhost:8140.

To start it at logon with no window, run this once in PowerShell from the repo folder (it creates
a "Scribe server" task; output goes to `%LOCALAPPDATA%\Scribe\server.log`):

```powershell
Register-ScheduledTask -TaskName "Scribe server" -Action (New-ScheduledTaskAction -Execute wscript.exe -Argument "`"$PWD\server\start-hidden.vbs`"") -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME) -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -ExecutionTimeLimit 0)
```

Stop it with `Stop-ScheduledTask "Scribe server"` plus ending the `node` process; remove it with
`Unregister-ScheduledTask "Scribe server"`. The PC must stay awake for the phone to reach it.

## Use it on a phone over USB (Android, no network setup)

1. Phone plugged in with USB debugging on; `npm start` running.
2. `adb reverse tcp:8140 tcp:8140`, then open http://localhost:8140 in Chrome on the phone.
   The phone sees it as its own localhost, so the microphone and install work without HTTPS.
3. Tap "Allow while visiting the site" when it asks for the microphone.
4. Chrome menu, Install and create shortcut, Install, Add to home screen.

The shortcut only works while the cable and `adb reverse` are in place. For walking around away
from the PC, use the Tailscale route below.

## Use it on a phone over your private network

Microphone access needs HTTPS, and the server only listens on this computer. Use an HTTPS proxy
on your own private network, for example Tailscale (free for personal use):

1. Tailscale on the PC and the phone, same account.
2. On the PC: `tailscale serve --bg 8140`. It prints an `https://` address on your tailnet.
3. Open that address on the phone, allow the microphone, then add it to the home screen
   (Chrome: menu, Add to home screen. Safari: Share, Add to Home Screen).

The PC has to be on, with Ollama and `npm start` running, while you read.

### Or: your own VPN and certificate (what this setup uses)

If your phone already gets onto the home network through your own VPN (for example WireGuard on a
home server) and trusts a private certificate authority you run:

1. Give the PC a fixed address on the router (a static DHCP lease), so the certificate stays valid.
2. Have your certificate authority sign a server certificate whose names include that address.
   Keep the key outside the repo, readable only by your account.
3. In `.env`: `SCRIBE_HTTPS_PORT`, `SCRIBE_CERT` (the certificate followed by the CA certificate)
   and `SCRIBE_KEY`. Restart; it prints `HTTPS for the phone on port ...`.
4. The firewall must allow the port on the private (home) network only, never on public networks.
5. On the phone, with the VPN on (or on home Wi-Fi): open `https://<pc address>:<port>/`, allow the
   microphone, then Install app.

The server has no login: anyone who can reach your home network can open it, so keep it on the
private network only and never forward the port on the router.

## Review your notes

On the PC: http://localhost:8140/review.html (also linked from Settings in the app). Totals,
sessions per book (when, how long, where from and to, questions), and every note by chapter.
A session counts once you have listened for a minute or asked something.

## Test

- `npm test`: commands, echo check, ledger paths, append-only writes.
- End to end without touching your real notes: `node server/server.mjs --port 8141 --library <scratch folder>`,
  open http://localhost:8141, start reading, ask something, say continue, and check the chapter file.

## Claude (optional, paid per use)

The best answers and conversation, for a few cents a question. The reading voice does not change:
Claude's API only does text, so Kokoro (or the phone) still reads.

1. Make an account at console.anthropic.com, add a little credit, and set a monthly spend limit
   there (Settings, Limits).
2. Create an API key and put it in `.env`: `SCRIBE_AI_PROVIDER=anthropic` and
   `SCRIBE_AI_KEY=<your key>`. (Or install the `ant` command and run `ant auth login` instead of a key.)
   Leave out any `SCRIBE_DEEP_*` lines so "let's go deeper" uses Claude too.
3. Optional: `SCRIBE_AI_MODEL=claude-sonnet-5-5` for cheaper, quicker answers (default
   `claude-opus-5-5`).
4. Restart the server; it prints `AI: anthropic claude-opus-5-5`.

Cost: each Claude call prints a line in the server log (`%LOCALAPPDATA%\Scribe\server.log`) with its
tokens and an estimated cost, for example `Claude answer (claude-sonnet-5-5): 9140 in, 252 out, about
0.71 cents`. Follow-up questions in the same chapter are cheaper: the chapter is cached for five minutes.

Questions, the passage and the conversation go to Anthropic. If Claude cannot be reached, the local
model answers instead and the server log says so. Switch back with `SCRIBE_AI_PROVIDER=ollama`.

## Gemini (optional)

1. Get a free API key at Google AI Studio (aistudio.google.com) with your own Google account.
2. In `.env`: `SCRIBE_AI_PROVIDER=gemini` and `SCRIBE_AI_KEY=<your key>`. Leave the URL alone.
3. Restart `npm start`; it prints `AI: gemini gemini-flash-latest`.

Your questions and the passage then go to Google. The free tier has daily limits; switch back by
setting `SCRIBE_AI_PROVIDER=ollama`.

## Deep mode with Gemini (free)

1. Get a free API key at https://aistudio.google.com/apikey with your own Google account.
2. In `.env`: `SCRIBE_DEEP_KEY=<your key>` (only deep conversations use it).
3. Restart the server. Say "let's go deeper" after a question.

Deep questions and the passage go to Google; on the free tier Google may use them to improve its
products. Quick questions stay on your computer.

## Add a book

**In the app:** tap **Add a book** at the end of your shelf.

- **From a file:** choose an `.epub`, `.pdf` or `.txt` (on the computer you can also drop the file
  anywhere on the home page). EPUB without DRM works best: chapters and cover come through. PDFs
  need text in them (scanned pages are refused); page numbers and running headers are removed.
  Title and author are optional and taken from the book when left blank.
- **Free books:** search Project Gutenberg by title or author and tap **Add**. The EPUB with its
  cover is downloaded to this computer.

The book goes first on the shelf, ready to play. Its study guide is then written in the background,
one book at a time (queue in `_jobs.json` in the library, carried on after a restart); the card
shows "Writing study guide: n of m" until it is done. Guides pause while you listen ("Study guide
paused while you listen") so answers stay quick, and carry on a few minutes after you stop
(`SCRIBE_GUIDE_QUIET_MIN`). PDFs are read with Poppler's `pdftotext`
(Git for Windows includes one; elsewhere set `SCRIBE_PDFTOTEXT`).

**Remove a book:** on its book page, **Remove from Scribe** at the bottom, then confirm. Its text
moves to `texts/build/_removed/<id>-<date>/` (move the folder back to `texts/build/<id>` to restore
it); notes, sessions and the study guide stay in the library. A guide being written for it stops.
The Bible cannot be removed.

**From the command line:**

```
node texts/import_book.mjs "C:\path\to\book.epub"
```

Takes the same files. The EPUB's cover picture is kept; for others add `--cover picture.jpg`.
Options: `--title`, `--author`, `--id`, `--model` (study model), `--no-guide` (skip the guide for
now; run `node texts/study_book.mjs <id>` later).

The guide is slow on purpose (minutes per chapter with a 27B model). If stopped, it carries on from
the next chapter. The model needs about 17 GB between the graphics card and RAM, and answers are
slower while it runs.

## Audiobook mode (your own audiobooks)

Scribe can play audiobooks you own (`.m4b`, `.m4a` or `.mp3`, one folder per book) with their real
narrator, stop when you speak, and answer from the book's text.

1. In `.env`, `SCRIBE_AUDIOBOOKS_DIR`: the folder of audiobooks. If it is on another machine,
   also `SCRIBE_AUDIOBOOKS_SSH` (`user@host`) and `SCRIBE_AUDIOBOOKS_KEY`; Scribe then lists and
   copies books over ssh. Needs ffmpeg (`SCRIBE_FFMPEG`) and the voice setup (walkthrough 3b).
2. Restart. **Add a book** now shows **Your audiobooks**; tap **Add**.
3. The card on the shelf shows the steps: copying to this computer (`SCRIBE_AUDIO_CACHE`), writing
   out the words with Whisper on this computer (`voice/transcribe.py`, about an hour for a 10-hour
   book on the CPU), then ready. Chapters come from the file's chapter marks, or from spoken
   headings ("Part One"), or every 25 minutes. The study guide follows as for any book.
4. Play it like any book. Removing it deletes the copy on this computer, never the original.

The timed text stays in the cache folder and `texts/build/` (both outside git). Nothing is uploaded.

## Talking hands-free with earbuds

- Just start talking while it reads; it stops and listens. Or press the earbud once (the AirPods
  stem): it stops and says "Yes?". Press again, or say "continue", to carry on.
- Settings, Talking to Scribe, shows which microphone it listens with. With the phone in a pocket
  the earbuds' microphone hears you best: pick it there. On some phones that switches Bluetooth to
  call quality and the reading sounds thinner; if so, switch back.
- A name read wrong: add it to `texts/pronounce.json` with a spelling the voice says right. It takes
  effect on the next passage, no restart.

## Voices

The PC voices (Kokoro) list four blends first, tagged "blend": two voices mixed into one, which
often sounds warmer than either alone. They are defined in `BLENDS` in `voice/service.py`; add one
by naming two or more voices with weights that add up to 1. Restart the voice service after a change.

**Natural voices (Chatterbox).** With walkthrough step 3c done, the list starts with voices tagged
"natural": "George (natural)" built in, plus one for each audio clip in `voice/clips/` (gitignored).
To add a voice, drop in 10 to 20 seconds of one person reading calmly (WAV, MP3, FLAC, OGG or M4A,
no music) and reopen the voice list; the file name becomes the voice's name. Use only voices you
have the right to use: your own, someone who agreed, or a public domain recording (LibriVox).
Chatterbox is loaded only when a natural voice has to speak (you press play, or an answer is
read aloud) and unloaded after `SCRIBE_VOICE_IDLE_MINUTES` (default 5) with nothing spoken; it is
not started with the server and never restarted while idle. Loading takes about 11 s; meanwhile
the voice's Kokoro stand-in reads (for George, Kokoro's George, matched to Chatterbox's pace and
loudness), so the first words come about 2 s after you press play and the voice changes once,
at the first passage asked for after Chatterbox is ready. "Loading voice" shows in the status
line only if nothing is playing yet. After that each passage is ready well before the previous
one ends. While loaded
it uses about 4 GB of graphics memory and almost no RAM (it hands its idle pages back to Windows
after each passage). It is not started at all if the graphics card has less than
`SCRIBE_CHATTERBOX_MIN_FREE_MB` (default 4500) free, for example while a large Ollama model is
loaded: the voice's Kokoro stand-in reads instead (George's is Kokoro's George), and it looks
again half a minute later. Check its state with `curl http://127.0.0.1:8142/natural`.
`SCRIBE_CHATTERBOX=off` in `.env` turns natural voices off.

The speed slider works for natural voices by stretching the audio without changing its pitch
(ffmpeg's Rubber Band filter, or atempo).

Verse texts are voiced a few sentences at a time (about 300 characters, `FLOW_CHARS` in
`app/narration.js`), so the voice's rhythm carries across verses instead of starting fresh at each one.

When you ask something, a soft hum plays straight away (a tone, not a voice: the `[hum]` segment,
made by `hum()` in `voice/service.py`; `SCRIBE_HUM` in `.env` picks `om`, `bowl` or `pad`). It lasts
1.3 s so it never holds up the answer. Words like "Let me think about that" come only if the answer
is slow (3 s, or 1.5 s for "go deeper"). Phone voices skip the hum.

## Settings

All in `.env.example` (copy to `.env`): port, host, library folder, text folder, AI provider, URL,
model, key.

## Recover

| Problem | Fix |
|---|---|
| "Could not load the text" | Run `py -3 texts/build_bible.py`, then restart the server |
| "I could not reach the AI" | Start Ollama; check `SCRIBE_AI_MODEL` is pulled (`ollama list`) |
| First answer slow | The model is loading (up to a minute the first time); it stays loaded for 30 minutes |
| Answers start slowly every time | Check `ollama ps`: the model should say 100% GPU. A larger model, or other programs filling the card or the RAM, pushes it onto the CPU and answers take a minute. Close them or stay on `gemma4:12b` |
| "The reference site is busy" | Wikimedia rate limit; wait a minute. Set `SCRIBE_CONTACT` in `.env` if it keeps happening |
| No commentary in answers | Run `py -3 texts/build_haydock.py`, restart the server |
| Reading stops by itself | The mic heard something. Use earbuds, or turn the speaker down |
| Mic not available | Allow it for the site in the browser; on a phone it must be the `https://` address |
| Reading sounds robotic | Settings (gear): pick another voice (tap to hear it), pace 0.9 to 1.0. Phone voices come from the phone's text-to-speech app |
| "Voice control is off: Microphone permission is off" | Chrome: the lock icon, Permissions, Microphone, Allow; then reload |
| "voice service not running" or only phone voices in Settings | Walkthrough step 3b, then restart `npm start` |
| First voice takes a couple of seconds after a break | Normal: the voice service exits after `SCRIBE_VOICE_SERVICE_IDLE_MINUTES` (default 10) idle to free its memory and starts again on the next request. `0` keeps it running |
| Reading pauses for a moment and carries on | The mic heard noise; Scribe held the reading, Whisper found no words, so it went on. Earbuds help |
| Narration too quick or too slow | Settings: Pace (0.85 to 0.95 suits most voices) and Pauses (longer for a slower, more deliberate reading) |
| A note was filed wrong | The ledger is plain Markdown; edit the chapter file by hand |
