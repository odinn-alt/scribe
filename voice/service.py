"""Scribe voice service: Kokoro reads aloud, Whisper listens. Runs on this computer only.

    python voice/service.py --setup     download the models into voice/models (about 800 MB)
    python voice/service.py             serve on 127.0.0.1:8142 (the Scribe server starts it for you)

Endpoints (the Scribe server forwards /api/voice/* here):
    GET  /health    {"ok": true}
    GET  /voices    [{"id", "name", "accent", "gender", "best"}]
    POST /tts       {"text" or "segments": [{"text", "pause"}], "voice", "speed"} -> audio/wav (24 kHz mono)
                    header x-scribe-marks: [[start_ms, end_ms], ...] for each segment
    POST /stt?hint= raw 16 kHz mono 16-bit PCM -> {"text"}
"""
import argparse
import io
import json
import os
import sys
import threading
import time
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
HERE = Path(__file__).resolve().parent
MODELS = HERE / "models"
KOKORO_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
KOKORO_FILES = ("kokoro-v1.0.onnx", "voices-v1.0.bin")
WHISPER = os.environ.get("SCRIBE_WHISPER_MODEL", "small.en")

# Kokoro's own quality grades put these at the top; they are listed first in the app.
BEST = ("af_heart", "af_bella", "bf_emma", "am_michael", "am_fenrir", "bm_george", "bm_fable")
# Phrases Whisper tends to invent from noise; never treat them as speech.
PHANTOM = {"", "you", "thank you", "thanks for watching", "bye", "okay", "so", "uh", "um", "hmm", "the end"}


def setup():
    MODELS.mkdir(exist_ok=True)
    for name in KOKORO_FILES:
        target = MODELS / name
        if not target.exists():
            print(f"Downloading {name} ...", flush=True)
            urllib.request.urlretrieve(KOKORO_URL + name, target)
    from faster_whisper import WhisperModel
    print(f"Downloading Whisper {WHISPER} ...", flush=True)
    WhisperModel(WHISPER, device="cpu", compute_type="int8", download_root=str(MODELS / "whisper"))
    print("Models ready in", MODELS)


class Engines:
    def __init__(self):
        from kokoro_onnx import Kokoro
        from faster_whisper import WhisperModel
        self.kokoro = Kokoro(str(MODELS / KOKORO_FILES[0]), str(MODELS / KOKORO_FILES[1]))
        self.whisper = WhisperModel(WHISPER, device="cpu", compute_type="int8", download_root=str(MODELS / "whisper"))
        self.tts_lock = threading.Lock()
        self.stt_lock = threading.Lock()
        self.voice_ids = [v for v in self.kokoro.get_voices() if v[:2] in ("af", "am", "bf", "bm")]

    def voices(self):
        out = []
        for v in self.voice_ids:
            out.append({
                "id": v,
                "name": v[3:].replace("_", " ").title(),
                "accent": "American" if v[0] == "a" else "British",
                "gender": "female" if v[1] == "f" else "male",
                "best": v in BEST,
            })
        out.sort(key=lambda x: (not x["best"], BEST.index(x["id"]) if x["best"] else 0, x["accent"], x["name"]))
        return out

    def tts(self, segments, voice, speed):
        """Speaks each segment, trims the voice's own silence at both ends, then adds the
        exact pause asked for, so the narrator's timing is the narration plan's, not chance."""
        import numpy as np
        if voice not in self.voice_ids:
            voice = "af_heart"
        lang = "en-gb" if voice[0] == "b" else "en-us"
        rate = 24000
        parts, marks, pos = [], [], 0
        with self.tts_lock:
            for seg in segments:
                text = str(seg.get("text", "")).strip()
                pause = max(0, min(5000, int(seg.get("pause") or 0)))
                if text:
                    samples, rate = self.kokoro.create(respell(text), voice=voice, speed=speed, lang=lang)
                    samples = trim(samples, rate)
                else:
                    samples = np.zeros(0, dtype=np.float32)
                marks.append([round(pos / rate * 1000), round((pos + len(samples)) / rate * 1000)])
                parts.append(samples)
                pos += len(samples)
                gap = np.zeros(int(rate * pause / 1000), dtype=np.float32)
                parts.append(gap)
                pos += len(gap)
        samples = np.concatenate(parts) if parts else np.zeros(1, dtype=np.float32)
        pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(pcm)
        return buf.getvalue(), marks

    def stt(self, pcm, hint=""):
        import numpy as np
        audio = np.frombuffer(pcm, "<i2").astype(np.float32) / 32768
        if len(audio) < 16000 * 0.3:
            return ""
        prompt = "Continue. Let's pause here. Go back. Repeat that. Where are we? Next chapter. I have a question about this verse."
        if hint:
            prompt += f" {hint}."
        with self.stt_lock:
            segments, _ = self.whisper.transcribe(
                audio, language="en", beam_size=1, condition_on_previous_text=False,
                initial_prompt=prompt, vad_filter=True, vad_parameters={"min_silence_duration_ms": 500},
            )
            text = " ".join(s.text.strip() for s in segments if s.no_speech_prob < 0.6).strip()
        if text.lower().strip(" .!?,") in PHANTOM:
            return ""
        return text


PRONOUNCE = HERE.parent / "texts" / "pronounce.json"
_respell = {"mtime": None, "re": None, "words": {}}


def respell(text):
    """Swaps in spellings the voice says right (texts/pronounce.json), reloaded when it changes."""
    import re
    try:
        mtime = PRONOUNCE.stat().st_mtime
    except OSError:
        return text
    if mtime != _respell["mtime"]:
        try:
            words = json.loads(PRONOUNCE.read_text(encoding="utf-8")).get("words", {})
        except (OSError, ValueError):
            words = {}
        _respell.update(mtime=mtime, words=words,
                        re=re.compile(r"\b(" + "|".join(map(re.escape, sorted(words, key=len, reverse=True))) + r")\b") if words else None)
    if not _respell["re"]:
        return text
    return _respell["re"].sub(lambda m: _respell["words"][m.group(1)], text)


def trim(samples, rate, floor=0.01, keep_ms=40):
    """Cuts leading and trailing near-silence, keeping a few milliseconds so words are not clipped."""
    import numpy as np
    loud = np.flatnonzero(np.abs(samples) > floor)
    if not len(loud):
        return samples[:0]
    keep = int(rate * keep_ms / 1000)
    return samples[max(0, loud[0] - keep): min(len(samples), loud[-1] + keep)]


def make_handler(engines):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def send(self, code, body, ctype="application/json", headers=None):
            if not isinstance(body, bytes):
                body = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("content-type", ctype)
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def body(self):
            n = int(self.headers.get("content-length") or 0)
            if n > 5_000_000:
                raise ValueError("too large")
            return self.rfile.read(n)

        def do_GET(self):
            path = urlparse(self.path).path
            if path == "/health":
                return self.send(200, {"ok": True})
            if path == "/voices":
                return self.send(200, engines.voices())
            self.send(404, {"error": "not found"})

        def do_POST(self):
            url = urlparse(self.path)
            try:
                if url.path == "/tts":
                    req = json.loads(self.body() or b"{}")
                    segments = req.get("segments") or [{"text": req.get("text", ""), "pause": 0}]
                    segments = [s for s in segments if isinstance(s, dict)][:60]
                    if not any(str(s.get("text", "")).strip() for s in segments) or sum(len(str(s.get("text", ""))) for s in segments) > 6000:
                        return self.send(400, {"error": "no text or too much text"})
                    speed = min(1.5, max(0.6, float(req.get("speed") or 1)))
                    wav, marks = engines.tts(segments, str(req.get("voice", "")), speed)
                    return self.send(200, wav, "audio/wav", {"x-scribe-marks": json.dumps(marks)})
                if url.path == "/stt":
                    hint = parse_qs(url.query).get("hint", [""])[0][:400]
                    t = time.time()
                    text = engines.stt(self.body(), hint)
                    return self.send(200, {"text": text, "ms": int((time.time() - t) * 1000)})
                self.send(404, {"error": "not found"})
            except Exception as e:  # report, keep serving
                self.send(500, {"error": str(e)})

    return Handler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--setup", action="store_true", help="download the models and exit")
    ap.add_argument("--port", type=int, default=int(os.environ.get("SCRIBE_VOICE_PORT", 8142)))
    args = ap.parse_args()
    if args.setup:
        return setup()
    if not (MODELS / KOKORO_FILES[0]).exists():
        sys.exit("Models missing. Run: python voice/service.py --setup")
    engines = Engines()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(engines))
    print(f"Voice service on 127.0.0.1:{args.port} (Kokoro, Whisper {WHISPER})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
