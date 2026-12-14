import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  // 0755 whatever the umask: a sibling that group or others may write into is refused.
  for (const d of withMarker) { mkdirSync(join(parent, d, "packages/host/dist"), { recursive: true }); chmodSync(join(parent, d), 0o755); writeFileSync(join(parent, d, MARKER), ""); }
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
    assert.match(r.how, /1 more belongs to another user or is writable by others, and is ignored/);
    assert.match(findWaterplane({ marker: MARKER, env: {}, self: t.self, stat: () => ({ uid: 4242 }), uid: 1 }).problem, /no waterplane checkout/);
  } finally { t.done(); }
});

test("findWaterplane: where the owner cannot be read (native Windows) no sibling is used; a sibling others may write into is never chosen", () => {
  const one = tree("waterplane");
  try {
    const r = findWaterplane({ marker: MARKER, env: {}, self: one.self, uid: null });
    assert.equal(r.path, undefined);
    assert.match(r.problem, /cannot check who owns .*set WATERPLANE_REPO/);
    assert.equal(findWaterplane({ marker: MARKER, env: { WATERPLANE_REPO: "/x/wp" }, self: one.self, uid: null }).path, "/x/wp");
    const uid = statSync(one.self).uid;
    for (const mode of [0o40775, 0o40757, 0o40777]) {
      const w = findWaterplane({ marker: MARKER, env: {}, self: one.self, uid, stat: () => ({ uid, mode }) });
      assert.match(w.problem ?? "", /no waterplane checkout .*writable by others/, mode.toString(8));
    }
    assert.equal(findWaterplane({ marker: MARKER, env: {}, self: one.self, uid, stat: () => ({ uid, mode: 0o40755 }) }).path, join(one.parent, "waterplane"));
  } finally { one.done(); }
});

test("dev tooling loads waterplane code only through findWaterplane, never from a guessed sibling name", () => {
  const media = readFileSync(join(REPO, "tools/media/record-gif.mjs"), "utf8");
  const load = readFileSync(join(REPO, "test/load.test.mjs"), "utf8");
  assert.match(media, /findWaterplane\(/);
  assert.match(load, /findWaterplane\(/);
  assert.doesNotMatch(media, /readdirSync\(/, "the media script lists no directories itself");
  assert.doesNotMatch(load, /"usmc"/, "no fixed sibling name in the contract test");
});
