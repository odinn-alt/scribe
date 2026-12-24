// Settings come from the environment or an ignored .env file in the repo root.
// See .env.example for every setting and its default.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadEnvFile(path.join(ROOT, ".env"));

// Command-line flags win over .env: --library <path>, --port <n>.
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

const env = process.env;
export const config = {
  port: Number(flag("port") || env.SCRIBE_PORT || 8140),
  host: env.SCRIBE_HOST || "127.0.0.1",
  // Optional second listener over HTTPS, for the phone away from home (through the home VPN).
  // Off unless all three are set. The certificate must be trusted by the phone.
  https: { port: Number(env.SCRIBE_HTTPS_PORT || 0), host: env.SCRIBE_HTTPS_HOST || "0.0.0.0",
    cert: env.SCRIBE_CERT || "", key: env.SCRIBE_KEY || "" },
  library: path.resolve(ROOT, flag("library") || env.SCRIBE_LIBRARY || "../scribe-library"),
  texts: path.resolve(ROOT, env.SCRIBE_TEXTS || "texts/build"),
  // Look up sources before every answer (slower by a few seconds, far fewer made-up facts).
  lookupFirst: (env.SCRIBE_LOOKUP_FIRST || "on") !== "off",
  // Reads text out of PDFs when adding a book (Poppler's pdftotext; Git for Windows includes one).
  // Audiobook mode: where your audiobooks are (a folder, or a folder on another machine over ssh),
  // and where copies are kept while you listen. Off unless SCRIBE_AUDIOBOOKS_DIR is set.
  audiobooks: { dir: env.SCRIBE_AUDIOBOOKS_DIR || "", ssh: env.SCRIBE_AUDIOBOOKS_SSH || "", key: env.SCRIBE_AUDIOBOOKS_KEY || "",
    cache: path.resolve(ROOT, env.SCRIBE_AUDIO_CACHE || "../scribe-audio"), device: env.SCRIBE_TRANSCRIBE_DEVICE || "cpu" },
  ffmpeg: env.SCRIBE_FFMPEG || ["C:/ffmpeg/bin/ffmpeg.exe"].find((f) => fs.existsSync(f)) || "ffmpeg",
  pdftotext: env.SCRIBE_PDFTOTEXT || ["C:/Program Files/Git/mingw64/bin/pdftotext.exe"].find((f) => fs.existsSync(f)) || "pdftotext",
  // Kokoro (reading voice) and Whisper (listening) on this computer; see voice/service.py.
  voice: {
    mode: env.SCRIBE_VOICE || "on", // "on" starts voice/service.py on the first voice request; "always" with the server; "off" uses the phone's own voice
    url: env.SCRIBE_VOICE_URL || `http://127.0.0.1:${env.SCRIBE_VOICE_PORT || 8142}`,
  },
  // Study guides: a large local model, run only while nobody is listening (see guideJobs).
  study: { model: env.SCRIBE_STUDY_MODEL || "qwen3.8:27b", quietMin: Number(env.SCRIBE_GUIDE_QUIET_MIN || 3) },
  ai: {
    // "ollama" (a model on this computer, free, the default), "anthropic" (Claude, paid per use),
    // "gemini", or "openai" (any OpenAI-compatible endpoint).
    provider: env.SCRIBE_AI_PROVIDER || "ollama",
    url: env.SCRIBE_AI_URL || "http://localhost:11434",
    model: env.SCRIBE_AI_MODEL || ({ gemini: "gemini-flash-latest", anthropic: "claude-opus-5-5" }[env.SCRIBE_AI_PROVIDER] ?? "gemma4:12b"),
    key: env.SCRIBE_AI_KEY || (env.SCRIBE_AI_PROVIDER === "anthropic" ? env.ANTHROPIC_API_KEY || "" : ""),
  },
  // The model on this computer: the default, and what answers if a paid provider fails (no
  // internet, an expired key).
  local: {
    provider: "ollama",
    url: env.SCRIBE_LOCAL_URL || (env.SCRIBE_AI_PROVIDER && env.SCRIBE_AI_PROVIDER !== "ollama" ? "http://localhost:11434" : env.SCRIBE_AI_URL || "http://localhost:11434"),
    model: env.SCRIBE_LOCAL_MODEL || (!env.SCRIBE_AI_PROVIDER || env.SCRIBE_AI_PROVIDER === "ollama" ? env.SCRIBE_AI_MODEL || "gemma4:12b" : "gemma4:12b"),
    key: "",
  },
  // "Let's go deeper": a stronger model for longer discussion. With Claude answering, the same
  // model thinks harder. Otherwise Gemini's free tier; without a key Scribe says so and answers
  // with the quick model.
  deep: {
    provider: env.SCRIBE_DEEP_PROVIDER || (env.SCRIBE_AI_PROVIDER === "anthropic" ? "anthropic" : "gemini"),
    url: env.SCRIBE_DEEP_URL || env.SCRIBE_AI_URL || "http://localhost:11434",
    model: env.SCRIBE_DEEP_MODEL || ({ gemini: "gemini-flash-latest", anthropic: env.SCRIBE_AI_MODEL || "claude-opus-5-5" }[env.SCRIBE_DEEP_PROVIDER || (env.SCRIBE_AI_PROVIDER === "anthropic" ? "anthropic" : "gemini")] ?? "qwen3.6:35b-a3b"),
    key: env.SCRIBE_DEEP_KEY || ((env.SCRIBE_DEEP_PROVIDER || env.SCRIBE_AI_PROVIDER) === "anthropic" ? env.SCRIBE_AI_KEY || env.ANTHROPIC_API_KEY || "" : ""),
  },
};
// Gemini needs a key. Claude can also use an `ant auth login` sign-in, so it counts as ready.
export const deepReady = (c = config) => c.deep.provider !== "gemini" || Boolean(c.deep.key);
