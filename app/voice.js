// Voices and listening from the PC: Kokoro speaks, Whisper hears (see voice/service.py).

export async function pcVoices() {
  const r = await fetch("api/voice/voices");
  if (!r.ok) throw new Error(`voice service ${r.status}`);
  return r.json();
}

// Plays Kokoro audio in order. Each item's audio is requested the moment it is queued,
// so the next passage is ready before the current one ends.
export class PcSpeaker {
  constructor() {
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.queue = [];
    this.current = null;
    this.held = false;
    this.audio.onended = () => this.ended(true);
    this.audio.onerror = () => { if (this.current?.objectUrl) this.ended(false); };
    this.audio.ontimeupdate = () => {
      const c = this.current;
      if (c?.marks) c.ontime?.(this.audio.currentTime * 1000, c.marks);
    };
  }

  get busy() { return Boolean(this.current) || this.queue.length > 0; }

  // payload: { text } or { segments: [{ text, pause }] }. The reply carries timing marks
  // ([start, end] in ms per segment) so the page can follow the reading exactly.
  enqueue(payload, { voice, speed }, callbacks = {}) {
    const item = { ...callbacks };
    item.url = fetch("api/voice/tts", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payload, voice, speed }),
    }).then((r) => {
      if (!r.ok) throw new Error(`tts ${r.status}`);
      try { item.marks = JSON.parse(r.headers.get("x-scribe-marks") || "[]"); } catch { item.marks = []; }
      return r.blob();
    })
      .then((b) => URL.createObjectURL(b));
    item.url.catch(() => {});
    this.queue.push(item);
    if (!this.current) this.next();
  }

  async next() {
    const item = this.queue.shift();
    if (!item) return;
    this.current = item;
    let url;
    try { url = await item.url; } catch {
      if (this.current === item) { this.current = null; item.onend?.(false); if (!this.current) this.next(); }
      return;
    }
    if (this.current !== item) return URL.revokeObjectURL(url); // stopped while it was loading
    item.objectUrl = url;
    this.audio.src = url;
    if (this.held) return; // paused while loading; resume() plays it
    try { await this.audio.play(); } catch { return this.ended(false); }
    item.onstart?.();
    item.started = true;
  }

  ended(ok) {
    const item = this.current;
    if (!item) return;
    URL.revokeObjectURL(item.objectUrl);
    this.current = null;
    item.onend?.(ok);
    if (!this.current) this.next();
  }

  stop() {
    const items = [this.current, ...this.queue].filter(Boolean);
    this.queue = [];
    this.current = null;
    this.held = false;
    this.audio.pause();
    for (const i of items) i.url.then((u) => URL.revokeObjectURL(u)).catch(() => {});
  }

  // Hold without losing the place: used when the listener might be speaking.
  hold() { this.held = true; this.audio.pause(); }
  resume() {
    if (!this.held) return;
    this.held = false;
    const c = this.current;
    if (c?.objectUrl) this.audio.play().then(() => { if (!c.started) { c.started = true; c.onstart?.(); } }).catch(() => {});
  }
}

// Listens all the time and cuts the microphone into utterances by loudness. The noise floor
// adapts, so a steady treadmill hum does not count as speech.
export class Listener {
  // endMs: how long a quiet spell has to be before the speaker counts as finished. People pause
  // mid-sentence to think, so this is longer than a gap between words.
  constructor({ onSpeechStart, onUtterance, onLevel }, { endMs = 1300, deviceId = "" } = {}) {
    Object.assign(this, { onSpeechStart, onUtterance, onLevel, endMs, deviceId });
    this.active = false;
  }

  async start() {
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: this.deviceId ? { ...audio, deviceId: { exact: this.deviceId } } : audio });
    } catch (e) {
      if (!this.deviceId || e.name === "NotAllowedError") throw e;
      this.stream = await navigator.mediaDevices.getUserMedia({ audio }); // that microphone is gone (earbuds put away)
    }
    this.micName = this.stream.getAudioTracks()[0]?.label || "";
    this.ctx = new AudioContext();
    if (this.ctx.state === "suspended") await this.ctx.resume().catch(() => {});
    const src = this.ctx.createMediaStreamSource(this.stream);
    const proc = this.ctx.createScriptProcessor(2048, 1, 1);
    this.frameMs = (2048 / this.ctx.sampleRate) * 1000;
    this.noise = 0.004;
    this.loud = 0;        // consecutive loud frames
    this.quiet = 0;       // ms of quiet inside an utterance
    this.pre = [];        // a little audio from before speech started
    this.buf = [];
    proc.onaudioprocess = (e) => {
      e.outputBuffer.getChannelData(0).fill(0);
      this.frame(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    src.connect(proc);
    proc.connect(this.ctx.destination);
    this.proc = proc;
  }

  frame(x) {
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / x.length);
    const threshold = Math.max(0.012, this.noise * 3.5);
    const loud = rms > threshold;
    this.onLevel?.(rms, threshold);
    if (!this.active) {
      if (!loud) this.noise = this.noise * 0.97 + rms * 0.03;
      this.pre.push(x);
      if (this.pre.length > 8) this.pre.shift();
      this.loud = loud ? this.loud + 1 : 0;
      if (this.loud * this.frameMs >= 180) {
        this.active = true;
        this.quiet = 0;
        this.buf = [...this.pre];
        this.pre = [];
        this.onSpeechStart?.();
      }
      return;
    }
    this.buf.push(x);
    this.quiet = loud ? 0 : this.quiet + this.frameMs;
    const length = this.buf.length * this.frameMs;
    if (this.quiet >= this.endMs || length >= 30000) {
      this.active = false;
      this.loud = 0;
      const pcm = this.to16k(this.buf);
      this.buf = [];
      this.onUtterance?.(pcm);
    }
  }

  // Float audio at the device rate to 16 kHz 16-bit, which is what Whisper wants.
  to16k(frames) {
    const n = frames.reduce((a, f) => a + f.length, 0);
    const all = new Float32Array(n);
    let o = 0;
    for (const f of frames) { all.set(f, o); o += f.length; }
    const ratio = this.ctx.sampleRate / 16000;
    const out = new Int16Array(Math.floor(n / ratio));
    for (let i = 0; i < out.length; i++) {
      const a = Math.floor(i * ratio), b = Math.min(n, Math.floor((i + 1) * ratio));
      let s = 0;
      for (let k = a; k < b; k++) s += all[k];
      const v = s / Math.max(1, b - a);
      out[i] = Math.max(-1, Math.min(1, v)) * 32767;
    }
    return out;
  }

  stop() {
    this.proc?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.active = false;
  }
}

export async function transcribe(pcm, hint) {
  const r = await fetch(`api/voice/stt?hint=${encodeURIComponent(hint || "")}`, {
    method: "POST", headers: { "content-type": "application/octet-stream" }, body: pcm.buffer,
  });
  if (!r.ok) throw new Error(`stt ${r.status}`);
  return (await r.json()).text || "";
}
