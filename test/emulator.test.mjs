import { test } from "node:test";
import assert from "node:assert/strict";
import { adbCandidates, formatRunning, parseAvdName, parseDevices, parseEtime, parseForeground, readTile, resolveAdb, runningSeconds } from "../emulator.mjs";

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
  assert.match(t[3], /2 emulators running; showing emulator-5554/);
  assert.equal(r.reading.lines[3].tone, "dim");
});
