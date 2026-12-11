"""Writes out an audiobook as timed text, so Scribe can follow it, find chapters and answer about it.

    voice/.venv/Scripts/python.exe voice/transcribe.py <audio file> <out.json> [--model small.en] [--device cpu] [--ffmpeg ffmpeg]

Output: {"duration": seconds, "segments": [{"s": start, "e": end, "t": text}, ...]}.
Prints "progress 0.42" lines as it goes (the server shows them on the shelf). Runs on this computer
only; nothing is uploaded. Uses the Whisper model already downloaded for listening (voice/models).
ffmpeg decodes the audio in 20-minute pieces, so even a 30-hour book needs little memory.
About ten times faster than real time on a desktop CPU: an hour for a 10-hour book.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

MODELS = Path(__file__).parent / "models"
RATE = 16000
PIECE = 20 * 60  # seconds


def duration_of(ffmpeg, audio):
    probe = str(Path(ffmpeg).with_name("ffprobe" + Path(ffmpeg).suffix)) if Path(ffmpeg).parent != Path(".") else "ffprobe"
    out = subprocess.run([probe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", audio],
                         capture_output=True, text=True, check=True).stdout
    return float(out.strip())


def piece(ffmpeg, audio, start, length):
    raw = subprocess.run([ffmpeg, "-v", "error", "-ss", str(start), "-t", str(length), "-i", audio, "-vn", "-ac", "1",
                          "-ar", str(RATE), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def main():
    args = sys.argv[1:]
    if len(args) < 2:
        sys.exit(__doc__)
    audio, out = args[0], Path(args[1])
    opt = lambda name, default: args[args.index(f"--{name}") + 1] if f"--{name}" in args else default
    model_name, device, ffmpeg = opt("model", "small.en"), opt("device", "cpu"), opt("ffmpeg", "ffmpeg")

    from faster_whisper import WhisperModel

    # Plain (not batched) decoding keeps sentence-sized pieces, so short spoken headings
    # ("Chapter Six.") stand on their own; a lenient voice filter keeps speech read over music.
    model = WhisperModel(model_name, device=device, compute_type="int8" if device == "cpu" else "float16",
                         download_root=str(MODELS / "whisper"), cpu_threads=0)
    duration = duration_of(ffmpeg, audio)
    found = []
    start = 0.0
    while start < duration:
        samples = piece(ffmpeg, audio, start, PIECE)
        if len(samples):
            segments, _ = model.transcribe(samples, language="en", vad_filter=True, condition_on_previous_text=False,
                                           vad_parameters=dict(threshold=0.2, min_silence_duration_ms=500, speech_pad_ms=400))
            for seg in segments:
                text = seg.text.strip()
                if text:
                    found.append({"s": round(start + seg.start, 2), "e": round(start + seg.end, 2), "t": text})
                print(f"progress {min(1.0, (start + seg.end) / duration):.3f}", flush=True)
        start += PIECE
    tmp = out.with_suffix(".tmp")
    tmp.write_text(json.dumps({"duration": duration, "segments": found}), encoding="utf-8")
    tmp.replace(out)
    print("done", flush=True)


if __name__ == "__main__":
    main()
