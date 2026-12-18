"""Scribe's natural voices: Chatterbox on the graphics card, copying a voice from a short clip.

Runs in its own environment (voice/chatterbox/.venv: PyTorch for the graphics card, chatterbox-tts),
because it needs a different PyTorch from Kokoro's. The voice service (voice/service.py) starts it
and forwards Chatterbox voices to it; it is never reached from outside this computer.

    voice/chatterbox/.venv/Scripts/python voice/chatterbox_service.py     serve on 127.0.0.1:8145

Endpoints:
    GET  /health
    POST /speak  {"text", "ref": path to a voice clip, "exaggeration"} -> 16-bit mono PCM, 24 kHz
"""
import argparse
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
# Once the model is downloaded (the first run), load it without asking the internet for updates.
_hub = os.path.join(os.environ.get("HF_HOME", os.path.join(os.path.expanduser("~"), ".cache", "huggingface")), "hub")
if os.path.isdir(os.path.join(_hub, "models--ResembleAI--chatterbox")):
    os.environ.setdefault("HF_HUB_OFFLINE", "1")


class Engine:
    def __init__(self):
        import torch
        from chatterbox.tts import ChatterboxTTS
        device = "cuda" if torch.cuda.is_available() else "cpu"
        self.model = ChatterboxTTS.from_pretrained(device=device)
        self.lock = threading.Lock()
        self.ref = None
        self.device = device

    def busy(self):
        """True when the graphics card is nearly full (another program's model), which makes
        Chatterbox spill into system memory and run many times slower than the reading."""
        if self.device != "cuda":
            return False
        import torch
        free, _ = torch.cuda.mem_get_info()
        return free < 600 * 1024 * 1024

    def speak(self, text, ref, exaggeration=0.4):
        import numpy as np
        with self.lock:
            # Reading a clip is the slow part of a new voice, so it is kept while the voice stays the same.
            if ref != self.ref:
                self.model.prepare_conditionals(ref, exaggeration=exaggeration)
                self.ref = ref
            wav = self.model.generate(text, exaggeration=exaggeration, cfg_weight=0.5)
        a = wav.squeeze().cpu().numpy().astype(np.float32)
        peak = float(np.abs(a).max()) if len(a) else 0
        if peak > 0.95:
            a = a / peak * 0.95
        return (a * 32767).astype("<i2").tobytes(), self.model.sr


def make_handler(engine):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def send(self, code, body, ctype="application/json", headers=None):
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/health":
                return self.send(200, {"ok": True, "device": engine.device})
            self.send(404, {"error": "not found"})

        def do_POST(self):
            if self.path != "/speak":
                return self.send(404, {"error": "not found"})
            try:
                req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                text = str(req.get("text", "")).strip()
                ref = str(req.get("ref", ""))
                if not text or not os.path.isfile(ref):
                    return self.send(400, {"error": "text and a voice clip are needed"})
                if engine.busy():
                    return self.send(503, {"error": "the graphics card is full"})
                ex = min(1.0, max(0.25, float(req.get("exaggeration") or 0.4)))
                pcm, rate = engine.speak(text, ref, ex)
                self.send(200, pcm, "application/octet-stream", {"X-Rate": str(rate)})
            except Exception as e:
                self.send(500, {"error": str(e)})

    return Handler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=int(os.environ.get("SCRIBE_CHATTERBOX_PORT", 8145)))
    args = ap.parse_args()
    engine = Engine()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(engine))
    print(f"Chatterbox voices on 127.0.0.1:{args.port} ({engine.device})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
