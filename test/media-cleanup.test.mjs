import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanWork, homeOf, tokenCopyOf } from "../tools/media/work-dir.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));

function work() {
  const w = mkdtempSync(join(tmpdir(), "wp-media-test-"));
  mkdirSync(homeOf(w), { recursive: true });
  mkdirSync(join(w, "frames"));
  writeFileSync(tokenCopyOf(w), "not-a-real-token");
  writeFileSync(join(w, "frames", "f00000.png"), "");
  return w;
}

test("media cleanup: the copied emulator console token is removed also with --debug; the frames stay", () => {
  const w = work();
  try {
    cleanWork(w, { debug: true });
    assert.equal(existsSync(tokenCopyOf(w)), false, "token copy gone");
    assert.equal(existsSync(join(w, "frames", "f00000.png")), true, "--debug keeps the frames");
  } finally { rmSync(w, { recursive: true, force: true }); }
  const w2 = work();
  cleanWork(w2);
  assert.equal(existsSync(w2), false, "without --debug the whole folder goes");
});

test("the media script cleans up through cleanWork and copies the token only to tokenCopyOf", () => {
  const src = readFileSync(join(REPO, "tools/media/record-gif.mjs"), "utf8");
  const cleanup = src.slice(src.indexOf("async function cleanup()"), src.indexOf("process.on(\"SIGINT\""));
  assert.match(cleanup, /cleanWork\(work, \{ debug: DEBUG \}\)/);
  assert.doesNotMatch(cleanup, /if \(!DEBUG\) rmSync/);
  assert.match(src, /copyFileSync\(token, tokenCopyOf\(work\)\)/);
});
