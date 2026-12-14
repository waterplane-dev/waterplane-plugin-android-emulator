/** Pure parsers and the reader for the Android emulator tile. No dependencies. */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { SERIAL_RE, isEmulatorProcess, parseEtime, runningSeconds, emulatorRows, instanceOf, parsePs, parsePrograms, USERS_MAX, deviceUsers } from "./ps.mjs";

export { isEmulatorProcess, parseEtime, runningSeconds, emulatorRows, instanceOf, parsePs, parsePrograms, USERS_MAX, deviceUsers };

export const FRAME_MAX = 2_000_000;
const EXEC_TIMEOUT_MS = 6000;
const OUT_MAX = 12 * 1024 * 1024;

/** adb candidates, in order, for a given environment: full local paths only (`isLocalAbsolute`). */
export function adbCandidates({ setting = "", env = process.env, platform = process.platform, home = homedir() } = {}) {
  const s = String(setting ?? "").trim();
  if (s) return adbSettingProblem(s, platform) ? [] : [s];
  // On native Windows the program is adb.exe: existsSync("…\\adb") never finds it.
  const name = platform === "win32" ? "adb.exe" : "adb";
  const out = [];
  for (const dir of String(env.PATH ?? "").split(platform === "win32" ? ";" : ":")) if (dir) out.push(join(dir, name));
  if (env.ANDROID_HOME) out.push(join(env.ANDROID_HOME, "platform-tools", name));
  if (env.ANDROID_SDK_ROOT) out.push(join(env.ANDROID_SDK_ROOT, "platform-tools", name));
  if (platform === "darwin") out.push(join(home, "Library", "Android", "sdk", "platform-tools", name));
  else if (platform === "win32") out.push(join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Android", "Sdk", "platform-tools", name));
  else out.push(join(home, "Android", "Sdk", "platform-tools", name));
  // Same rule as the setting: a relative entry (`.`, `bin`) would run an adb from the host's working
  // directory, and a network one would be connected to at every reading.
  return out.filter((p) => isLocalAbsolute(p, platform));
}

/**
 * Whether `p` is an absolute path on this computer, by the platform's own rules. Windows: a drive path
 * (`C:\…`, `C:/…`); never `\\server\share\…` or `//server/share/…`, which Windows connects to (sending the
 * owner's credentials) at the mere existence check, and never a bare `/…`. Elsewhere: one leading `/` and
 * no backslash: there `C:/x` is a relative path and a backslash is part of a file's name.
 */
export function isLocalAbsolute(p, platform = process.platform) {
  const s = String(p ?? "");
  return platform === "win32" ? /^[A-Za-z]:[\\/]/.test(s) : /^\/(?!\/)/.test(s) && !s.includes("\\");
}

/**
 * A sentence when the adb setting names something other than a local adb, else null. Empty = no problem.
 * It must be an absolute local path for `platform` (`isLocalAbsolute`): a relative one resolves against the
 * host's working directory. And its file name must be adb or adb.exe, so the setting can only pick WHICH adb
 * runs, never an arbitrary program; the name is what follows the last separator of that platform.
 */
export function adbSettingProblem(setting, platform = process.platform) {
  const s = String(setting ?? "").trim();
  if (!s) return null;
  if (!/^adb(?:\.exe)?$/i.test(s.split(platform === "win32" ? /[\\/]/ : "/").pop())) return "The adb program setting must be a file named adb (or adb.exe)";
  if (!isLocalAbsolute(s, platform)) return "The adb program setting must be the full path of adb on this computer, not a relative or network path";
  return null;
}

/** The first candidate that exists, or null. */
export function resolveAdb(opts = {}, exists = existsSync) {
  return adbCandidates(opts).find((p) => exists(p)) ?? null;
}


/** Whether `id` is an emulator serial this plugin could have offered. */
export function isSerial(id) {
  return typeof id === "string" && SERIAL_RE.test(id);
}


/**
 * Every device row of `adb devices -l`: { serial, state }, emulators, USB phones and any state. The one
 * parser of that listing; the header and the daemon's `* …` lines are not rows.
 */
export function parseListing(text) {
  const out = [];
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    if (/^List of devices/.test(line) || line.startsWith("*")) continue;
    const m = /^(\S+)\s+(\S+)/.exec(line);
    if (m) out.push({ serial: m[1], state: m[2] });
  }
  return out;
}

/** Emulators in state `device` from `adb devices -l` (emulator-* serials only). */
export function parseDevices(text) {
  return parseListing(text).filter((r) => r.state === "device" && isSerial(r.serial)).map((r) => r.serial);
}

/** Foreground app from `dumpsys activity activities`: { pkg, activity } or null. */
export function parseForeground(text) {
  const s = String(text ?? "");
  const re = /(?:mResumedActivity|topResumedActivity|ResumedActivity)\s*[:=]\s*ActivityRecord\{[^}]*?\s([\w.]+)\/(\S+?)(?:\s+t\d+)?\}/;
  const m = re.exec(s);
  if (!m) return null;
  const act = m[2].startsWith(".") ? m[2].slice(1) : m[2].split(".").pop();
  return { pkg: m[1], activity: act };
}

/** First non-empty line of `emu avd name` that is not the trailing OK. */
export function parseAvdName(text) {
  const line = String(text ?? "").split(/\r?\n/).map((l) => l.trim()).find((l) => l && l !== "OK");
  return line && /^[\w.\-]+$/.test(line) ? line : null;
}


/** How many devices `adb devices -l` lists at all: emulators in any state, USB phones, anything. */
export function attachedCount(listing) {
  return parseListing(listing).length;
}


/** "Running for 2 h 14 min". */
export function formatRunning(sec) {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return null;
  const mins = Math.floor(sec / 60);
  if (mins < 1) return "Running for under a minute";
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), mi = mins % 60;
  if (d) return `Running for ${d} d ${h} h`;
  if (h) return `Running for ${h} h ${mi} min`;
  return `Running for ${mi} min`;
}

/** At most this many emulators are offered as choices (core's `PLUGIN_TILE_CHOICES_MAX`). */
export const CHOICES_MAX = 8;
const PICK_FILE = "chosen.json";

/**
 * Which emulator: the one picked on the tile while it runs, else the Settings field (null = that one is
 * not running), else the first — or, with `onlyOne` (the shut-down button, which must not guess), the
 * only one running and null when several run. `serials` are the running emulators. The one rule for
 * both the tile and the button.
 */
export function pickSerial({ serials, picked, wanted, onlyOne = false }) {
  if (picked && serials.includes(picked)) return picked;
  if (wanted) return serials.includes(wanted) ? wanted : null;
  if (onlyOne) return serials.length === 1 ? serials[0] : null;
  return serials[0] ?? null;
}

/** The serial picked on the tile, from the plugin's own folder; null when none or unreadable. */
export function loadPick(dataDir, readFile = readFileSync) {
  if (!dataDir) return null;
  try {
    const v = JSON.parse(String(readFile(join(dataDir, PICK_FILE), "utf8")))?.serial;
    return typeof v === "string" && SERIAL_RE.test(v) ? v : null;
  } catch { return null; }
}

/** Keep (or, with null, forget) the serial picked on the tile, so it survives a restart. Best effort. */
export function savePick(dataDir, serial) {
  if (!dataDir) return;
  try {
    if (serial === null) { rmSync(join(dataDir, PICK_FILE), { force: true }); return; }
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, PICK_FILE), JSON.stringify({ serial }));
  } catch { /* the in-memory pick still holds */ }
}

/** A command that did not answer, and why in a few words ("timed out after 6 s"). */
export class RunFailed {
  constructor(why) { this.why = why; }
}

/**
 * Why a `run` result is a failure: null when it is an answer, the reason when it is a RunFailed, "" for a
 * bare null (no reason known). The one test for "did this command answer".
 */
export function failure(x) {
  if (x instanceof RunFailed) return x.why;
  return x === null || x === undefined ? "" : null;
}

/** A `run` result as the parsers take it: the answer, or null. */
const answerOf = (x) => (failure(x) === null ? x : null);
/** " (why)" after a sentence, or nothing when no reason is known. */
const because = (why, lead = "") => (why ? ` (${lead}${why})` : "");

function reasonOf(err, stderr, timeoutMs) {
  if (err.code === "ENOENT") return "could not be started";
  if (err.code === "EACCES") return "is not allowed to run";
  if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "answered too much";
  if (err.killed) return timeoutMs < 1000 ? `timed out after ${timeoutMs} ms` : `timed out after ${Math.round(timeoutMs / 1000)} s`;
  const how = typeof err.code === "number" ? `exited with ${err.code}` : err.signal ? `stopped by ${err.signal}` : "failed";
  const line = String(stderr ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ? `${how}: ${line.slice(0, 120)}` : how;
}

/** Runs a program: resolves to its output, or a RunFailed saying why. Never rejects. */
export function makeRun({ timeoutMs = EXEC_TIMEOUT_MS } = {}) {
  return (file, args, { binary = false } = {}) => new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: OUT_MAX, encoding: binary ? "buffer" : "utf8", windowsHide: true }, (err, stdout, stderr) => {
      resolve(err ? new RunFailed(reasonOf(err, stderr, timeoutMs)) : stdout);
    });
  });
}

const ADB_MISSING = "adb not found — set its path in this plugin's settings";
const ADB_DEAF = "adb did not answer";

/**
 * The adb program and what `adb devices -l` says, for both the tile and the button: { failed } with a
 * sentence when adb is not found or did not answer (that proves nothing about the emulators), else
 * { adb, serials, attached }: the running emulators and how many devices adb lists at all.
 */
export async function listEmulators({ settings = {}, run, exists = existsSync, platform = process.platform, env = process.env } = {}) {
  const bad = adbSettingProblem(settings.adb, platform);
  if (bad) return { failed: bad };
  const adb = resolveAdb({ setting: settings.adb, env, platform }, exists);
  if (!adb) return { failed: ADB_MISSING };
  const listing = await run(adb, ["devices", "-l"]);
  const why = failure(listing);
  if (why !== null) return { failed: `${ADB_DEAF}${because(why)}` };
  return { adb, serials: parseDevices(listing), attached: attachedCount(listing) };
}

/** One tab-separated line per process: pid, parent pid, seconds running, program path, command line. */
const WIN_PS = "$n=Get-Date; Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId)`t$($_.ParentProcessId)`t$([int]($n-$_.CreationDate).TotalSeconds)`t$($_.ExecutablePath)`t$($_.CommandLine)\" }";

/** Rows of `parsePs` (with `exe`) from the WIN_PS lines; a line that does not parse is dropped. */
export function readWindowsProcesses(out) {
  const rows = [];
  for (const line of String(answerOf(out) ?? "").split(/\r?\n/)) {
    const m = /^(\d+)\t(\d+)\t(\d+)\t([^\t]*)\t(.*\S)\s*$/.exec(line);
    if (!m) continue;
    const t = Number(m[3]), d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), mi = Math.floor(t % 3600 / 60), sec = t % 60;
    const p2 = (n) => String(n).padStart(2, "0");
    const row = { pid: Number(m[1]), ppid: Number(m[2]), etime: `${d}-${p2(h)}:${p2(mi)}:${p2(sec)}`, cmd: m[5] };
    rows.push(m[4] ? { ...row, exe: m[4] } : row);
  }
  return rows;
}

/** Windows PowerShell under %SystemRoot% (a drive path only; else C:\\Windows). */
export function powershellPath(env = process.env) {
  const root = /^[A-Za-z]:[\\/]/.test(String(env.SystemRoot ?? "")) ? env.SystemRoot : "C:\\Windows";
  return win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/**
 * The host's process table: rows of `parsePs`, each with its program path (`exe`) where ps comm gave one.
 * The program column is read on its own: on macOS it is a full path that may hold spaces. [] when ps fails.
 */
export async function readPs(run, platform = process.platform, { env = process.env, exists = existsSync } = {}) {
  if (platform === "win32") {
    // By full path, never the bare name: for a bare name Windows looks in the current directory before PATH.
    const ps = powershellPath(env);
    if (!exists(ps)) return [];
    return readWindowsProcesses(await run(ps, ["-NoProfile", "-NonInteractive", "-Command", WIN_PS]));
  }
  const programs = parsePrograms(answerOf(await run("ps", ["-axo", "pid=,comm="])));
  return parsePs(answerOf(await run("ps", ["-axo", "pid=,ppid=,etime=,command="])))
    .map((r) => (programs.has(r.pid) ? { ...r, exe: programs.get(r.pid) } : r));
}

const isPng = (b) => b && b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/**
 * One reading. `deps`: { run, exists, readFile, dataDir, picked, platform, env, now, ownPid }. `picked` is the
 * serial a person chose on the tile; `pickGone` in the answer says the listing answered without it (forget
 * it). `shown` is the emulator the reading shows ({ serial, avd, instance }: host pids only when the name is unknown), or null: what the shut-down button acts
 * on. Ordinary states (no adb, no emulator) answer with a note, never throw.
 * @returns {Promise<{reading: object, status: {tone: string, text: string}, pickGone: boolean, shown: {serial: string, avd: string|null, instance: string|null}|null}>}
 */
export async function readTile({ settings = {}, dataDir, picked = null, run = makeRun(), exists = existsSync, platform = process.platform, env = process.env, now = Date.now(), ownPid = process.pid } = {}) {
  const list = await listEmulators({ settings, run, exists, platform, env });
  if (list.failed) {
    // Not "no emulator": a failed lookup proves nothing, and the pick is kept.
    const note = list.failed === ADB_MISSING ? list.failed : `${list.failed}.`;
    return { reading: { lines: [{ text: note, tone: "warn" }], frame: null, note }, status: { tone: "warn", text: note }, pickGone: false, shown: null };
  }
  const { adb, serials, attached } = list;
  const pickGone = !!picked && !serials.includes(picked);
  const wanted = String(settings.serial ?? "").trim();
  const serial = pickSerial({ serials, picked: pickGone ? null : picked, wanted });
  // One choice per running emulator, labelled by its AVD name (else its serial), when there are 2 or more.
  const names = new Map();
  if (serials.length >= 2) {
    for (const s of serials.slice(0, CHOICES_MAX)) names.set(s, parseAvdName(answerOf(await run(adb, ["-s", s, "emu", "avd", "name"]))));
  }
  const choices = serials.length >= 2 ? serials.slice(0, CHOICES_MAX).map((id) => ({ id, label: names.get(id) ?? id })) : null;
  if (!serial) {
    const note = wanted ? `${wanted} is not running.` : "No Android emulator is running.";
    return { reading: { lines: [], frame: null, note, ...(choices ? { choices } : {}) }, status: { tone: "ok", text: note }, pickGone, shown: null };
  }
  const lines = [];
  const avd = names.has(serial) ? names.get(serial) : parseAvdName(answerOf(await run(adb, ["-s", serial, "emu", "avd", "name"])));
  const model = String(answerOf(await run(adb, ["-s", serial, "shell", "getprop", "ro.product.model"])) ?? "").trim();
  // With choices offered, the chip row already names the one shown: the head is the model alone and the
  // "N emulators running" line is left out (it said what the row shows).
  const head = (choices ? [model] : [avd ?? serial, model]).filter(Boolean).join(" · ");
  if (head) lines.push({ text: head });
  const fg = parseForeground(answerOf(await run(adb, ["-s", serial, "shell", "dumpsys", "activity", "activities"])));
  if (fg) lines.push({ text: `Showing: ${fg.pkg}${fg.activity ? ` (${fg.activity})` : ""}` });
  // One ps table for both the running time and who uses this emulator (2.15 `users`).
  const rows = await readPs(run, platform, { env, exists });
  // Without a name, the emulator's host pids are what lets the button tell it from a later one on the same serial.
  const instance = avd ? null : instanceOf(rows, serial);
  const running = formatRunning(runningSeconds(rows, avd, serial));
  const users = deviceUsers(rows, { serial, avd, single: serials.length === 1 && attached === 1, ownPid });
  if (running) lines.push({ text: running });
  if (serials.length > 1 && !choices) lines.push({ text: `${serials.length} emulators running; showing ${serial}`, tone: "dim" });

  let frame = null, note;
  const shot = await run(adb, ["-s", serial, "exec-out", "screencap", "-p"], { binary: true });
  const png = answerOf(shot);
  if (!isPng(png)) note = `The emulator's screen could not be read${because(failure(shot), "adb: ")}.`;
  else {
    let bytes = null, mime = "image/jpeg";
    if (platform === "darwin" && dataDir) {
      // A folder of its own per reading: readings can overlap, and one must never convert another's screen.
      let dir = null;
      try {
        mkdirSync(dataDir, { recursive: true });
        dir = mkdtempSync(join(dataDir, "frame-"));
        const inP = join(dir, "frame.png"), outP = join(dir, "frame.jpg");
        writeFileSync(inP, png);
        if (await run("sips", ["-Z", "800", "-s", "format", "jpeg", "-s", "formatOptions", "70", inP, "--out", outP]).then(failure) === null) bytes = readFileSync(outP);
      } catch { bytes = null; } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
    }
    if (!bytes && png.length <= FRAME_MAX) { bytes = png; mime = "image/png"; }
    if (bytes && bytes.length <= FRAME_MAX) frame = { mime, bytes: new Uint8Array(bytes), capturedAt: now };
    else note = "The emulator's screen is too large to show here.";
  }
  const out = { lines: lines.slice(0, 6), frame };
  if (note) out.note = note;
  if (choices) { out.choices = choices; out.chosen = serial; }
  if (users.length) out.users = users;
  return { reading: out, status: note ? { tone: "warn", text: note } : { tone: "ok", text: `Showing ${serial}${avd ? ` (${avd})` : ""}.` }, pickGone, shown: { serial, avd: avd ?? null, instance } };
}

/**
 * The one button, `shutdown`: `adb -s <serial> emu kill` on the emulator the tile shows. `shown` is what
 * the last reading showed ({ serial, avd }), null when it showed none; with no reading yet (undefined),
 * the one picked on the tile or in Settings, else the only one running. Serials are reused
 * (emulator-5554 is the first port), so the AVD name — or, without one, the emulator's host pids — is read again and
 * must still be the one shown; with neither known, nothing is shut down. Answers { ok, message } in words, never throws.
 */
export async function shutdownShown({ settings = {}, shown = undefined, picked = null, run = makeRun(), exists = existsSync, platform = process.platform, env = process.env } = {}) {
  const list = await listEmulators({ settings, run, exists, platform, env });
  if (list.failed) return { ok: false, message: `${list.failed}. Nothing was shut down.` };
  const { adb, serials } = list;
  if (!serials.length) return { ok: true, message: "No Android emulator is running, so there is nothing to shut down." };
  const nameOf = (serial, avd) => (avd ? `${avd} (${serial})` : serial);
  let serial;
  if (shown === null) return { ok: false, message: "The tile showed no emulator when it was last read. Nothing was shut down: refresh the tile and try again." };
  if (shown?.serial) {
    if (!serials.includes(shown.serial)) return { ok: true, message: `${nameOf(shown.serial, shown.avd)} is no longer running. Nothing was shut down.` };
    serial = shown.serial;
  } else {
    const wanted = String(settings.serial ?? "").trim();
    serial = pickSerial({ serials, picked, wanted, onlyOne: true });
    if (!serial && wanted) return { ok: true, message: `${wanted} is not running. Nothing was shut down.` };
    if (!serial) return { ok: false, message: `${serials.length} emulators are running and none is picked: open the tile, tap the one to shut down, then try again.` };
  }
  const avd = parseAvdName(answerOf(await run(adb, ["-s", serial, "emu", "avd", "name"])));
  // Serials are reused: the one shown must still be the same emulator, by its name, else by its host pids,
  // and with neither known there is nothing to confirm it by.
  if (shown?.serial) {
    if (shown.avd) {
      if (avd !== shown.avd) return { ok: false, message: avd
        ? `${serial} now runs ${avd}, not ${shown.avd} as shown. Nothing was shut down: refresh the tile and try again.`
        : `Could not confirm ${serial} is still ${shown.avd}. Nothing was shut down.` };
    } else if (shown.instance) {
      const now = instanceOf(await readPs(run, platform, { env, exists }), serial);
      if (!now) return { ok: false, message: `Could not confirm ${serial} is still the emulator shown. Nothing was shut down.` };
      if (now !== shown.instance) return { ok: false, message: `${serial} is not the emulator the tile showed (it has restarted since). Nothing was shut down: refresh the tile and try again.` };
    } else {
      return { ok: false, message: `Could not tell which emulator ${serial} was when the tile read it. Nothing was shut down: refresh the tile and try again.` };
    }
  }
  const said = await run(adb, ["-s", serial, "emu", "kill"]);
  const why = failure(said);
  if (why !== null || /^KO\b/m.test(String(said))) {
    return { ok: false, message: `${nameOf(serial, avd)} did not accept the shut-down${why ? because(why, "adb: ") : " (adb said no)"}.` };
  }
  return { ok: true, message: `Shutting down ${nameOf(serial, avd)}.` };
}
