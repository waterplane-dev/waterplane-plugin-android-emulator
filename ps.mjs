/** The ps-table heuristics of the Android emulator tile: which process is the emulator, how long it has run, who uses it. Pure, no I/O. */

/** An emulator's serial: `emulator-<console port>`. The one rule for "is this an emulator serial". */
export const SERIAL_RE = /^emulator-(\d+)$/;
/** The emulator itself (the launcher and its qemu) by its program's name. The one rule for "is this the emulator". */
const EMULATOR_EXE = /^(?:qemu-system-[\w-]+|emulator(?:64-\w+)?)(?:\.exe)?$/i;

/**
 * Whether a ps row is the emulator itself: its program is the launcher or its qemu. The program is the
 * row's `exe` (ps comm, `parsePrograms`) when known, else the command line's first word — which an
 * install path with a space hides. Takes a row ({ cmd, exe? }) or a bare command line.
 */
export function isEmulatorProcess(row) {
  return EMULATOR_EXE.test(programOf(typeof row === "string" ? { cmd: row } : row));
}

/** A ps row's program name: from `exe` (ps comm) when known, else the command line's first word. */
function programOf(r) {
  return (r?.exe ?? wordsOf(r?.cmd)[0] ?? "").split(/[\\/]/).pop();
}

/** A command word's program name for matching: its last path part (either slash), without surrounding quotes or a Windows `.exe`/`.bat`/`.cmd`. */
function nameOf(word) {
  return String(word ?? "").replace(/^"+|"+$/g, "").split(/[\\/]/).pop().replace(/"+$/, "").replace(/\.(?:exe|bat|cmd)$/i, "");
}

/**
 * A command line's words, quote-aware for double quotes (a Windows command line keeps them):
 * `"C:\Program Files\sdk\adb.exe" shell` is two words, and a word loses its quotes (`-s "emulator-5554"`
 * names emulator-5554; `--device="Pixel 7"` one word). An unclosed quote runs to the end. Single quotes are
 * left alone: an apostrophe in a user name is a path character.
 */
function wordsOf(cmd) {
  const out = [];
  let cur = "", quoted = false, has = false;
  for (const ch of String(cmd ?? "")) {
    if (ch === '"') { quoted = !quoted; has = true; }
    else if (!quoted && /\s/.test(ch)) { if (has) out.push(cur); cur = ""; has = false; }
    else { cur += ch; has = true; }
  }
  if (has) out.push(cur);
  return out;
}

/**
 * The word lists a command line is read as: its quote-aware words, then the words INSIDE each quoted
 * word that holds a space (`cmd.exe /c "adb -s emulator-5554 shell"` carries a whole command in one
 * word). Kept as separate lists so a flag at the end of one never takes the first word of the next.
 */
function wordLists(cmd) {
  const main = wordsOf(cmd);
  const inner = main.filter((w) => /\s/.test(w)).map((w) => w.split(/\s+/).filter(Boolean));
  return [main, ...inner];
}

/** `ps` etime ([[dd-]hh:]mm:ss) to seconds, or null. */
export function parseEtime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(s ?? "").trim());
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
}

/**
 * Seconds the emulator for `avd` / `serial` has run, from the rows of one ps table (`parsePs`). Only an
 * exact, single match counts: the process is the emulator (`isEmulatorProcess`) with `-avd <name>` or
 * `-port <n>` for the serial. Anything else is null — never a guess.
 */
export function runningSeconds(rows, avd, serial) {
  const hits = emulatorRows(rows, avd, serial);
  if (hits.length !== 1) return null;
  return parseEtime(hits[0].etime);
}

/** The ps rows that are the emulator for `avd` / `serial`: the emulator's program with `-avd <name>` or `-port <n>`. */
export function emulatorRows(rows, avd, serial) {
  const port = SERIAL_RE.exec(serial ?? "")?.[1];
  return (rows ?? []).filter((row) => {
    if (!isEmulatorProcess(row)) return false;
    const cmd = String(row.cmd ?? "");
    const byAvd = avd && new RegExp(`(?:^|\\s)-avd\\s+${avd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`).test(cmd);
    const byPort = port && new RegExp(`(?:^|\\s)-ports?\\s+${port}(?:[,\\s]|$)`).test(cmd);
    return !!(byAvd || byPort);
  });
}

/**
 * Which run of the emulator on `serial` this is: the host pids of its processes (by its port), e.g. "811,812",
 * or null when none is found. A restart — even from a quickboot snapshot, which restores the guest's own
 * state — always gets new pids, so this tells the emulator shown from a later one on the same serial.
 */
export function instanceOf(rows, serial) {
  const pids = emulatorRows(rows, null, serial).map((r) => r.pid).filter(Number.isInteger).sort((a, b) => a - b);
  return pids.length ? pids.join(",") : null;
}

/**
 * Rows of `ps -axo pid=,ppid=,etime=,command=`: { pid, ppid, etime, cmd }. A line that does not parse is
 * dropped. Each line is trimmed first and the command must start with a non-space: `(.*\S)\s*$` backtracked
 * quadratically on a command line of nothing but spaces, which any local account can start.
 */
export function parsePs(text) {
  const out = [];
  for (const raw of String(text ?? "").split("\n")) {
    const m = /^(\d+)\s+(\d+)\s+(\S+)\s+(\S.*)$/.exec(raw.trim());
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), etime: m[3], cmd: m[4] });
  }
  return out;
}

/**
 * pid → program path from `ps -axo pid=,comm=`: on macOS the full path, spaces and all (it is the only
 * column after the pid, so it parses whole); on Linux the program's name.
 */
export function parsePrograms(text) {
  const out = new Map();
  for (const raw of String(text ?? "").split("\n")) {
    const m = /^(\d+)\s+(\S.*)$/.exec(raw.trim()); // trimmed first: linear, as in parsePs
    if (m) out.set(Number(m[1]), m[2]);
  }
  return out;
}

/** At most this many users are named (core's `PLUGIN_TILE_USERS_MAX`). */
export const USERS_MAX = 16;
/** Flags whose next word names ONE device: adb -s/-t, flutter -d, maestro --device, scrcpy --serial. */
const DEVICE_FLAGS = new Set(["-s", "-t", "-d", "--serial", "--device", "--device-id", "--udid"]);
/** adb commands that talk to the adb server only, never to a device (the server itself among them). */
const ADB_HOST_ONLY = new Set(["server", "fork-server", "start-server", "kill-server", "devices", "version", "help", "connect", "disconnect", "pair", "mdns", "keygen"]);
/** Gradle tasks that need the device: instrumented tests and installs. */
const GRADLE_DEVICE_TASK = /^(?:connected\w*AndroidTest|connectedCheck|install\w*Debug)$/;

/** The words a command line gives after a device flag (`-s emulator-5556`, `--device=Pixel_7`). */
function namedDevices(tok) {
  const out = [];
  for (let i = 0; i < tok.length; i++) {
    const t = tok[i];
    if (DEVICE_FLAGS.has(t)) out.push(tok[i + 1] ?? "");
    else {
      const m = /^(--serial|--device|--device-id|--udid)=(.*)$/.exec(t);
      if (m) out.push(m[2]);
    }
  }
  return out;
}

/**
 * A well-known device client that names no device, so it uses THE device when only one is attached:
 * an adb client (`adb shell`, `adb -e install`), `maestro test`, a Gradle `connected…AndroidTest` /
 * `connectedCheck` / `install…Debug`, `flutter run`. Looked for in the row's program (`exe`, which a
 * path with a space or a quoted Windows command line hides from the words) and, behind a shell or
 * java, in its script or main class.
 */
function isBareClient(tok, exe) {
  const heads = tok.slice(0, 2).map(nameOf);
  if (nameOf(exe).toLowerCase() === "adb" || heads[0].toLowerCase() === "adb") return true;
  if ((heads.includes("maestro") || tok.includes("maestro.cli.AppKt")) && tok.includes("test")) return true;
  if ((heads.includes("gradlew") || heads.includes("gradle") || tok.includes("org.gradle.wrapper.GradleWrapperMain") || tok.includes("org.gradle.launcher.GradleMain"))
    && tok.some((t) => GRADLE_DEVICE_TASK.test(t.split(":").pop()))) return true;
  if ((heads.includes("flutter") || tok.some((t) => t.endsWith("flutter_tools.snapshot"))) && tok.includes("run")) return true;
  return false;
}

/**
 * The processes using the emulator shown (plugin API 2.15 `users`), from one ps table (`parsePs`). A
 * heuristic that degrades to none, never guesses wide:
 * - a command line that names the shown `serial`, or its `avd` name, after a device flag counts;
 * - with `single` (this emulator is the ONLY device adb lists), a well-known client naming no device
 *   counts too (`isBareClient`); one naming any device counts only by the rule above;
 * - never the emulator itself, the adb server or a host-only adb command, and never this plugin's own
 *   adb calls (children of `ownPid`, the waterplane host this plugin runs in).
 * `ANDROID_SERIAL` is in a process's environment, not its command line, so it is not seen.
 */
export function deviceUsers(rows, { serial, avd = null, single = false, ownPid = process.pid } = {}) {
  if (!serial) return [];
  const out = [];
  for (const r of rows ?? []) {
    if (!Number.isInteger(r.pid) || r.pid <= 1 || r.pid === ownPid || r.ppid === ownPid) continue;
    const lists = wordLists(r.cmd);
    const tok = lists[0];
    const exe = programOf(r);
    if (EMULATOR_EXE.test(exe)) continue;
    if (nameOf(exe).toLowerCase() === "adb" && lists.some((l) => l.some((t) => ADB_HOST_ONLY.has(t)))) continue;
    const named = lists.flatMap(namedDevices);
    const uses = named.length ? named.some((v) => v === serial || (!!avd && v === avd)) : single && isBareClient(tok, exe);
    if (uses && !out.some((u) => u.pid === r.pid)) out.push({ pid: r.pid });
    if (out.length >= USERS_MAX) break;
  }
  return out;
}
