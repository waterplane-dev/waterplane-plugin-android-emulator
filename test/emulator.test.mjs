import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adbCandidates, formatRunning, isSerial, loadPick, parseAvdName, parseDevices, parseEtime, parseForeground, pickSerial, readTile, resolveAdb,
  runningSeconds, savePick,
} from "../emulator.mjs";

const DEVICES = `List of devices attached
emulator-5554          device product:sdk_gwear_arm64 model:sdk_gwear_arm64 device:emu64a transport_id:1
emulator-5556          offline
emulator-5558          device product:x
R5CT1234               device usb:1-1
`;
test("devices: only emulators in state device", () => {
  assert.deepEqual(parseDevices(DEVICES), ["emulator-5554", "emulator-5558"]);
  assert.deepEqual(parseDevices(""), []);
});

test("foreground: three spellings, from real output", () => {
  const a = "    topResumedActivity=ActivityRecord{85d0fa6 u0 de.hoh.hbplaylist/.ui.MainActivity t474}";
  assert.deepEqual(parseForeground(a), { pkg: "de.hoh.hbplaylist", activity: "ui.MainActivity" });
  assert.deepEqual(parseForeground("  ResumedActivity: ActivityRecord{1 u0 com.a.b/com.a.b.Home t3}"), { pkg: "com.a.b", activity: "Home" });
  assert.deepEqual(parseForeground("  mResumedActivity: ActivityRecord{1 u0 com.a.b/.Main t3}"), { pkg: "com.a.b", activity: "Main" });
  assert.equal(parseForeground("nothing"), null);
});

test("avd name drops the OK line", () => {
  assert.equal(parseAvdName("wp_p8pro_1\nOK\n"), "wp_p8pro_1");
  assert.equal(parseAvdName("OK\n"), null);
  assert.equal(parseAvdName(null), null);
});

test("etime and running text", () => {
  assert.equal(parseEtime("05-06:48:41"), ((5 * 24 + 6) * 60 + 48) * 60 + 41);
  assert.equal(parseEtime("48:41"), 2921);
  assert.equal(parseEtime("junk"), null);
  assert.equal(formatRunning(2 * 3600 + 14 * 60 + 5), "Running for 2 h 14 min");
  assert.equal(formatRunning(40), "Running for under a minute");
  assert.equal(formatRunning(3 * 86400 + 5 * 3600), "Running for 3 d 5 h");
  assert.equal(formatRunning(null), null);
});

const PS = [
  " 43405 ignored",
  "05-06:48:41 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd wp_p8pro_1 -no-window",
  "07-02:13:08 /sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd ba3_wear_large -no-window",
  "01:00 /usr/bin/java -avd wp_p8pro_1",
].join("\n");
test("running seconds: exact match only", () => {
  assert.equal(runningSeconds(PS, "wp_p8pro_1", "emulator-5556"), parseEtime("05-06:48:41"));
  assert.equal(runningSeconds(PS, "wp_p8", "emulator-5556"), null, "a prefix is not a match");
  assert.equal(runningSeconds(PS + "\n02:00 /x/qemu-system-aarch64 -avd wp_p8pro_1", "wp_p8pro_1", null), null, "two matches = no guess");
  assert.equal(runningSeconds("09:00 /x/emulator -port 5554 -avd a", null, "emulator-5554"), 540);
  assert.equal(runningSeconds(PS, null, null), null);
});

test("adb candidates and resolution", () => {
  assert.deepEqual(adbCandidates({ setting: " /x/adb " }), ["/x/adb"]);
  const c = adbCandidates({ env: { PATH: "/a:/b", ANDROID_HOME: "/h" }, platform: "darwin", home: "/u" });
  assert.deepEqual(c, ["/a/adb", "/b/adb", "/h/platform-tools/adb", "/u/Library/Android/sdk/platform-tools/adb"]);
  assert.deepEqual(adbCandidates({ env: {}, platform: "linux", home: "/u" }), ["/u/Android/Sdk/platform-tools/adb"]);
  assert.equal(resolveAdb({ env: {}, platform: "linux", home: "/u" }, () => false), null);
});

test("readTile: no adb is one note, no throw", async () => {
  const r = await readTile({ settings: {}, env: {}, platform: "linux", exists: () => false });
  assert.equal(r.reading.frame, null);
  assert.match(r.reading.note, /adb not found/);
  assert.equal(r.status.tone, "warn");
});

test("readTile: no emulator", async () => {
  const run = async () => "List of devices attached\nR5CT1234 device usb:1\n";
  const r = await readTile({ settings: { adb: "/x/adb" }, exists: () => true, run });
  assert.equal(r.reading.note, "No Android emulator is running.");
  assert.equal(r.reading.frame, null);
});

test("readTile: two emulators, dim line, PNG passthrough off macOS", async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), Buffer.alloc(100)]);
  const run = async (f, a) => {
    const j = a.join(" ");
    if (j === "devices -l") return DEVICES;
    if (j.endsWith("emu avd name")) return "wp_p8pro_1\nOK\n";
    if (j.endsWith("getprop ro.product.model")) return "Pixel\n";
    if (j.endsWith("dumpsys activity activities")) return "ResumedActivity: ActivityRecord{1 u0 com.a.b/.Main t3}";
    if (f === "ps") return PS;
    if (j.endsWith("screencap -p")) return png;
    return null;
  };
  const r = await readTile({ settings: { adb: "/x/adb" }, exists: () => true, run, platform: "linux", now: 5 });
  assert.equal(r.reading.frame.mime, "image/png");
  assert.equal(r.reading.frame.capturedAt, 5);
  const t = r.reading.lines.map((l) => l.text);
  assert.equal(t[0], "wp_p8pro_1 · Pixel");
  assert.equal(t[1], "Showing: com.a.b (Main)");
  assert.match(t[2], /^Running for 5 d 6 h$/);
  assert.equal(t[3], "2 emulators running; showing emulator-5554", "no \"choose one in Settings\": the tile offers the choice");
  assert.equal(r.reading.lines[3].tone, "dim");
  assert.deepEqual(r.reading.choices, [{ id: "emulator-5554", label: "wp_p8pro_1" }, { id: "emulator-5558", label: "wp_p8pro_1" }]);
  assert.equal(r.reading.chosen, "emulator-5554");
});

/** A fake adb: two emulators with their own AVD names; `devices` can be made to fail. */
function twoEmus({ devices = DEVICES } = {}) {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), Buffer.alloc(10)]);
  return async (f, a) => {
    const j = a.join(" ");
    if (j === "devices -l") return devices;
    if (j === "-s emulator-5554 emu avd name") return "Pixel_7\nOK\n";
    if (j === "-s emulator-5558 emu avd name") return "junk name with spaces";
    if (j.endsWith("screencap -p")) return png;
    return null;
  };
}

test("choices: one per running emulator, AVD name else serial; the tile's pick wins over Settings while it runs", async () => {
  const base = { exists: () => true, platform: "linux", now: 1 };
  const r = await readTile({ ...base, settings: { adb: "/x/adb", serial: "emulator-5554" }, picked: "emulator-5558", run: twoEmus() });
  assert.deepEqual(r.reading.choices, [{ id: "emulator-5554", label: "Pixel_7" }, { id: "emulator-5558", label: "emulator-5558" }]);
  assert.equal(r.reading.chosen, "emulator-5558");
  assert.equal(r.pickGone, false);
  const gone = await readTile({ ...base, settings: { adb: "/x/adb", serial: "emulator-5554" }, picked: "emulator-5560", run: twoEmus() });
  assert.equal(gone.pickGone, true, "a pick that is no longer running is forgotten");
  assert.equal(gone.reading.chosen, "emulator-5554", "and the Settings field rules again");
  const blind = await readTile({ ...base, settings: { adb: "/x/adb" }, picked: "emulator-5558", run: twoEmus({ devices: null }) });
  assert.equal(blind.pickGone, false, "a failed adb devices proves nothing");
  const one = await readTile({ ...base, settings: { adb: "/x/adb" }, run: twoEmus({ devices: "emulator-5554 device\n" }) });
  assert.equal("choices" in one.reading, false, "one emulator is not a choice");
  const missing = await readTile({ ...base, settings: { adb: "/x/adb", serial: "emulator-5562" }, run: twoEmus() });
  assert.equal(missing.reading.note, "emulator-5562 is not running.");
  assert.equal(missing.reading.choices.length, 2, "the row still offers the running ones");
  assert.equal("chosen" in missing.reading, false);
});

test("pickSerial, isSerial and the kept pick", () => {
  const serials = ["emulator-5554", "emulator-5556"];
  assert.equal(pickSerial({ serials, picked: "emulator-5556", wanted: "emulator-5554" }), "emulator-5556");
  assert.equal(pickSerial({ serials, picked: "emulator-9", wanted: "emulator-5554" }), "emulator-5554");
  assert.equal(pickSerial({ serials, picked: null, wanted: "emulator-9" }), null);
  assert.equal(pickSerial({ serials, picked: null, wanted: "" }), "emulator-5554");
  assert.equal(isSerial("emulator-5554"), true);
  assert.equal(isSerial("R5CT1234"), false);
  assert.equal(isSerial(5554), false);
  const dir = mkdtempSync(join(tmpdir(), "emu-pick-"));
  try {
    assert.equal(loadPick(dir), null);
    savePick(dir, "emulator-5556");
    assert.equal(loadPick(dir), "emulator-5556");
    savePick(dir, null);
    assert.equal(loadPick(dir), null);
    writeFileSync(join(dir, "chosen.json"), JSON.stringify({ serial: "../etc" }));
    assert.equal(loadPick(dir), null, "only a serial is read back");
    writeFileSync(join(dir, "chosen.json"), "{not json");
    assert.equal(loadPick(dir), null);
    assert.equal(loadPick(undefined), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
