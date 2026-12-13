# Decisions and lessons

## Decisions

| Date | Decision | Why | Instead of |
|---|---|---|---|
| 2026-12-09 | Voice is the main control; AirPods squeeze is the backup | Hands are busy on a treadmill; voice can fail in motor noise | Buttons on screen only |
| 2026-12-09 | Installable web app (PWA) on Pixel and iPhone | Free on both phones, no app store, one codebase | Native iPhone app, which needs a paid Apple developer account |
| 2026-12-09 | Free by default: phone voice, phone speech recognition, local or free-tier AI | Odinn does not want to pay to run it | Paid voice and AI APIs |
| 2026-12-09 | World English Bible, Catholic Edition as the first text | Catholic canon, modern English, public domain | NABRE or RSV-2CE (copyrighted), Douay-Rheims (public domain but archaic; can be added later) |
| 2026-12-09 | Notes in a library folder outside the repo, plain Markdown | Personal; readable in any notes app | Notes inside the repo or a database |
| 2026-12-09 | Build it rather than use an existing app | Searched GitHub and app stores: nothing stops on voice, keeps your own notes per chapter, and is free and open | Audible "Ask a Question", Readr, Catholic chat apps |
| 2026-12-09 | Keep the design general (texts are book / chapter / unit JSON) | Odinn sees it later for students, papers and legal documents | Hard-coding the Bible |
| 2026-12-09 | `gemma4:12b` on Ollama as the default model (replaced the same day, next row) | Fits fully in a 16 GB graphics card: under a second per answer | Larger local models |
| 2026-12-09 | `qwen3.6:35b-a3b` as the default, streamed | Five-question test: gemma got the author of Sirach wrong and missed Trent; qwen got them right. Streaming plus a filler hides most of its 6 to 12 second start | gemma4:12b (fast, less accurate), qwen4:35b (too big: 1.5 words a second) |
| 2026-12-10 | Back to `gemma4:12b`, context 8k | Live test on the Pixel: qwen took 45 to 75 seconds per answer (only 58% on the card, PC down to 0.6 GB free RAM). gemma with lookup-first answered the same five questions plus follow-ups in 1.6 to 2.6 seconds and now gets Sirach and Trent right; it declines to guess Catechism numbers | qwen3.6:35b-a3b at 8k (still 1 to 4 words a second here), Gemini (sends questions to Google) |
| 2026-12-09 | Ground answers in sources: Haydock per verse, lookups on demand | Both models invented Catechism paragraph numbers from memory | Trusting the model's memory |
| 2026-12-09 | Haydock first, Catena Aurea later | Haydock covers all 73 books and exists as a clean transcription; the Catena covers only the Gospels and exists only as scans | Catena first |
| 2026-12-09 | Commentary and Bible text built on each machine, never committed | The Haydock file appears to come from a commercial ebook edition; the 1859 text is public domain but the transcription may not be ours to redistribute | Committing the built JSON |
| 2026-12-09 | Gemini with Google Search as an opt-in provider | Best accuracy and real web search for free, but questions go to Google and there are daily limits | Making it the default |
| 2026-12-09 | Plain Node and browser code, no frameworks or packages | Nothing to install or update; easy to read | React, Expo |
| 2026-12-09 | Commands matched on the phone, questions sent to the AI | "Continue" and "go back" respond instantly with no AI call | Sending everything to the AI |
| 2026-12-12 | Study guides pause while someone listens; the guide model is unloaded and the quick one preloaded | A question during a guide took 89 s against 0.5 s (one model server, one request at a time, model swap); a commenter asked about priority queues | A priority queue in front of Ollama (cannot cut into a request already running); a second model server (not enough graphics memory for both models) |

## Lessons

- 2026-12-09: the first browser test hit a mic-blocked loop (the app restarted listening forever and filled the screen with warnings). Fix: stop retrying on a blocked mic and say it once.
- 2026-12-09: with sources added, qwen said "the Catholic Encyclopedia notes" without having looked anything up. Fix: the prompt allows naming a source only if its text is in the conversation, with a test on the prompt.
- 2026-12-09: the model announced lookups out loud ("the provided text does not contain..., I will look this up"). Fix: hold the first sentence of a round that may call a tool, and drop it if it is an announcement.
- 2026-12-09: a Catholic Encyclopedia search for the seventh day returned "Diocese of Clermont". Fix: score the top five hits against the question; return nothing rather than something unrelated.
- 2026-12-09: Haydock's note on Genesis 1:16 was longer than the size limit, so no commentary was sent at all. Fix: trim a long first note instead of stopping.
- 2026-12-09: rapid testing got a 429 (too many requests) from Wikimedia. Fix: cache lookups, report "busy" plainly, optional `SCRIBE_CONTACT` for the client name. Test against Wikimedia slowly.
- 2026-12-09: speech in the test browser never reported "finished", so reading stuck on verse 1. Fix: a timer per sentence.
- 2026-12-12: rejoining every line-end hyphen in PDFs made real compounds one word, and the voice stressed them wrongly: Kokoro's "sixtyfive" was heard back by Whisper as "six to five". Fix: keep the hyphen when the book writes the word with one elsewhere, for number words, capitals and a few prefixes. Also: the first warm-up loaded the quick model with a different context size, so the first question reloaded it (12 s); the warm-up now uses the same size.
