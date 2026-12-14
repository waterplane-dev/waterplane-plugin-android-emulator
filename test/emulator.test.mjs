import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adbCandidates, adbSettingProblem, isLocalAbsolute, powershellPath, readPs, readWindowsProcesses, attachedCount, deviceUsers, failure, instanceOf, isEmulatorProcess, listEmulators, makeRun, parseListing, parsePrograms, RunFailed, formatRunning, isSerial, loadPick, parseAvdName, parseDevices, parseEtime, parseForeground, parsePs,
  pickSerial, readTile, resolveAdb, runningSeconds, savePick, shutdownShown, USERS_MAX,
} from "../emulator.mjs";
import { activate } from "../host.mjs";

// An adb setting that is a full local path on the machine running the tests (for calls that leave `platform` at its default).
const ADB = process.platform === "win32" ? "C:\\x\\adb.exe" : "/x/adb";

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
/** "etime command" lines as ps rows (the shape `parsePs` gives). */
const etimeRows = (text) => text.split("\n").map((l) => /^\s*(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ etime: m[1], cmd: m[2] }));
test("running seconds: exact match only", () => {
  assert.equal(runningSeconds(etimeRows(PS), "wp_p8pro_1", "emulator-5556"), parseEtime("05-06:48:41"));
  assert.equal(runningSeconds(etimeRows(PS), "wp_p8", "emulator-5556"), null, "a prefix is not a match");
  assert.equal(runningSeconds(etimeRows(PS + "\n02:00 /x/qemu-system-aarch64 -avd wp_p8pro_1"), "wp_p8pro_1", null), null, "two matches = no guess");
  assert.equal(runningSeconds(etimeRows("09:00 /x/emulator -port 5554 -avd a"), null, "emulator-5554"), 540);
  assert.equal(runningSeconds(etimeRows(PS), null, null), null);
  assert.equal(runningSeconds(null, "a", "emulator-5554"), null);
});

test("one rule for \"the emulator itself\": running time and users agree, by the program's name", () => {
  assert.equal(isEmulatorProcess("/sdk/emulator/emulator -avd a -port 5554"), true);
  assert.equal(isEmulatorProcess("/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd a"), true);
  assert.equal(isEmulatorProcess("emulator64-arm -avd a"), true);
  assert.equal(isEmulatorProcess("/bin/sh -c /sdk/emulator/emulator -avd a"), false, "a shell wrapping it is not it");
  assert.equal(isEmulatorProcess("adb -s emulator-5554 push /tmp/emulator /sdcard"), false);
  const rows = [
    { pid: 10, ppid: 1, etime: "10:00", cmd: "/bin/sh -c /sdk/emulator/emulator -avd a" },
    { pid: 11, ppid: 10, etime: "09:59", cmd: "/sdk/emulator/emulator -avd a -port 5554" },
  ];
  assert.equal(runningSeconds(rows, "a", "emulator-5554"), 599, "the wrapper does not make it two matches");
  assert.equal(runningSeconds([{ etime: "05:00", cmd: "/Users/J Doe/sdk/emulator/emulator -avd a -port 5554" }], "a", "emulator-5554"), null,
    "without the program column, an SDK path with a space hides the program: no running time (never a wrong one)");
  assert.equal(runningSeconds([{ etime: "05:00", cmd: "/Users/J Doe/sdk/emulator/emulator -avd a -port 5554", exe: "/Users/J Doe/sdk/emulator/emulator" }], "a", "emulator-5554"), 300,
    "with it (ps comm), the program is known whatever its path");
  assert.equal(isEmulatorProcess({ cmd: "/sdk/emulator/emulator -avd a", exe: "/bin/bash" }), false, "the program column wins over the command line");
  assert.equal(isEmulatorProcess({ cmd: "x", exe: "qemu-system-aar" }), true, "Linux cuts comm at 15 characters; still the emulator");
  const spaced = "/Users/J Doe/sdk/emulator/emulator -avd a -port 5554 -s emulator-5554";
  assert.deepEqual(deviceUsers([{ pid: 13, ppid: 1, cmd: spaced, exe: "/Users/J Doe/sdk/emulator/emulator" }], { serial: "emulator-5554", ownPid: 900 }), [],
    "users: the program column keeps the emulator out, whatever its path");
  assert.deepEqual(deviceUsers([{ pid: 13, ppid: 1, cmd: spaced }], { serial: "emulator-5554", ownPid: 900 }), [{ pid: 13 }], "(without it, the space hides it)");
  const adbServer = { pid: 14, ppid: 1, cmd: "/Users/J Doe/sdk/platform-tools/adb -s emulator-5554 fork-server server", exe: "/Users/J Doe/sdk/platform-tools/adb" };
  assert.deepEqual(deviceUsers([adbServer], { serial: "emulator-5554", ownPid: 900 }), [], "a host-only adb is known by its program too");
  assert.deepEqual(deviceUsers([{ pid: 12, ppid: 1, etime: "01:00", cmd: "/opt/sdk/emulator/emulator -avd a -s emulator-5554" }], { serial: "emulator-5554", ownPid: 900 }), [], "the emulator is never its own user");
});

test("one parser of adb devices: the emulators and the count come from the same rows", () => {
  const text = "* daemon not running; starting now at tcp:5037\nList of devices attached\nemulator-5554\tdevice product:x\nemulator-55x device\nR5CT1234 unauthorized usb:1\n\n";
  assert.deepEqual(parseListing(text), [{ serial: "emulator-5554", state: "device" }, { serial: "emulator-55x", state: "device" }, { serial: "R5CT1234", state: "unauthorized" }]);
  assert.deepEqual(parseDevices(text), ["emulator-5554"], "emulator-55x is not an emulator serial");
  assert.equal(attachedCount(text), 3);
  assert.equal(isSerial("emulator-55x"), false);
});

/** A fake `ps -axo pid=,ppid=,etime=,command=` table from [pid, ppid, etime, command] rows. */
const psTable = (rows) => rows.map(([pid, ppid, etime, cmd]) => `${String(pid).padStart(6)} ${String(ppid).padStart(6)} ${etime.padStart(11)} ${cmd}`).join("\n");
const PS_ROWS = [
  [101, 1, "05-06:48:41", "/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd wp_p8pro_1 -no-window"],
  [102, 1, "07-02:13:08", "/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd ba3_wear_large -no-window"],
  [103, 1, "01:00", "/usr/bin/java -avd wp_p8pro_1"],
];

test("parsePs: pid, ppid, elapsed time and the whole command; junk lines dropped", () => {
  assert.deepEqual(parsePs(psTable([[4321, 77, "01:02", "adb -s emulator-5556 logcat -v brief"]]) + "\nPID PPID ELAPSED COMMAND\n\n"),
    [{ pid: 4321, ppid: 77, etime: "01:02", cmd: "adb -s emulator-5556 logcat -v brief" }]);
  assert.deepEqual(parsePs(null), []);
});

test("attachedCount: every device adb lists, in any state", () => {
  assert.equal(attachedCount(DEVICES), 4);
  assert.equal(attachedCount("List of devices attached\nemulator-5554 device product:x\n\n"), 1);
  assert.equal(attachedCount("* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n"), 0);
});

const HOST = 900;
/** A desk with two emulators (5554 = Pixel_7, 5556 = wp_p8pro_1), a USB phone and the usual hangers-on. */
const DESK = [
  [10, 1, "1-00:00:00", "/sdk/emulator/emulator -avd wp_p8pro_1 -port 5556"],
  [11, 10, "1-00:00:00", "/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd wp_p8pro_1 -port 5556"],
  [12, 1, "1-00:00:00", "adb -L tcp:5037 fork-server server --reply-fd 4"],
  [20, 19, "05:00", "adb -s emulator-5556 logcat -v brief"],
  [21, 19, "05:00", "adb -s emulator-5554 shell"],
  [22, 19, "02:00", "/opt/flutter/bin/cache/dart-sdk/bin/dart --packages=x /opt/flutter/bin/cache/flutter_tools.snapshot run -d wp_p8pro_1"],
  [23, 19, "02:00", "/usr/bin/java -Dapp.name=maestro -classpath /m/lib/* maestro.cli.AppKt --device=emulator-5556 test flows/"],
  [24, 19, "02:00", "scrcpy --serial emulator-5556"],
  [25, 19, "02:00", "adb shell am instrument -w x"],
  [26, 19, "02:00", "/usr/bin/java -Xmx64m org.gradle.wrapper.GradleWrapperMain :app:connectedDebugAndroidTest"],
  [27, 19, "02:00", "grep emulator-5556 log.txt"],
  [28, 19, "02:00", "adb devices -l"],
  [30, HOST, "00:01", "/sdk/platform-tools/adb -s emulator-5556 exec-out screencap -p"],
  [HOST, 1, "1-00:00:00", "node /usr/local/lib/waterplane/host/dist/main.js"],
  [1, 0, "9-00:00:00", "/sbin/launchd -s emulator-5556"],
];

test("users: a command naming the shown serial or its AVD after a device flag counts; nothing else does with two emulators", () => {
  const rows = parsePs(psTable(DESK));
  const pids = (o) => deviceUsers(rows, { ownPid: HOST, ...o }).map((u) => u.pid);
  assert.deepEqual(pids({ serial: "emulator-5556", avd: "wp_p8pro_1" }), [20, 22, 23, 24],
    "adb -s, flutter -d <avd>, maestro --device=, scrcpy --serial; never the emulator, its qemu, the adb server, a bare adb or gradle (two emulators), grep, adb devices, this plugin's own adb, pid 1");
  assert.deepEqual(pids({ serial: "emulator-5554", avd: "Pixel_7" }), [21]);
  assert.deepEqual(pids({ serial: "emulator-5556", avd: null }), [20, 23, 24], "the AVD rule needs the AVD name");
  assert.deepEqual(pids({ serial: null }), [], "nothing shown, nobody named");
});

test("users: only when the emulator shown is the one device, a well-known client naming no device counts", () => {
  const rows = parsePs(psTable([
    [40, 39, "01:00", "adb shell am instrument -w x"],
    [41, 39, "01:00", "adb -e install app.apk"],
    [42, 39, "01:00", "adb -d install app.apk"],
    [43, 39, "01:00", "/bin/bash /Users/x/.maestro/bin/maestro test flows/"],
    [44, 39, "01:00", "/bin/sh ./gradlew installDebug"],
    [45, 39, "01:00", "/usr/bin/java org.gradle.wrapper.GradleWrapperMain assembleDebug"],
    [46, 39, "01:00", "/opt/flutter/bin/cache/dart-sdk/bin/dart /opt/flutter/bin/cache/flutter_tools.snapshot run"],
    [47, 39, "01:00", "/opt/flutter/bin/cache/dart-sdk/bin/dart /opt/flutter/bin/cache/flutter_tools.snapshot run -d R5CT1234"],
    [48, 39, "01:00", "adb start-server"],
    [49, 39, "01:00", "/usr/bin/java org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.7"],
    [50, 39, "01:00", "/usr/bin/java maestro.cli.AppKt studio"],
  ]));
  assert.deepEqual(deviceUsers(rows, { serial: "emulator-5554", single: true, ownPid: HOST }).map((u) => u.pid), [40, 41, 43, 44, 46],
    "adb (and adb -e), maestro test, gradlew installDebug, flutter run; not adb -d (a USB phone), assembleDebug, flutter run -d <another>, adb start-server, the gradle daemon, maestro studio");
  assert.deepEqual(deviceUsers(rows, { serial: "emulator-5554", single: false, ownPid: HOST }), [], "with another device attached, none of them is a guess worth making");
});

test("users: each pid once, at most USERS_MAX", () => {
  const rows = parsePs(psTable(Array.from({ length: 30 }, (_, i) => [200 + i, 1, "01:00", "adb -s emulator-5554 logcat"])));
  const u = deviceUsers([...rows, rows[0]], { serial: "emulator-5554", ownPid: HOST });
  assert.equal(u.length, USERS_MAX);
  assert.equal(new Set(u.map((x) => x.pid)).size, USERS_MAX);
});

test("adb candidates and resolution", () => {
  assert.deepEqual(adbCandidates({ setting: " /x/adb ", platform: "darwin" }), ["/x/adb"]);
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
  const r = await readTile({ settings: { adb: ADB }, exists: () => true, run });
  assert.equal(r.reading.note, "No Android emulator is running.");
  assert.equal(r.reading.frame, null);
});

test("readTile: adb that does not answer is a warning, never \"no emulator is running\"", async () => {
  const r = await readTile({ settings: { adb: ADB }, exists: () => true, run: async () => null });
  assert.equal(r.reading.note, "adb did not answer.");
  assert.equal(r.status.tone, "warn");
  assert.equal(r.reading.frame, null);
  assert.equal(r.shown, null);
  assert.equal(r.pickGone, false);
});

test("readTile: two emulators, dim line, PNG passthrough off macOS", async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), Buffer.alloc(100)]);
  const run = async (f, a) => {
    const j = a.join(" ");
    if (j === "devices -l") return DEVICES;
    if (j.endsWith("emu avd name")) return "wp_p8pro_1\nOK\n";
    if (j.endsWith("getprop ro.product.model")) return "Pixel\n";
    if (j.endsWith("dumpsys activity activities")) return "ResumedActivity: ActivityRecord{1 u0 com.a.b/.Main t3}";
    if (f === "ps" && j === "-axo pid=,comm=") return null;
    if (f === "ps") { assert.equal(j, "-axo pid=,ppid=,etime=,command="); return psTable(PS_ROWS); }
    if (j.endsWith("screencap -p")) return png;
    return null;
  };
  const r = await readTile({ settings: { adb: "/x/adb" }, exists: () => true, run, platform: "linux", now: 5 });
  assert.equal(r.reading.frame.mime, "image/png");
  assert.equal(r.reading.frame.capturedAt, 5);
  const t = r.reading.lines.map((l) => l.text);
  assert.equal(t[0], "Pixel", "the chip row names the emulator; the head is the model alone");
  assert.equal(t[1], "Showing: com.a.b (Main)");
  assert.match(t[2], /^Running for 5 d 6 h$/);
  assert.equal(t.length, 3, "no \"N emulators running\" line: the chip row says it");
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
  assert.equal(pickSerial({ serials, picked: null, wanted: "", onlyOne: true }), null, "the button never guesses among several");
  assert.equal(pickSerial({ serials: ["emulator-5556"], picked: null, wanted: "", onlyOne: true }), "emulator-5556");
  assert.equal(pickSerial({ serials, picked: "emulator-5556", wanted: "", onlyOne: true }), "emulator-5556");
  assert.equal(pickSerial({ serials, picked: "emulator-9", wanted: "emulator-9", onlyOne: true }), null);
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

test("readTile: users from the same ps table; one emulator alone lets a bare client count; shown is what the reading showed", async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), Buffer.alloc(10)]);
  const table = psTable([
    [11, 1, "03:00", "/x/qemu-system-aarch64 -avd Pixel_7 -port 5554"],
    [60, 59, "01:00", "adb shell input tap 1 1"],
    [61, 59, "01:00", "adb -s emulator-5554 logcat"],
  ]);
  const run = (devices) => async (f, a) => {
    const j = a.join(" ");
    if (j === "devices -l") return devices;
    if (j.endsWith("emu avd name")) return "Pixel_7\nOK\n";
    if (f === "ps" && j === "-axo pid=,comm=") return null;
    if (f === "ps") return table;
    if (j.endsWith("screencap -p")) return png;
    return null;
  };
  const base = { settings: { adb: "/x/adb" }, exists: () => true, platform: "linux", ownPid: HOST };
  const alone = await readTile({ ...base, run: run("List of devices attached\nemulator-5554 device product:x\n") });
  assert.deepEqual(alone.reading.users, [{ pid: 60 }, { pid: 61 }]);
  assert.deepEqual(alone.shown, { serial: "emulator-5554", avd: "Pixel_7", instance: null }, "with the name known, no instance is kept");
  assert.ok(alone.reading.lines.some((l) => l.text === "Running for 3 min"));
  const withPhone = await readTile({ ...base, run: run("List of devices attached\nemulator-5554 device product:x\nR5CT1234 device usb:1\n") });
  assert.deepEqual(withPhone.reading.users, [{ pid: 61 }], "a USB phone beside it: only the one naming the serial");
  const none = await readTile({ ...base, run: run("List of devices attached\n") });
  assert.equal(none.shown, null);
  assert.equal("users" in none.reading, false);
});

/** A fake adb for the shutdown button; records every call. `kill` is what `emu kill` answers. */
function killAdb({ devices = DEVICES, avds = { "emulator-5554": "Pixel_7", "emulator-5558": "wp_p8pro_1" }, kill = "OK: killing emulator, bye bye\nOK\n" } = {}) {
  const calls = [];
  const run = async (f, a) => {
    const j = a.join(" ");
    calls.push(j);
    if (j === "devices -l") return devices;
    const m = /^-s (\S+) emu avd name$/.exec(j);
    if (m) return avds[m[1]] ? `${avds[m[1]]}\nOK\n` : null;
    if (/^-s \S+ emu kill$/.test(j)) return kill;
    return null;
  };
  return { run, calls, kills: () => calls.filter((c) => c.endsWith("emu kill")) };
}
const SD = { settings: { adb: "/x/adb" }, exists: () => true, platform: "linux" };

test("shutdown: kills the emulator the last reading showed, by serial, and says which", async () => {
  const a = killAdb();
  assert.deepEqual(await shutdownShown({ ...SD, shown: { serial: "emulator-5558", avd: "wp_p8pro_1" }, run: a.run }),
    { ok: true, message: "Shutting down wp_p8pro_1 (emulator-5558)." });
  assert.deepEqual(a.kills(), ["-s emulator-5558 emu kill"]);
});

test("shutdown: says so when none is running, and kills nothing", async () => {
  const a = killAdb({ devices: "List of devices attached\nR5CT1234 device usb:1\n" });
  const r = await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: "Pixel_7" }, run: a.run });
  assert.deepEqual(r, { ok: true, message: "No Android emulator is running, so there is nothing to shut down." });
  assert.deepEqual(a.kills(), []);
});

test("shutdown: a reused serial, a gone emulator, a reading that showed none, a failed listing: nothing is killed", async () => {
  const reused = killAdb({ avds: { "emulator-5554": "Medium_Phone" } });
  assert.match((await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: "Pixel_7" }, run: reused.run })).message,
    /^emulator-5554 now runs Medium_Phone, not Pixel_7 as shown\. Nothing was shut down/);
  const unsure = killAdb({ avds: {} });
  assert.match((await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: "Pixel_7" }, run: unsure.run })).message, /^Could not confirm emulator-5554 is still Pixel_7/);
  const gone = killAdb();
  assert.deepEqual(await shutdownShown({ ...SD, shown: { serial: "emulator-5560", avd: "Old" }, run: gone.run }),
    { ok: true, message: "Old (emulator-5560) is no longer running. Nothing was shut down." });
  const blank = killAdb();
  assert.equal((await shutdownShown({ ...SD, shown: null, run: blank.run })).ok, false, "the tile showed no emulator: no guess");
  const deaf = killAdb({ devices: null });
  assert.deepEqual(await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: "Pixel_7" }, run: deaf.run }), { ok: false, message: "adb did not answer. Nothing was shut down." });
  for (const a of [reused, unsure, gone, blank, deaf]) assert.deepEqual(a.kills(), []);
  const none = await shutdownShown({ ...SD, settings: {}, exists: () => false, run: killAdb().run });
  assert.match(none.message, /^adb not found/);
});

test("shutdown with no reading yet: the tile's pick, else Settings, else the only one; several and none picked is refused", async () => {
  const picked = killAdb();
  await shutdownShown({ ...SD, picked: "emulator-5558", run: picked.run });
  assert.deepEqual(picked.kills(), ["-s emulator-5558 emu kill"]);
  const wanted = killAdb();
  await shutdownShown({ ...SD, settings: { adb: "/x/adb", serial: "emulator-5554" }, run: wanted.run });
  assert.deepEqual(wanted.kills(), ["-s emulator-5554 emu kill"]);
  const missing = killAdb();
  assert.equal((await shutdownShown({ ...SD, settings: { adb: "/x/adb", serial: "emulator-5562" }, run: missing.run })).message, "emulator-5562 is not running. Nothing was shut down.");
  const only = killAdb({ devices: "emulator-5554 device\n" });
  assert.equal((await shutdownShown({ ...SD, run: only.run })).message, "Shutting down Pixel_7 (emulator-5554).");
  const two = killAdb();
  assert.match((await shutdownShown({ ...SD, run: two.run })).message, /^2 emulators are running and none is picked/);
  for (const a of [missing, two]) assert.deepEqual(a.kills(), []);
});

test("shutdown: an emu kill that fails or answers KO is said, not claimed", async () => {
  const ko = killAdb({ kill: "KO: authentication required\n" });
  assert.deepEqual(await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: "Pixel_7" }, run: ko.run }),
    { ok: false, message: "Pixel_7 (emulator-5554) did not accept the shut-down (adb said no)." });
  const fail = killAdb({ kill: null });
  assert.equal((await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: "Pixel_7" }, run: fail.run })).ok, false);
});

test("host: the shutdown button acts on what the last read() showed; another action id is refused", async () => {
  const a = killAdb();
  const reg = {};
  const dataDir = mkdtempSync(join(tmpdir(), "emu-host-"));
  try {
    activate({ dataDir, settings: () => ({ adb: ADB }), setStatus: () => {},
      tile: (d) => { reg.tile = d; return () => {}; }, on: (ev, fn) => { reg[ev] = fn; return () => {}; } },
    { run: a.run, exists: () => true });
    assert.match((await reg.action({ action: "shutdown" })).message, /^2 emulators are running and none is picked/, "no reading yet, two running");
    await reg.tile.choose("emulator-5558");
    await reg.tile.read();
    assert.deepEqual(await reg.action({ action: "shutdown" }), { ok: true, message: "Shutting down wp_p8pro_1 (emulator-5558)." });
    assert.deepEqual(a.kills(), ["-s emulator-5558 emu kill"]);
    assert.equal((await reg.action({ action: "pause" })).ok, false);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test("listEmulators: the tile and the button read adb the same way, and a failure is never an empty list", async () => {
  assert.deepEqual(await listEmulators({ settings: {}, env: {}, platform: "linux", exists: () => false, run: async () => DEVICES }),
    { failed: "adb not found — set its path in this plugin's settings" });
  assert.deepEqual(await listEmulators({ settings: { adb: ADB }, exists: () => true, run: async () => null }), { failed: "adb did not answer" });
  assert.deepEqual(await listEmulators({ settings: { adb: ADB }, exists: () => true, run: async () => DEVICES }),
    { adb: ADB, serials: ["emulator-5554", "emulator-5558"], attached: 4 });
  const deaf = async () => null;
  const tile = await readTile({ settings: { adb: ADB }, exists: () => true, run: deaf });
  const button = await shutdownShown({ settings: { adb: ADB }, exists: () => true, run: deaf });
  assert.equal(tile.reading.note, "adb did not answer.");
  assert.equal(button.message, "adb did not answer. Nothing was shut down.");
});

test("host: the tile's pick survives a restart, is kept when adb does not answer, and is forgotten (in memory and on disk) once adb answers without it", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "emu-pick-life-"));
  const start = (listing) => {
    const box = { devices: listing }, base = killAdb(), reg = {};
    const run = async (f, a) => (a.join(" ") === "devices -l" ? box.devices : base.run(f, a));
    activate({ dataDir, settings: () => ({ adb: ADB }), setStatus: () => {},
      tile: (d) => { reg.tile = d; return () => {}; }, on: (ev, fn) => { reg[ev] = fn; return () => {}; } },
    { run, exists: () => true });
    return { reg, box };
  };
  const onDisk = () => loadPick(dataDir);
  try {
    const first = start(DEVICES);
    await first.reg.tile.choose("emulator-5558");
    const again = start(DEVICES);
    assert.equal((await again.reg.tile.read()).chosen, "emulator-5558", "a new activate() reads the kept pick (the default would be emulator-5554)");
    again.box.devices = null;
    const blind = await again.reg.tile.read();
    assert.equal(blind.note, "adb did not answer.");
    assert.equal(onDisk(), "emulator-5558", "a failed adb devices proves nothing: kept on disk");
    again.box.devices = DEVICES;
    assert.equal((await again.reg.tile.read()).chosen, "emulator-5558", "and kept in memory");
    again.box.devices = "List of devices attached\nemulator-5554 device\nemulator-5556 device\n";
    await again.reg.tile.read();
    assert.equal(onDisk(), null, "adb answered without it: forgotten on disk");
    again.box.devices = DEVICES;
    assert.equal((await again.reg.tile.read()).chosen, "emulator-5554", "and in memory: when emulator-5558 is back, the default rules again");
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test("frames: two overlapping readings on macOS each get their own screen, and leave no scratch files behind", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "emu-frames-"));
  const pngOf = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), Buffer.from(tag.repeat(20))]);
  const run = async (f, a) => {
    const j = a.join(" ");
    if (j === "devices -l") return DEVICES;
    const shot = /^-s (\S+) exec-out screencap -p$/.exec(j);
    if (shot) return pngOf(shot[1]);
    if (f === "sips") {
      await new Promise((r) => setTimeout(r, 20)); // both readings are past writing their PNG by now
      copyFileSync(a[a.indexOf("--out") - 1], a[a.indexOf("--out") + 1]);
      return "";
    }
    return null;
  };
  try {
    const base = { settings: { adb: "/x/adb" }, exists: () => true, platform: "darwin", dataDir, run };
    const [a, b] = await Promise.all([readTile({ ...base, picked: "emulator-5554" }), readTile({ ...base, picked: "emulator-5558" })]);
    assert.equal(Buffer.from(a.reading.frame.bytes).toString("latin1").slice(8, 21), "emulator-5554");
    assert.equal(Buffer.from(b.reading.frame.bytes).toString("latin1").slice(8, 21), "emulator-5558");
    assert.equal(a.reading.frame.mime, "image/jpeg");
    assert.deepEqual(readdirSync(dataDir), [], "no frame files are left in the plugin's folder");
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test("programs: pid to program path from ps comm, spaces and all; the tile reads it beside the command table", async () => {
  const comm = "    11 /Users/J Doe/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64\n  1621 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome Helper (Aperitif)\n junk\n";
  const programs = parsePrograms(comm);
  assert.equal(programs.get(11), "/Users/J Doe/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64");
  assert.equal(programs.get(1621), "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome Helper (Aperitif)");
  assert.equal(programs.size, 2);
  assert.equal(parsePrograms(null).size, 0);
  const table = psTable([[11, 1, "03:00", "/Users/J Doe/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd Pixel_7 -port 5554"]]);
  const run = async (f, a) => {
    const j = a.join(" ");
    if (j === "devices -l") return "List of devices attached\nemulator-5554 device\n";
    if (j.endsWith("emu avd name")) return "Pixel_7\nOK\n";
    if (f === "ps") return j === "-axo pid=,comm=" ? comm : table;
    return null;
  };
  const r = await readTile({ settings: { adb: "/x/adb" }, exists: () => true, platform: "linux", run });
  assert.ok(r.reading.lines.some((l) => l.text === "Running for 3 min"), "an SDK path with a space still gives the running time");
});

test("makeRun: a failure says why — not found, exit code with the first error line, timeout — and output passes through", async () => {
  const run = makeRun({ timeoutMs: 20_000 }); // generous, so a slow node start is never read as a timeout
  const node = process.execPath;
  assert.equal(await run(node, ["-e", "process.stdout.write('hi')"]), "hi");
  assert.equal(failure("hi"), null, "an answer is no failure");
  const gone = await run("/nonexistent/adb", ["devices"]);
  assert.ok(gone instanceof RunFailed);
  assert.equal(failure(gone), "could not be started");
  assert.equal(failure(await run(node, ["-e", "console.error('error: device offline'); process.exit(3)"])), "exited with 3: error: device offline");
  assert.equal(failure(await run(node, ["-e", "process.exit(1)"])), "exited with 1");
  assert.equal(failure(await makeRun({ timeoutMs: 300 })(node, ["-e", "setTimeout(() => {}, 5000)"])), "timed out after 300 ms");
  assert.equal(failure(null), "", "a bare null (a test fake) is a failure with no reason");
});

test("the reason reaches the tile and the button; a reason-less failure reads as before", async () => {
  const slow = new RunFailed("timed out after 6 s");
  const deaf = async () => slow;
  const tile = await readTile({ settings: { adb: ADB }, exists: () => true, run: deaf });
  assert.equal(tile.reading.note, "adb did not answer (timed out after 6 s).");
  assert.equal(tile.status.tone, "warn");
  assert.equal(tile.pickGone, false);
  assert.equal((await shutdownShown({ settings: { adb: ADB }, exists: () => true, run: deaf })).message, "adb did not answer (timed out after 6 s). Nothing was shut down.");
  const a = killAdb();
  const noKill = async (f, args) => (args.join(" ").endsWith("emu kill") ? new RunFailed("exited with 1: error: device offline") : a.run(f, args));
  assert.deepEqual(await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: "Pixel_7" }, run: noKill }),
    { ok: false, message: "Pixel_7 (emulator-5554) did not accept the shut-down (adb: exited with 1: error: device offline)." });
  const blind = async (f, args) => {
    const j = args.join(" ");
    if (j === "devices -l") return "List of devices attached\nemulator-5554 device\n";
    if (j.endsWith("screencap -p")) return new RunFailed("timed out after 6 s");
    return new RunFailed("exited with 1");
  };
  const r = await readTile({ settings: { adb: "/x/adb" }, exists: () => true, platform: "linux", run: blind });
  assert.equal(r.reading.note, "The emulator's screen could not be read (adb: timed out after 6 s).");
  assert.deepEqual(r.reading.lines, [{ text: "emulator-5554" }], "failed side reads give no lines, never \"[object Object]\"");
});

/** A fake host whose emulator-5554 has no readable name; ps shows its qemu as `pid` (null = ps fails). */
function namelessAdb(pid) {
  const calls = [];
  const run = async (f, a) => {
    const j = a.join(" ");
    calls.push(`${f} ${j}`);
    if (j === "devices -l") return "List of devices attached\nemulator-5554 device\n";
    if (f === "ps" && pid === null) return new RunFailed("exited with 1");
    if (f === "ps" && j === "-axo pid=,comm=") return `${String(pid).padStart(6)} /sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64\n  9000 /bin/zsh\n`;
    if (f === "ps") return psTable([[pid, 1, "10:00", "/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd Unnamed -port 5554"], [9000, 1, "10:00", "-zsh"]]);
    if (j === "-s emulator-5554 emu kill") return "OK: killing emulator, bye bye\nOK\n";
    return new RunFailed("exited with 1");
  };
  return { run, kills: () => calls.filter((c) => c.endsWith("emu kill")), calls };
}

test("reuse guard without a name: the reading keeps the emulator's host pids, and the button kills only that run of it", async () => {
  const first = namelessAdb(811);
  const read = await readTile({ settings: { adb: "/x/adb" }, exists: () => true, platform: "linux", run: first.run });
  assert.deepEqual(read.shown, { serial: "emulator-5554", avd: null, instance: "811" });
  const same = namelessAdb(811);
  assert.deepEqual(await shutdownShown({ ...SD, shown: read.shown, run: same.run }), { ok: true, message: "Shutting down emulator-5554." });
  assert.deepEqual(same.kills(), ["/x/adb -s emulator-5554 emu kill"]);
  const restarted = namelessAdb(977);
  assert.deepEqual(await shutdownShown({ ...SD, shown: read.shown, run: restarted.run }),
    { ok: false, message: "emulator-5554 is not the emulator the tile showed (it has restarted since). Nothing was shut down: refresh the tile and try again." });
  assert.deepEqual(restarted.kills(), []);
  const unsure = namelessAdb(null);
  assert.deepEqual(await shutdownShown({ ...SD, shown: read.shown, run: unsure.run }),
    { ok: false, message: "Could not confirm emulator-5554 is still the emulator shown. Nothing was shut down." });
  assert.deepEqual(unsure.kills(), []);
});

test("reuse guard without a name or host pids: the button refuses, never guesses; with the name known, no extra ps at the button", async () => {
  const blind = await readTile({ settings: { adb: "/x/adb" }, exists: () => true, platform: "linux", run: namelessAdb(null).run });
  assert.deepEqual(blind.shown, { serial: "emulator-5554", avd: null, instance: null });
  const a = namelessAdb(811);
  assert.deepEqual(await shutdownShown({ ...SD, shown: blind.shown, run: a.run }),
    { ok: false, message: "Could not tell which emulator emulator-5554 was when the tile read it. Nothing was shut down: refresh the tile and try again." });
  assert.deepEqual(a.kills(), []);
  const legacy = namelessAdb(811);
  assert.deepEqual(await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: null }, run: legacy.run }),
    { ok: false, message: "Could not tell which emulator emulator-5554 was when the tile read it. Nothing was shut down: refresh the tile and try again." }, "a shown without an instance key is no identity either");
  const named = killAdb();
  await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: "Pixel_7", instance: null }, run: named.run });
  assert.equal(named.calls.some((c) => c.startsWith("-axo")), false, "the name is enough: ps is not read");
  assert.deepEqual(named.kills(), ["-s emulator-5554 emu kill"]);
});

test("instanceOf: the launcher and its qemu together are one run; a program column that hides it at the button refuses, never kills", async () => {
  const rows = [
    { pid: 812, ppid: 811, etime: "10:00", cmd: "/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd X -port 5554" },
    { pid: 811, ppid: 1, etime: "10:00", cmd: "/sdk/emulator/emulator -avd X -port 5554" },
    { pid: 900, ppid: 1, etime: "10:00", cmd: "/sdk/emulator/emulator -avd Y -port 5556" },
  ];
  assert.equal(instanceOf(rows, "emulator-5554"), "811,812", "sorted pids of every process of that run");
  assert.equal(instanceOf(rows, "emulator-5558"), null);
  // Shown with an SDK path holding a space (known through ps comm); at the button ps comm fails, so it is not found.
  const spaced = "/Users/J Doe/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64 -avd X -port 5554";
  const kills = [];
  const run = async (f, a) => {
    const j = a.join(" ");
    if (j === "devices -l") return "List of devices attached\nemulator-5554 device\n";
    if (f === "ps" && j === "-axo pid=,comm=") return new RunFailed("exited with 1");
    if (f === "ps") return psTable([[812, 1, "10:00", spaced]]);
    if (j.endsWith("emu kill")) { kills.push(j); return "OK\n"; }
    return new RunFailed("exited with 1");
  };
  assert.equal((await shutdownShown({ ...SD, shown: { serial: "emulator-5554", avd: null, instance: "812" }, run })).message,
    "Could not confirm emulator-5554 is still the emulator shown. Nothing was shut down.");
  assert.deepEqual(kills, []);
});

test("adb setting must be a file named adb or adb.exe; anything else is refused, not run", async () => {
  assert.equal(adbSettingProblem("/Users/u/sdk/platform-tools/adb", "darwin"), null);
  assert.equal(adbSettingProblem("C:\\sdk\\platform-tools\\adb.exe", "win32"), null);
  assert.equal(adbSettingProblem("", "darwin"), null);
  assert.match(adbSettingProblem("/bin/sh", "linux"), /named adb/);
  assert.deepEqual(adbCandidates({ setting: "/bin/sh", platform: "linux" }), []);
  let ran = false;
  const r = await listEmulators({ settings: { adb: "/bin/sh" }, platform: "linux", run: async () => { ran = true; return ""; }, exists: () => true });
  assert.match(r.failed, /named adb/);
  assert.equal(ran, false);
});

test("adb setting must be an absolute local path: relative and network (UNC) paths are refused, never probed or run", async () => {
  assert.equal(adbSettingProblem("C:/sdk/platform-tools/adb.exe", "win32"), null);
  // "/sdk/adb.exe" and "/??/UNC/…": a bare slash is no drive path on Windows (the second may reach a server).
  for (const bad of ["adb", "adb.exe", "tools\\adb.exe", "./adb", "../sdk/adb", "\\\\server\\share\\adb.exe", "//server/share/adb", "\\\\?\\UNC\\server\\share\\adb.exe", "/\\server\\share\\adb.exe", "/sdk/adb.exe", "/??/UNC/server/share/adb.exe"]) {
    assert.match(adbSettingProblem(bad, "win32") ?? "", /full path of adb on this computer/, bad);
    assert.deepEqual(adbCandidates({ setting: bad, platform: "win32" }), [], bad);
    const probed = [];
    let ran = false;
    const r = await listEmulators({ settings: { adb: bad }, platform: "win32", run: async () => { ran = true; return ""; }, exists: (p) => (probed.push(p), true) });
    assert.match(r.failed, /full path of adb/, bad);
    assert.deepEqual(probed, [], `${bad}: not even probed`);
    assert.equal(ran, false, bad);
  }
});

test("adb setting is judged by the platform's own path rules: on macOS and Linux a drive path is relative and a backslash is part of a file name", async () => {
  for (const platform of ["darwin", "linux"]) {
    assert.equal(adbSettingProblem("/opt/sdk/platform-tools/adb", platform), null);
    // Relative there: a folder named "C:" under the host's working directory.
    for (const bad of ["C:/x/adb", "C:\\x\\adb.exe", "adb", "./adb", "//server/share/adb"]) {
      assert.notEqual(adbSettingProblem(bad, platform), null, `${platform} ${bad}`);
      assert.deepEqual(adbCandidates({ setting: bad, platform }), [], `${platform} ${bad}`);
    }
    // A file named `evil\adb` in /tmp is not a file named adb.
    assert.match(adbSettingProblem("/tmp/evil\\adb", platform), /named adb/);
    assert.match(adbSettingProblem("/tmp/adb\\evil", platform), /named adb/);
    const probed = [];
    let ran = false;
    const r = await listEmulators({ settings: { adb: "C:/x/adb" }, platform, run: async () => { ran = true; return ""; }, exists: (p) => (probed.push(p), true) });
    assert.match(r.failed, /full path of adb/);
    assert.deepEqual(probed, []);
    assert.equal(ran, false);
  }
  assert.equal(isLocalAbsolute("/a/b", "linux"), true);
  assert.equal(isLocalAbsolute("/a\\b", "linux"), false);
  assert.equal(isLocalAbsolute("C:\\a", "win32"), true);
  assert.equal(isLocalAbsolute("/a/b", "win32"), false);
});

test("adb lookup without the setting: relative and network entries of PATH and the SDK variables are skipped, never probed", () => {
  const probed = [];
  const win = { env: { PATH: ".;bin;\\\\srv\\share;//srv/share;C:\\a", ANDROID_HOME: "\\\\srv\\sdk", ANDROID_SDK_ROOT: "sdk", LOCALAPPDATA: "C:\\L" }, platform: "win32", home: "C:\\u" };
  const w = adbCandidates(win);
  assert.equal(w.length, 2, w.join(" | "));
  assert.ok(w.every((p) => /^C:\\/.test(p) && p.endsWith("adb.exe")), w.join(" | "));
  resolveAdb(win, (p) => (probed.push(p), false));
  assert.deepEqual(probed, w);
  const posix = adbCandidates({ env: { PATH: ".:bin:/a::rel/x", ANDROID_HOME: "sdk", ANDROID_SDK_ROOT: "/s" }, platform: "linux", home: "/u" });
  assert.deepEqual(posix, ["/a/adb", "/s/platform-tools/adb", "/u/Android/Sdk/platform-tools/adb"]);
});

test("native Windows: adb.exe candidates, and the process table comes from PowerShell, not ps", async () => {
  const c = adbCandidates({ env: { PATH: "C:\\a", LOCALAPPDATA: "C:\\L" }, platform: "win32", home: "C:\\u" });
  assert.ok(c.every((p) => p.endsWith("adb.exe")), c.join());
  assert.ok(c.some((p) => p.includes("Android")));
  const calls = [];
  const out = "811\t1\t3725\tC:\\Android\\emulator\\qemu-system-x86_64.exe\tqemu-system-x86_64.exe -avd Pixel_8 -port 5554\n";
  const rows = await readPs(async (f, a) => { calls.push(f); return out; }, "win32", { env: { SystemRoot: "C:\\Windows" }, exists: () => true });
  assert.deepEqual(calls, ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"]);
  assert.equal(rows.length, 1);
  assert.equal(isEmulatorProcess(rows[0]), true);
  assert.equal(runningSeconds(rows, "Pixel_8", "emulator-5554"), 3725);
  assert.deepEqual(readWindowsProcesses(new RunFailed("x")), []);
});

test("native Windows: PowerShell is started by its full path under SystemRoot, never by bare name; none there, no process reading", async () => {
  const calls = [], probed = [];
  const run = async (f) => { calls.push(f); return ""; };
  await readPs(run, "win32", { env: { SystemRoot: "D:\\Win" }, exists: (p) => (probed.push(p), true) });
  assert.deepEqual(calls, ["D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"]);
  assert.deepEqual(probed, calls);
  assert.equal(powershellPath({}), "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "no SystemRoot: C:\\Windows");
  for (const bad of ["\\\\srv\\share", "//srv/share", "Windows", ".\\x"]) {
    assert.equal(powershellPath({ SystemRoot: bad }), "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", `SystemRoot ${bad} is not used`);
  }
  calls.length = 0;
  assert.deepEqual(await readPs(run, "win32", { env: { SystemRoot: "C:\\Windows" }, exists: () => false }), []);
  assert.deepEqual(calls, [], "no powershell.exe at that path: nothing is started");
});

test("native Windows: adb.exe and .bat wrappers are clients, a host-only adb.exe command is not", () => {
  const o = { serial: "emulator-5554", single: true, ownPid: 900 };
  const row = (pid, exe, cmd) => ({ pid, ppid: 1, exe, cmd });
  const adb = "C:\\sdk\\platform-tools\\adb.exe";
  assert.deepEqual(deviceUsers([row(5, adb, `${adb} shell`)], o), [{ pid: 5 }], "a bare adb.exe client counts like adb");
  assert.deepEqual(deviceUsers([row(6, adb, `${adb} -s emulator-5554 start-server`)], o), [], "a host-only adb.exe command never does");
  assert.deepEqual(deviceUsers([row(7, "cmd.exe", "C:\\p\\gradlew.bat :app:connectedDebugAndroidTest")], o), [{ pid: 7 }], "gradlew.bat is gradlew");
  assert.deepEqual(deviceUsers([row(8, "adb.exe", "adb.exe -s emulator-5556 shell")], o), [], "a client naming another device does not");
  const quoted = '"C:\\Program Files\\Android\\platform-tools\\adb.exe"';
  assert.deepEqual(deviceUsers([{ pid: 9, ppid: 1, cmd: `${quoted} shell` }], o), [{ pid: 9 }], "a quoted command line with a space in the path is a bare adb client");
  assert.deepEqual(deviceUsers([row(10, "C:\\Program Files\\Android\\platform-tools\\adb.exe", `${quoted} shell`)], o), [{ pid: 10 }], "so is the row's exe when known");
  assert.deepEqual(deviceUsers([row(11, "/opt/My Tools/adb", "/opt/My Tools/adb shell")], o), [{ pid: 11 }], "a posix path with a space: the exe says adb");
  assert.deepEqual(deviceUsers([{ pid: 12, ppid: 1, cmd: `${quoted} -s "emulator-5554" shell` }], { ...o, single: false }), [{ pid: 12 }], "a quoted device name is still the device");
  assert.deepEqual(deviceUsers([{ pid: 13, ppid: 1, cmd: `${quoted} start-server` }], o), [], "a quoted host-only adb is not a client");
  assert.deepEqual(deviceUsers([{ pid: 14, ppid: 1, cmd: `${quoted} -s emulator-5556 shell` }], o), [], "a quoted client naming another device does not count");
  assert.deepEqual(deviceUsers([row(15, "cmd.exe", 'cmd.exe /c "adb -s emulator-5554 shell"')], { ...o, single: false }), [{ pid: 15 }], "a whole command in quotes still names its device");
  assert.deepEqual(deviceUsers([row(16, "powershell.exe", 'powershell -Command "adb -s emulator-5554 logcat"')], { ...o, single: true }), [{ pid: 16 }], "so does a powershell -Command");
  assert.deepEqual(deviceUsers([row(17, "cmd.exe", 'cmd.exe /c "adb -s emulator-5556 shell"')], o), [], "a quoted command naming another device does not count");
});
