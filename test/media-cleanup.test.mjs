import { test } from "node:test";
import { spawn } from "node:child_process";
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
  const cleanup = src.slice(src.indexOf("async function cleanup()"), src.indexOf("guardWork(work, cleanup)"));
  assert.match(cleanup, /cleanWork\(work, \{ debug: DEBUG \}\)/);
  assert.doesNotMatch(cleanup, /if \(!DEBUG\) rmSync/);
  assert.match(src, /copyFileSync\(token, tokenCopyOf\(work\)\)/);
  assert.match(src, /\nguardWork\(work, cleanup\);/);
  assert.doesNotMatch(src, /process\.on\("SIG/, "signals go through guardWork only");
});

// A real process per way of ending: it guards a work folder holding a token copy, then is killed, hangs up,
// throws, or just exits. `cleanup` here removes nothing itself, so the folder shows what guardWork did.
const WORK_DIR = new URL("../tools/media/work-dir.mjs", import.meta.url).href;
function endsWith(how) {
  const w = work();
  const src = `
    import { cleanWork, guardWork } from ${JSON.stringify(WORK_DIR)};
    const w = ${JSON.stringify(w)};
    guardWork(w, async () => { await new Promise((r) => setTimeout(r, 20)); ${how === "exit" ? "" : "cleanWork(w, { debug: true });"} });
    setInterval(() => {}, 1000);
    ${how === "throw" ? "setTimeout(() => { throw new Error('boom (expected in this test)'); }, 10);" : ""}
    ${how === "exit" ? "setTimeout(() => process.exit(3), 10);" : ""}
    console.log("ready");`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", src], { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`${how}: the child did not end within 5 s`)); }, 5000);
    child.stdout.once("data", () => { if (how.startsWith("SIG")) child.kill(how); });
    child.once("error", reject);
    child.once("exit", (code, signal) => { clearTimeout(timer); resolve({ w, code, signal }); });
  });
}

test("media script: the token copy is gone however the script ends (kill, closed terminal, Ctrl-C, uncaught error, plain exit)", { skip: process.platform === "win32" && "a kill cannot be caught on native Windows" }, async () => {
  for (const [how, code] of [["SIGTERM", 143], ["SIGHUP", 129], ["SIGINT", 130], ["throw", 1], ["exit", 3]]) {
    const r = await endsWith(how);
    try {
      assert.equal(r.code, code, `${how}: exit code (signal ${r.signal})`);
      assert.equal(existsSync(tokenCopyOf(r.w)), false, `${how}: token copy gone`);
      assert.equal(existsSync(join(r.w, "frames", "f00000.png")), true, `${how}: the rest of the folder is cleanup's business`);
    } finally { rmSync(r.w, { recursive: true, force: true }); }
  }
});
