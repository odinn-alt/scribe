# Scribe

Scribe reads a book aloud through your earbuds. When you speak ("let's pause here", "I have a
question about this verse"), it stops, answers, records the question and what you took from it in
that chapter's notes, then goes back to reading where it left off.

It was built for reading the Bible while walking on a treadmill, and works for any book whose text
you have. Add books from the app: an EPUB, PDF or text file, a free classic from
[Project Gutenberg](https://www.gutenberg.org), or one of your own audiobooks, which plays with its
real narrator while Scribe follows along in the text.

Status (2026-12-11): in daily use on an Android phone as an installed app, served from a Windows PC.
See the [overview](docs/wiki/01-overview.md).

Answers come from sources, not just the model's memory: the Haydock Catholic Bible Commentary
on the verse you stopped at, plus live lookups in Wikipedia and the 1913 Catholic Encyclopedia. It
says where an answer comes from and does not guess references it was not given.

Free to run: the phone's own voice and speech recognition, and an AI model on your own computer
through [Ollama](https://ollama.com). No accounts, no subscriptions. Claude (paid per use) and Gemini with Google Search are
opt-in settings.

## Run it

```
py -3 texts/build_bible.py
py -3 texts/build_haydock.py
py -3 texts/build_sacred.py   # optional: the Quran, Enoch and Jubilees
py -3 texts/build_words.py    # optional: word list for PDFs
npm start
```

Then open http://localhost:8140. For the phone, see the [runbook](docs/wiki/05-runbook.md); the
[walkthrough](docs/walkthrough.md) builds it from zero.

## Credits

Bible text: World English Bible (Catholic), public domain, from [eBible.org](https://ebible.org/eng-web-c/).
Commentary: George Leo Haydock, *Haydock Catholic Bible Commentary* (1859), public domain; the
transcription is fetched from [isidore.co](https://isidore.co/calibre/) at build time and not
redistributed here. Also optional, all public domain: the Quran in Marmaduke Pickthall's translation
(1930, from Project Gutenberg #16955), and R. H. Charles's Book of Enoch (1917, Project Gutenberg
#77935) and Book of Jubilees (1917, from [Sefaria](https://www.sefaria.org)). Lookups: [Wikipedia](https://en.wikipedia.org) and the *Catholic Encyclopedia*
(1913) on [Wikisource](https://en.wikisource.org).
Voice: [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0) through
[kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx); listening:
[faster-whisper](https://github.com/SYSTRAN/faster-whisper) with OpenAI Whisper `small.en` (MIT).
Both run on your own computer.
Other books: [Project Gutenberg](https://www.gutenberg.org) (search through its public catalog feed;
books downloaded on request, not redistributed here). Audiobook timing:
[faster-whisper](https://github.com/SYSTRAN/faster-whisper) and [FFmpeg](https://ffmpeg.org), run locally.

## License

[MIT](LICENSE). Texts, commentary, models and audiobooks are not part of the repo and keep their own
licenses; build or download them on your own machine.

## Docs

| Doc | What |
|---|---|
| [AGENTS.md](AGENTS.md) | Map: layout, how to test, hard rules |
| [docs/walkthrough.md](docs/walkthrough.md) | Build it from zero, with a check after each step |
| [docs/wiki/](docs/wiki/README.md) | Overview, history, architecture, decisions, runbook, metrics |
| [docs/worklog/](docs/worklog/) | What was done each session |
