import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findWaterplane } from "../tools/waterplane-repo.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
// waterplane's source checkout, built (`npm run build`): WATERPLANE_REPO, else the only sibling that holds it
// and belongs to you (never a guessed directory name); none or several = the contract test skips.
const SHARED = "packages/shared/dist/plugin.js";

test("waterplane-plugin.json validates against the real plugin contract", async (t) => {
  const found = findWaterplane({ marker: SHARED });
  if (found.problem) { t.skip(found.problem); return; }
  t.diagnostic(`contract from ${found.path} (${found.how})`);
  let mod;
  try { mod = await import(pathToFileURL(join(found.path, SHARED)).href); } catch (err) { t.skip(`waterplane's built shared package is not available at ${found.path} (set WATERPLANE_REPO): ${err.message}`); return; }
  const manifest = JSON.parse(readFileSync(join(REPO, "waterplane-plugin.json"), "utf8"));
  assert.deepEqual(mod.manifestProblems(manifest), []);
  assert.equal(mod.pluginApiProblem(manifest.apiVersion), null);
});

test("apiVersion stays 2.13 so the plugin still loads on a 2.13 host (2.14 adds the choice row, 2.15 the users and the two-tap confirm)", () => {
  // The loader refuses a newer minor than the host's; `choose`/`choices`, `users` and an action's `confirm`
  // are optional, and an older host ignores them.
  const manifest = JSON.parse(readFileSync(join(REPO, "waterplane-plugin.json"), "utf8"));
  assert.equal(manifest.apiVersion, "2.13");
});

test("the manifest declares one global action, shutdown, with a two-tap confirm, and no answers", () => {
  const manifest = JSON.parse(readFileSync(join(REPO, "waterplane-plugin.json"), "utf8"));
  assert.deepEqual(manifest.actions.map((a) => [a.id, a.scope, a.label]), [["shutdown", "global", "Shut down this emulator"]]);
  assert.equal(manifest.actions[0].confirm, "Shut down the emulator shown? Unsaved app state is lost.");
  assert.equal(manifest.answers, undefined);
  assert.doesNotMatch(manifest.description, /read-only|no buttons/i);
});

test("activate() registers one tile titled Android emulator with the shutdown button, an action handler and nothing an agent can call; choose() keeps the pick in its own folder", async () => {
  const { activate } = await import(pathToFileURL(join(REPO, "host.mjs")).href);
  const dataDir = mkdtempSync(join(tmpdir(), "emu-load-"));
  try {
    const tiles = [], on = [], other = [];
    const api = new Proxy({
      dataDir, settings: () => ({}), setStatus: () => {},
      tile: (d) => { tiles.push(d); return () => {}; },
      on: (ev, fn) => { on.push([ev, fn]); return () => {}; },
    }, { get: (t, k) => k in t ? t[k] : () => { other.push(String(k)); return () => {}; } });
    activate(api);
    assert.equal(tiles.length, 1);
    assert.equal(tiles[0].title, "Android emulator");
    assert.deepEqual(tiles[0].actions, ["shutdown"]);
    assert.deepEqual(on.map((x) => x[0]), ["action"]);
    assert.deepEqual(other, []);
    assert.equal(typeof tiles[0].read, "function");
    await tiles[0].choose("emulator-5556");
    assert.deepEqual(JSON.parse(readFileSync(join(dataDir, "chosen.json"), "utf8")), { serial: "emulator-5556" });
    await assert.rejects(tiles[0].choose("R5CT1234"), /is not an emulator/);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});
