// Runs the Python tests for when the natural voice loads and unloads (tests/voice_lifecycle_test.py),
// so `npm test` covers them. Uses the voice environment's Python, else python on the PATH; skipped
// when neither exists (the voice service is optional).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const venv = path.join(root, "voice", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const python = fs.existsSync(venv) ? venv : ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);

test("natural voice loads on demand and unloads when idle (Python)", { skip: !python && "no Python" }, () => {
  const r = spawnSync(python, [path.join(root, "tests", "voice_lifecycle_test.py")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});
