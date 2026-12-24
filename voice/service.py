"""Scribe voice service: Kokoro reads aloud, Whisper listens. Runs on this computer only.

    python voice/service.py --setup     download the models into voice/models (about 800 MB)
    python voice/service.py             serve on 127.0.0.1:8142 (the Scribe server starts it for you)

The Scribe server starts it when the app first asks for a voice. It exits by itself after
SCRIBE_VOICE_SERVICE_IDLE_MINUTES (default 10) with no requests, giving its memory back, and the
server starts it again on the next request.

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

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lifecycle import MIN_FREE_MB_DEFAULT, Lifecycle, idle_seconds, room_to_start, service_idle_seconds  # noqa: E402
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


def hum(rate=24000, style="om", seconds=1.3):
    """A soft tone (not a voice) that plays the moment a question is heard, so the wait is not
    dead air: "om" a low hum, "bowl" a singing bowl, "pad" a soft chord. Short, so it never
    holds up the answer queued behind it."""
    import numpy as np
    x = np.arange(int(rate * seconds)) / rate
    if style == "bowl":
        s = sum(a * np.sin(2 * np.pi * 220 * m * x + p) for a, m, p in [(1, 1, 0), (0.5, 2.76, 1), (0.25, 5.4, 2), (0.6, 1.004, 0.5)])
        s = s * np.exp(-x * 1.6)
        attack = 0.03
    elif style == "pad":
        s = sum(a * np.sin(2 * np.pi * f * x) for a, f in [(1, 130.8), (0.6, 196.0), (0.4, 261.6), (0.15, 392.0)])
        attack = 0.45
    else:
        ph = 2 * np.pi * 130.8 * np.cumsum(1 + 0.004 * np.sin(2 * np.pi * 4.5 * x)) / rate
        s = np.sin(ph) + 0.15 * np.sin(2 * ph) + 0.03 * np.sin(3 * ph)
        attack = 0.45
    env = np.ones(len(x))
    a, r = int(rate * attack), int(rate * 0.6)
    env[:a] = (1 - np.cos(np.linspace(0, np.pi, a))) / 2
    env[-r:] = (1 + np.cos(np.linspace(0, np.pi, r))) / 2
    s = s * env
    return (s / np.abs(s).max() * (0.11 if style == "om" else 0.22)).astype(np.float32)

# Two voices mixed into one often sounds warmer and less flat than either alone.
# id: (name, [(voice, weight), ...]); the first voice sets the accent.
BLENDS = {
    "mix_warm": ("Warm (Heart and Bella)", [("af_heart", 0.6), ("af_bella", 0.4)]),
    "mix_story": ("Storyteller (Heart and Emma)", [("af_heart", 0.5), ("bf_emma", 0.5)]),
    "mix_deep": ("Deep (Michael and Fenrir)", [("am_michael", 0.6), ("am_fenrir", 0.4)]),
    "mix_reader": ("Reader (George and Fable)", [("bm_george", 0.5), ("bm_fable", 0.5)]),
}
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


CHATTERBOX_PY = HERE / "chatterbox" / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
CLIPS = HERE / "clips"
CLIP_TYPES = (".wav", ".mp3", ".flac", ".ogg", ".m4a")
# Natural voices built in: made from a Kokoro voice reading a short passage, which Chatterbox copies.
NATURAL = {"cb_george": ("George (natural)", "bm_george")}
STAND_IN_PACE = 0.965  # Chatterbox's George reads about 3.5% slower than Kokoro's
STAND_IN_GAIN = 1.1    # and about 1 dB louder
REF_TEXT = ("There is a road that runs north out of the valley, past the old stone mill and the river where we "
            "used to fish as boys. Walk it slowly in the evening, and you will hear the wind in the pines.")


def stretch(samples, rate, speed):
    """Changes how fast speech plays without changing its pitch, for voices that have no speed
    setting of their own (Chatterbox). Uses ffmpeg's Rubber Band filter, which keeps a voice
    natural, or its plainer atempo filter if Rubber Band is not built in."""
    import shutil
    import subprocess
    import numpy as np
    if abs(speed - 1) < 0.02 or not len(samples):
        return samples
    ffmpeg = os.environ.get("SCRIBE_FFMPEG") or shutil.which("ffmpeg")
    if not ffmpeg:
        return samples
    if stretch.filter is None:
        filters = subprocess.run([ffmpeg, "-hide_banner", "-filters"], capture_output=True, text=True).stdout
        stretch.filter = "rubberband" if " rubberband " in filters else "atempo"
    af = f"rubberband=tempo={speed:.3f}:formant=preserved" if stretch.filter == "rubberband" else f"atempo={speed:.3f}"
    out = subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0",
                          "-af", af, "-f", "f32le", "-ar", str(rate), "-ac", "1", "pipe:1"],
                         input=samples.astype("<f4").tobytes(), capture_output=True, check=True).stdout
    return np.frombuffer(out, "<f4").copy()


stretch.filter = None


class GpuBusy(RuntimeError):
    pass


def gpu_free_mb():
    """Free graphics memory in MB from nvidia-smi, or None if it cannot be read."""
    import subprocess
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5).stdout
        return int(out.split()[0])
    except Exception:
        return None


class Natural:
    """Chatterbox voices: a second service in its own environment (voice/chatterbox_service.py).
    It is started only when a natural voice has to speak (or the app hints that it soon will), and
    stopped again after SCRIBE_VOICE_IDLE_MINUTES (default 5) with nothing spoken, giving its
    memory back; it is never restarted while idle. The rules are in voice/lifecycle.py.
    Each voice is a clip it copies: the built-in ones above, plus any audio file dropped into
    voice/clips/ (its file name is the voice's name)."""

    @staticmethod
    def available():
        return CHATTERBOX_PY.exists() and os.environ.get("SCRIBE_CHATTERBOX", "on") != "off"

    def __init__(self, engines):
        self.engines = engines
        self.url = f"http://127.0.0.1:{os.environ.get('SCRIBE_CHATTERBOX_PORT', 8145)}"
        self.proc = None
        self.start_lock = threading.Lock()
        self.life = Lifecycle(idle_seconds(os.environ))
        try:
            self.need_mb = int(os.environ.get("SCRIBE_CHATTERBOX_MIN_FREE_MB", MIN_FREE_MB_DEFAULT))
        except ValueError:
            self.need_mb = MIN_FREE_MB_DEFAULT
        self.note = ""  # why it is not loaded, for the app
        CLIPS.mkdir(exist_ok=True)
        threading.Thread(target=self.reaper, daemon=True).start()

    def up(self):
        try:
            with urllib.request.urlopen(self.url + "/health", timeout=2) as r:
                return r.status == 200
        except Exception:
            return False

    def ensure(self):
        """Starts Chatterbox if it is not running and waits until it is ready."""
        import subprocess
        with self.start_lock:
            if self.proc is not None and self.proc.poll() is None and self.life.state == "ready" and self.up():
                return True
            if self.proc is None or self.proc.poll() is not None:
                if self.up():  # one started some other way: use it, but it is not ours to stop
                    self.life.ready()
                    return True
                free = gpu_free_mb()
                if not room_to_start(free, self.need_mb):
                    self.note = f"graphics card full ({free} MB free)"
                    raise GpuBusy(self.note)
                self.note = ""
                self.life.loading()
                print("Loading the natural voice (Chatterbox)", flush=True)
                self.proc = subprocess.Popen([str(CHATTERBOX_PY), str(HERE / "chatterbox_service.py")])
            for _ in range(240):
                if self.up():
                    self.life.ready()
                    print(f"Natural voice ready in {self.life.load_seconds} s", flush=True)
                    return True
                if self.proc.poll() is not None:
                    self.life.stopped()
                    return False
                time.sleep(0.5)
            self.stop("did not start in 2 minutes")
            return False

    def warm(self):
        """The app expects to speak soon (play pressed with a natural voice): load in the background."""
        def run():
            self.life.begin()
            try:
                self.ensure()
            except GpuBusy:
                self.slow_until = time.time() + 30  # card full: look again in half a minute
            except Exception:
                pass
            finally:
                self.life.end()
                self.warming = False
        if self.life.state == "off" and not self.warming and time.time() >= self.slow_until:
            self.warming = True
            threading.Thread(target=run, daemon=True).start()
        else:
            self.life.touch()

    warming = False

    def stop(self, why):
        """Stops Chatterbox and its child process, giving its memory back."""
        import subprocess
        with self.start_lock:
            proc, self.proc = self.proc, None
            if proc is not None and proc.poll() is None:
                try:
                    urllib.request.urlopen(urllib.request.Request(self.url + "/quit", data=b"{}"), timeout=3).close()
                except Exception:
                    pass
                try:
                    proc.wait(timeout=10)
                except Exception:
                    # A Windows venv's python.exe runs the real interpreter as a child: stop the tree.
                    if os.name == "nt":
                        subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True)
                    else:
                        proc.kill()
            self.life.stopped()
            print(f"Natural voice unloaded ({why})", flush=True)

    def reaper(self):
        while True:
            time.sleep(10)
            if self.proc is not None and self.proc.poll() is not None:
                self.proc = None
                self.life.stopped()
            if self.proc is not None and self.life.should_unload():
                self.stop(f"idle {round(self.life.idle_for() / 60, 1)} min")

    def status(self):
        return {"state": self.life.state, "idleMinutes": round(self.life.idle_s / 60, 2),
                "loadSeconds": self.life.load_seconds, "note": self.note}

    def voices(self):
        for vid, (name, base) in NATURAL.items():
            yield {"id": vid, "name": name, "accent": "British" if base[0] == "b" else "American",
                   "gender": "female" if base[1] == "f" else "male", "best": True, "natural": True}
        for f in sorted(CLIPS.iterdir()):
            if f.suffix.lower() in CLIP_TYPES and not f.name.startswith("_"):
                yield {"id": "cb_clip_" + f.name, "name": f"{f.stem.replace('_', ' ').replace('-', ' ').title()} (your clip)",
                       "accent": "", "gender": "", "best": True, "natural": True}

    def clip(self, voice):
        """The clip a natural voice copies, made from Kokoro the first time for a built-in one."""
        if voice.startswith("cb_clip_"):
            f = CLIPS / voice[len("cb_clip_"):]
            return str(f) if f.is_file() and f.parent == CLIPS else None
        if voice not in NATURAL:
            return None
        f = CLIPS / f"_{voice[3:]}.wav"
        if not f.exists():
            samples, rate = self.engines.kokoro.create(REF_TEXT, voice=NATURAL[voice][1], speed=0.95,
                                                       lang="en-gb" if NATURAL[voice][1][0] == "b" else "en-us")
            import numpy as np
            pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
            with wave.open(str(f), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(rate)
                w.writeframes(pcm)
        return str(f)

    def stand_in(self, voice):
        """The Kokoro voice that reads for a natural voice while it loads or cannot run: for George,
        Kokoro's George, which a voice-fingerprint comparison (Chatterbox's own voice encoder)
        found closest to Chatterbox's George (0.956 of 1, ahead of every blend tried)."""
        base = NATURAL.get(voice, ("", "af_heart"))[1]
        return base, "en-gb" if base[0] == "b" else "en-us"

    def read_with_stand_in(self, text, voice, speed):
        """Matched to the natural voice's pace (Chatterbox's George is about 3.5% slower) and
        loudness (about 1 dB louder), so the change over is as smooth as possible."""
        base, lang = self.stand_in(voice)
        samples, rate = self.engines.kokoro.create(text, voice=base, speed=max(0.5, speed * STAND_IN_PACE), lang=lang)
        return samples * STAND_IN_GAIN, rate

    slow_until = 0.0

    def speak(self, text, ref):
        """Chatterbox needs the graphics card to itself. If something else is filling it (a big
        model in Ollama), it runs many times slower than the reading, so for the next two minutes
        the reading goes on in Kokoro, then Chatterbox is tried again."""
        import numpy as np
        if time.time() < self.slow_until:
            raise RuntimeError("the graphics card is busy")
        self.life.begin()
        try:
            try:
                ok = self.ensure()
            except GpuBusy:
                self.slow_until = time.time() + 30  # look again in half a minute, not every passage
                raise
            if not ok:
                raise RuntimeError("the Chatterbox service did not start")
            t0 = time.time()
            req = urllib.request.Request(self.url + "/speak", data=json.dumps({"text": text, "ref": ref}).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=120) as r:
                rate = int(r.headers.get("X-Rate", 24000))
                pcm = r.read()
        finally:
            self.life.end()
        samples = np.frombuffer(pcm, "<i2").astype(np.float32) / 32768
        if time.time() - t0 > 1.5 * max(1.0, len(samples) / rate):
            self.slow_until = time.time() + 120
            print("Chatterbox is slower than the reading (graphics card busy?); using Kokoro for two minutes", flush=True)
        return samples, rate


class Engines:
    def __init__(self):
        from kokoro_onnx import Kokoro
        from faster_whisper import WhisperModel
        self.kokoro = Kokoro(str(MODELS / KOKORO_FILES[0]), str(MODELS / KOKORO_FILES[1]))
        self.whisper = WhisperModel(WHISPER, device="cpu", compute_type="int8", download_root=str(MODELS / "whisper"))
        self.tts_lock = threading.Lock()
        self.stt_lock = threading.Lock()
        self.voice_ids = [v for v in self.kokoro.get_voices() if v[:2] in ("af", "am", "bf", "bm")]
        self.blends = {}
        for bid, (_, parts) in BLENDS.items():
            if all(v in self.voice_ids for v, _ in parts):
                self.blends[bid] = sum(self.kokoro.get_voice_style(v) * w for v, w in parts)
        self.natural = Natural(self) if Natural.available() else None

    def voices(self):
        out = list(self.natural.voices()) if self.natural else []
        for bid in self.blends:
            name, parts = BLENDS[bid]
            first = parts[0][0]
            out.append({"id": bid, "name": name, "accent": "American" if first[0] == "a" else "British",
                        "gender": "female" if first[1] == "f" else "male", "best": True, "blend": True})
        for v in self.voice_ids:
            out.append({
                "id": v,
                "name": v[3:].replace("_", " ").title(),
                "accent": "American" if v[0] == "a" else "British",
                "gender": "female" if v[1] == "f" else "male",
                "best": v in BEST,
            })
        order = [v["id"] for v in out if v.get("natural")] + list(self.blends) + list(BEST)
        out.sort(key=lambda x: (not x["best"], order.index(x["id"]) if x["id"] in order else 99, x["accent"], x["name"]))
        return out

    def tts(self, segments, voice, speed):
        """Speaks each segment, trims the voice's own silence at both ends, then adds the
        exact pause asked for, so the narrator's timing is the narration plan's, not chance."""
        import numpy as np
        ref = None
        if voice.startswith("cb_") and self.natural:
            ref = self.natural.clip(voice)
        natural_ready = False
        if ref:
            lang = None
            # Cold start: Chatterbox takes about 11 s to load and 9 s more for the first passage.
            # Rather than wait, start loading it and read this request in the stand-in; whichever
            # passage is asked for after it is ready is read by Chatterbox. One whole request
            # (a passage, or a sentence of an answer) is always in one voice.
            natural_ready = self.natural.life.state == "ready"
            if not natural_ready and any(str(s.get("text", "")).strip() not in ("", "[hum]") for s in segments):
                self.natural.warm()
        elif voice in self.blends:
            lang = "en-gb" if BLENDS[voice][1][0][0][0] == "b" else "en-us"
            voice = self.blends[voice]
        else:
            if voice not in self.voice_ids:
                voice = "af_heart"
            lang = "en-gb" if voice[0] == "b" else "en-us"
        rate = 24000
        parts, marks, pos = [], [], 0
        with self.tts_lock:
            for seg in segments:
                text = str(seg.get("text", "")).strip()
                pause = max(0, min(5000, int(seg.get("pause") or 0)))
                if text == "[hum]":
                    samples = hum(rate, os.environ.get("SCRIBE_HUM", "om"))
                elif text and ref and not natural_ready:
                    # Still loading (or the card is full): read now in the stand-in, don't wait.
                    samples, rate = self.natural.read_with_stand_in(respell(text), voice, speed)
                    samples = trim(samples, rate)
                elif text and ref:
                    try:
                        samples, rate = self.natural.speak(respell(text), ref)
                        samples = stretch(samples, rate, speed)
                    except Exception as e:
                        # Keep reading in a Kokoro voice rather than going silent.
                        print(f"Chatterbox failed ({e}); reading this part with Kokoro", flush=True)
                        samples, rate = self.natural.read_with_stand_in(respell(text), voice, speed)
                    samples = trim(samples, rate)
                elif text:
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


def make_handler(engines, life=None):
    life = life or Lifecycle()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def handle_one_request(self):
            # Every request but the server's own health check counts as use and holds off the idle exit.
            self._counted = False
            try:
                super().handle_one_request()
            finally:
                if self._counted:
                    life.end()

        def parse_request(self):
            ok = super().parse_request()
            if ok and urlparse(self.path).path != "/health":
                life.begin()
                self._counted = True
            return ok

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
            if path == "/natural":
                return self.send(200, engines.natural.status() if engines.natural else {"state": "unavailable"})
            self.send(404, {"error": "not found"})

        def do_POST(self):
            url = urlparse(self.path)
            try:
                if url.path == "/natural/warm":
                    self.body()
                    if engines.natural:
                        engines.natural.warm()
                    return self.send(200, engines.natural.status() if engines.natural else {"state": "unavailable"})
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
    t0 = time.time()
    engines = Engines()
    life = Lifecycle(service_idle_seconds(os.environ) or 0)
    life.ready()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(engines, life))
    print(f"Voice service on 127.0.0.1:{args.port} (Kokoro, Whisper {WHISPER}), ready in {time.time() - t0:.1f} s", flush=True)
    if service_idle_seconds(os.environ):
        threading.Thread(target=exit_when_idle, args=(engines, life), daemon=True).start()
    server.serve_forever()


def exit_when_idle(engines, life):
    """Exits the whole service after the idle time with no requests, so Kokoro and Whisper give
    their memory back (freeing them inside a running Python does not reliably return it). The
    Scribe server starts the service again on the next request."""
    while True:
        time.sleep(10)
        natural_busy = engines.natural is not None and engines.natural.life.state != "off"
        if life.should_unload() and not natural_busy:
            print(f"Voice service idle {round(life.idle_for() / 60, 1)} min; exiting to free memory", flush=True)
            os._exit(0)


if __name__ == "__main__":
    main()
