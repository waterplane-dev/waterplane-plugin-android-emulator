import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const CONTRACT = "../usmc/packages/shared/dist/plugin.js";

test("waterplane-plugin.json validates against the real plugin contract", async (t) => {
  let mod;
  try { mod = await import(pathToFileURL(CONTRACT).href); } catch (err) { t.skip(`usmc's built shared package is not available: ${err.message}`); return; }
  const manifest = JSON.parse(readFileSync(join(REPO, "waterplane-plugin.json"), "utf8"));
  assert.deepEqual(mod.manifestProblems(manifest), []);
  assert.equal(mod.pluginApiProblem(manifest.apiVersion), null);
});

test("apiVersion stays 2.13 so the plugin still loads on a 2.13 host (a 2.14 one adds the choice row)", () => {
  // The loader refuses a newer minor than the host's; `choose`/`choices` are optional, and a 2.13 host ignores them.
  const manifest = JSON.parse(readFileSync(join(REPO, "waterplane-plugin.json"), "utf8"));
  assert.equal(manifest.apiVersion, "2.13");
});

test("activate() registers one tile titled Android emulator, with choose() keeping the pick in its own folder", async () => {
  const { activate } = await import(pathToFileURL(join(REPO, "host.mjs")).href);
  const dataDir = mkdtempSync(join(tmpdir(), "emu-load-"));
  try {
    const tiles = [];
    activate({ tile: (d) => { tiles.push(d); return () => {}; }, settings: () => ({}), setStatus: () => {}, dataDir });
    assert.equal(tiles.length, 1);
    assert.equal(tiles[0].title, "Android emulator");
    assert.equal(typeof tiles[0].read, "function");
    await tiles[0].choose("emulator-5556");
    assert.deepEqual(JSON.parse(readFileSync(join(dataDir, "chosen.json"), "utf8")), { serial: "emulator-5556" });
    await assert.rejects(tiles[0].choose("R5CT1234"), /is not an emulator/);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});
