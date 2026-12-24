# Walkthrough: build Scribe from zero

Last followed end to end: 2026-12-09, on Windows 11, desktop browser only (phone steps not yet followed).

Each step has the commands and a **Check** that proves it worked. If a check fails, stop there.

## 1. Prerequisites

- Node.js 20 or newer, Python 3, and [Ollama](https://ollama.com).
- A graphics card with 16 GB for the default model (it also uses system memory), or a smaller model in `.env`.

**Check:** `node --version`, `py -3 --version` and `ollama --version` each print a version.

## 2. The AI model

```
ollama pull gemma4:12b
```

**Check:** `ollama run gemma4:12b "say hello"` answers.

## 3. The text

```
py -3 texts/build_bible.py
```

**Check:** it prints `wrote 73 books (46 Old Testament, 27 New Testament), 35379 verses`.

```
py -3 texts/build_haydock.py
```

**Check:** it prints `wrote 73 books, 20992 notes`.

Optional, other scripture read verse by verse:

```
py -3 texts/build_sacred.py
```

**Check:** it prints `quran: 114 chapters, 6236 verses`, `enoch: 108 chapters, 1050 verses` and
`jubilees: 50 chapters, 1758 verses`.

Optional, for PDFs (words broken at a line end):

```
py -3 texts/build_words.py
```

**Check:** it prints `wrote 47828 words` (about that many).

## 3b. Voice (Kokoro and Whisper, optional but recommended)

Natural reading voices and speech recognition that work on any phone. Needs Python 3.13
(the packages have no 3.14 builds yet) and about 800 MB for the models.

```
py -3.13 -m venv voice/.venv
voice/.venv/Scripts/python.exe -m pip install -r voice/requirements.txt
voice/.venv/Scripts/python.exe voice/service.py --setup
```

**Check:** the last line is `Models ready in ...voice\models`. Skip this step and Scribe uses
the phone's own voice and speech recognition instead.

## 3c. Natural voices with Chatterbox (optional, needs an NVIDIA graphics card)

Chatterbox reads in a voice copied from a short clip, and sounds more human than Kokoro. It runs
on the graphics card in its own environment (about 5 GB) and downloads its model (about 3 GB) the
first time. The PyTorch build below is for recent NVIDIA cards (CUDA 12.8).

```
py -3.13 -m venv voice/chatterbox/.venv
voice/chatterbox/.venv/Scripts/python.exe -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128
voice/chatterbox/.venv/Scripts/python.exe -m pip install chatterbox-tts --no-deps
voice/chatterbox/.venv/Scripts/python.exe -m pip install "numpy>=2.0.0" librosa==0.11.0 s3tokenizer transformers==5.2.0 diffusers==0.29.0 "resemble-perth>=1.0.0" conformer==0.3.2 safetensors==0.5.3 spacy-pkuseg pykakasi==2.3.0 pyloudnorm omegaconf
```

`--no-deps` because chatterbox-tts pins an older PyTorch that does not support the newest cards;
pip then warns about torch and gradio, which is expected.

**Check:** after step 5, the voice list in the app starts with "George (natural)", and
`curl http://127.0.0.1:8142/natural` says `"state": "off"` (it loads only when needed). Pick
George and press play: reading starts in about 2 s in Kokoro's George while the natural voice
loads; after about 20 s the voice changes to Chatterbox's George, and the same curl says
`"ready"`. Five minutes after you stop, it says `"off"` again.

## 4. Tests

```
npm test
```

**Check:** `pass 53`, `fail 0`.

## 5. Run

```
npm start
```

**Check:** it prints `Scribe on http://127.0.0.1:8140`. With step 3b done, opening the page starts the voice service and the log adds `Voice service on 127.0.0.1:8142`. Open http://localhost:8140: Genesis 1:1 shows,
and the book list has Old Testament (46) and New Testament (27).

## 6. First conversation

Press Start reading, then Ask (or speak), ask "why does God say let us make man?", then say or press continue.

**Check:** the answer is spoken a sentence at a time, a "Sources: Haydock ..." line appears, then on continue a "Saved to Bible/Old Testament/01 Genesis/ch01.md" line appears, and that file exists in
the library folder (default `../scribe-library`).

## 7. Phone

Follow "Use it on a phone" in the [runbook](wiki/05-runbook.md).

**Check:** the phone shows the app over `https://`, the status turns green ("Listening") when you speak.
