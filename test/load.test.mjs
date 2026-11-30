import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("activate() registers one tile titled Android emulator", async () => {
  const { activate } = await import(pathToFileURL(join(REPO, "host.mjs")).href);
  const tiles = [];
  activate({ tile: (d) => { tiles.push(d); return () => {}; }, settings: () => ({}), setStatus: () => {}, dataDir: "/nonexistent" });
  assert.equal(tiles.length, 1);
  assert.equal(tiles[0].title, "Android emulator");
  assert.equal(typeof tiles[0].read, "function");
});
