// Sorts what the listener said. Commands are handled on the phone with no AI call;
// everything else is a question or a thought for the companion.
// Pure functions: also loaded by the tests in Node.

const COMMANDS = [
  ["continue", /^(ok(ay)?[, ]+)?(continue|keep (going|reading)|go on|read on|carry on|resume|let'?s (keep going|continue|go on)|go ahead|that'?s (all|it)|(ok(ay)?[, ]+)?read)\b/],
  ["back", /\b(go back|back up|previous verse|last verse|(read|go) (that|the) (last|previous) (one|verse) again)\b/],
  ["repeat", /\b(repeat( that)?|say that again|read that again|again please|one more time)\b/],
  ["where", /\b(where are we|where am i|what (verse|chapter|book) (is this|are we on))\b/],
  ["nextChapter", /\b(next chapter|skip (this|the) chapter)\b/],
  ["stopSession", /^(stop (reading|scribe|the session)|end (the )?session|that'?s enough for (today|now)|i'?m done( for (today|now))?)\b/],
  ["deep", /^((ok(ay)?|so|well|hmm)[, ]+)?(let'?s |can we |i want to |i'?d like to )?(go (a bit |much )?deeper|dig (in|into (this|that|it)|deeper)|get into (this|that|it)( more)?|think (this|that|it) through|talk (this|that|it) through|unpack (this|that|it)|discuss (this|that|it)( more| further)?|deep dive)\b/],
  ["pause", /^((let'?s )?pause( here)?|hold on|wait|hang on|stop( here)?|one (sec|second|moment)|hold up)\b[.!]?$/],
];

export function normalize(text) {
  return String(text || "").toLowerCase().replace(/[“”"]/g, "").replace(/\s+/g, " ").trim();
}

// Returns { kind: "continue" | "back" | ... | "pause" | "talk", text }.
export function classify(text) {
  const t = normalize(text);
  if (!t) return { kind: "empty", text: t };
  // Only short phrases count as commands; a long sentence that contains "go back" is a question.
  if (t.split(" ").length <= 8) {
    for (const [kind, re] of COMMANDS) if (re.test(t)) return { kind, text: t };
  }
  const bare = t.replace(/[.!?,]+/g, "").trim(), words = bare.split(" ");
  // A reaction ("interesting", "wow"): no AI call, it is not a question.
  if (words.length <= 4 && !t.includes("?") && REMARK.test(bare)) return { kind: "remark", text: t };
  // Two or three words with no question in them: usually a stray phrase from the room.
  if (words.length <= 3 && !t.includes("?") && !QUESTION.test(bare)) return { kind: "fragment", text: t };
  return { kind: "talk", text: t };
}
const REMARK = /^((that'?s|it'?s|so) )?(oh|ooh|wow|whoa|huh|hmm+|mm+|ah+|aha|interesting|cool|nice|neat|amazing|incredible|beautiful|fascinating|got it|i see|ok(ay)?|right|true|makes sense|that makes sense|good|great|thanks|thank you|fair enough|crazy|wild|no way|really)( (that'?s|it'?s)? ?(interesting|cool|wild|crazy|amazing|beautiful|good|great|neat|fascinating))?$/;
const QUESTION = /^(who|what|why|how|when|where|which|whose|is|are|was|were|do|does|did|can|could|would|should|will|tell|explain)\b/

// True when what was heard sounds like the listener has not finished the thought: it trails off
// ("Can you take..."), or ends on a word a sentence cannot end on ("so if all of them died and").
const TRAILING = /\b(and|but|or|so|because|if|that|the|a|an|of|to|in|on|for|with|about|like|is|are|was|were|then|than|which|who|when|where|whether|um|uh|er|mean|kind of|sort of)$/;
export function unfinished(text) {
  const raw = String(text || "").trim();
  if (!raw) return false;
  if (/(\.\.\.|…|-|,)\s*$/.test(raw)) return true;
  if (/[.?!]\s*$/.test(raw) && !/\b(um|uh)[.?!]\s*$/i.test(raw)) return false;
  return TRAILING.test(normalize(raw).replace(/[.!?,]+$/g, ""));
}

// True when what the microphone heard is mostly the words being read out (speaker echo),
// so the reader does not stop itself. Earbuds make this rare; laptop speakers do not.
export function isEcho(heard, spoken) {
  const words = normalize(heard).replace(/[^a-z0-9' ]/g, "").split(" ").filter(Boolean);
  if (!words.length) return true;
  const source = new Set(normalize(spoken).replace(/[^a-z0-9' ]/g, "").split(" "));
  const hits = words.filter((w) => source.has(w)).length;
  return words.length >= 2 && hits / words.length >= 0.75;
}

// An answer to "ready to keep going?": "yes", "no", or null when it is something else.
export function reply(text) {
  const t = normalize(text).replace(/[.!?,]+$/g, "");
  if (t.split(" ").length > 6) return null;
  if (/^(yes|yeah|yep|yup|ya|sure|ok(ay)?|alright|all right|ready|please|let'?s (go|do it|keep going)|go (for it|ahead)|sounds good|absolutely|definitely|of course|i'?m ready)\b/.test(t)) return "yes";
  if (/^(no|nope|nah|not yet|not quite|wait|hold on|hang on|one more|give me a (sec|second|minute))\b/.test(t)) return "no";
  return null;
}
