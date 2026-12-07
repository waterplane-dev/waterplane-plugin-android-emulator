import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findWaterplane } from "../tools/waterplane-repo.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const MARKER = "packages/host/dist/main.js";

function tree(...withMarker) {
  const parent = mkdtempSync(join(tmpdir(), "wp-find-"));
  const self = join(parent, "plugin");
  mkdirSync(join(self, "packages/host/dist"), { recursive: true });
  writeFileSync(join(self, MARKER), ""); // this checkout itself never counts
  mkdirSync(join(parent, "unrelated"));
  for (const d of withMarker) { mkdirSync(join(parent, d, "packages/host/dist"), { recursive: true }); writeFileSync(join(parent, d, MARKER), ""); }
  return { parent, self, done: () => rmSync(parent, { recursive: true, force: true }) };
}

test("findWaterplane: WATERPLANE_REPO wins; else exactly one sibling with the marker; several or none is a problem, never a guess", () => {
  const one = tree("waterplane");
  try {
    assert.deepEqual(findWaterplane({ marker: MARKER, env: {}, self: one.self }), { path: join(one.parent, "waterplane"), how: `the only sibling with ${MARKER}` });
    assert.equal(findWaterplane({ marker: MARKER, env: { WATERPLANE_REPO: "/x/wp" }, self: one.self }).path, "/x/wp");
  } finally { one.done(); }
  const two = tree("usmc", "waterplane-public");
  try {
    const r = findWaterplane({ marker: MARKER, env: {}, self: two.self });
    assert.equal(r.path, undefined);
    assert.match(r.problem, /2 sibling directories hold .*usmc.*waterplane-public.*set WATERPLANE_REPO/);
    assert.equal(findWaterplane({ marker: MARKER, env: { WATERPLANE_REPO: join(two.parent, "usmc") }, self: two.self }).path, join(two.parent, "usmc"));
  } finally { two.done(); }
  const none = tree();
  try { assert.match(findWaterplane({ marker: MARKER, env: {}, self: none.self }).problem, /no waterplane checkout .*set WATERPLANE_REPO/); } finally { none.done(); }
});

test("findWaterplane: a sibling that belongs to another user is never chosen", () => {
  const t = tree("mine", "planted");
  try {
    const stat = (d) => (d.endsWith("planted") ? { uid: 4242 } : statSync(d));
    const r = findWaterplane({ marker: MARKER, env: {}, self: t.self, stat, uid: statSync(t.self).uid });
    assert.equal(r.path, join(t.parent, "mine"));
    assert.match(r.how, /1 more belongs to another user and is ignored/);
    assert.match(findWaterplane({ marker: MARKER, env: {}, self: t.self, stat: () => ({ uid: 4242 }), uid: 1 }).problem, /no waterplane checkout/);
  } finally { t.done(); }
});

test("dev tooling loads waterplane code only through findWaterplane, never from a guessed sibling name", () => {
  const media = readFileSync(join(REPO, "tools/media/record-gif.mjs"), "utf8");
  const load = readFileSync(join(REPO, "test/load.test.mjs"), "utf8");
  assert.match(media, /findWaterplane\(/);
  assert.match(load, /findWaterplane\(/);
  assert.doesNotMatch(media, /readdirSync\(/, "the media script lists no directories itself");
  assert.doesNotMatch(load, /"usmc"/, "no fixed sibling name in the contract test");
});
