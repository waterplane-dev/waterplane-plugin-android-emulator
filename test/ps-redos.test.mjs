import { test } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";

// A process whose command line is nothing but spaces (any local account can start one; `ps -ax` lists it)
// must not stall the host: both ps parsers stay linear. The parse runs in a worker so a regression fails
// this test after a few seconds instead of freezing `npm test` for minutes.
const PS = new URL("../ps.mjs", import.meta.url).href;
const SRC = `
  const { parentPort } = require("node:worker_threads");
  import(${JSON.stringify(PS)}).then(({ parsePs, parsePrograms }) => {
    const pad = " ".repeat(1_000_000);
    let t = performance.now();
    const rows = parsePs("123 1 00:01 " + pad + "\\n456 1 00:02 adb -s emulator-5554 shell" + pad);
    const ps = performance.now() - t;
    t = performance.now();
    const progs = parsePrograms("123 " + pad + "\\n456 /usr/bin/adb" + pad);
    const programs = performance.now() - t;
    parentPort.postMessage({ ps, programs, rows, progs: [...progs] });
  });`;

test("parsePs and parsePrograms: a 1 MB whitespace-only command line parses in well under a second", async () => {
  const w = new Worker(SRC, { eval: true });
  let timer;
  try {
    const r = await Promise.race([
      new Promise((res, rej) => { w.once("message", res); w.once("error", rej); }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("parsing did not finish within 5 s (quadratic regex?)")), 5000); }),
    ]);
    assert.ok(r.ps < 300, `parsePs took ${r.ps.toFixed(0)} ms`);
    assert.ok(r.programs < 300, `parsePrograms took ${r.programs.toFixed(0)} ms`);
    // The blank-command line is dropped, the real one kept without its trailing spaces.
    assert.deepEqual(r.rows, [{ pid: 456, ppid: 1, etime: "00:02", cmd: "adb -s emulator-5554 shell" }]);
    assert.deepEqual(r.progs, [[456, "/usr/bin/adb"]]);
  } finally {
    clearTimeout(timer);
    await w.terminate();
  }
});
