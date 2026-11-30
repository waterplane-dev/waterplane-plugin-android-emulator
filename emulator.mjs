/** Pure parsers and the reader for the Android emulator tile. No dependencies. */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const FRAME_MAX = 2_000_000;
const EXEC_TIMEOUT_MS = 6000;
const OUT_MAX = 12 * 1024 * 1024;

/** adb candidates, in order, for a given environment. */
export function adbCandidates({ setting = "", env = process.env, platform = process.platform, home = homedir() } = {}) {
  const s = String(setting ?? "").trim();
  if (s) return [s];
  const out = [];
  for (const dir of String(env.PATH ?? "").split(platform === "win32" ? ";" : ":")) if (dir) out.push(join(dir, "adb"));
  if (env.ANDROID_HOME) out.push(join(env.ANDROID_HOME, "platform-tools", "adb"));
  if (env.ANDROID_SDK_ROOT) out.push(join(env.ANDROID_SDK_ROOT, "platform-tools", "adb"));
  if (platform === "darwin") out.push(join(home, "Library", "Android", "sdk", "platform-tools", "adb"));
  else out.push(join(home, "Android", "Sdk", "platform-tools", "adb"));
  return out;
}

/** The first candidate that exists, or null. */
export function resolveAdb(opts = {}, exists = existsSync) {
  return adbCandidates(opts).find((p) => exists(p)) ?? null;
}

/** Emulators in state `device` from `adb devices -l` (emulator-* serials only). */
export function parseDevices(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = /^(emulator-\d+)\s+(\S+)/.exec(line.trim());
    if (m && m[2] === "device") out.push(m[1]);
  }
  return out;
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

/** `ps` etime ([[dd-]hh:]mm:ss) to seconds, or null. */
export function parseEtime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(s ?? "").trim());
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
}

/**
 * Seconds the emulator for `avd` / `serial` has run, from `ps -axo etime,command` text. Only an
 * exact, single match counts: the process is qemu-system-* or emulator with `-avd <name>` or
 * `-port <n>` for the serial. Anything else is null — never a guess.
 */
export function runningSeconds(psText, avd, serial) {
  const port = /^emulator-(\d+)$/.exec(serial ?? "")?.[1];
  const hits = [];
  for (const raw of String(psText ?? "").split("\n")) {
    const m = /^\s*(\S+)\s+(.*)$/.exec(raw);
    if (!m) continue;
    const cmd = m[2];
    if (!/(?:^|\/)(?:qemu-system-[\w-]+|emulator(?:64-\w+)?)(?:\s|$)/.test(cmd)) continue;
    const byAvd = avd && new RegExp(`(?:^|\\s)-avd\\s+${avd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`).test(cmd);
    const byPort = port && new RegExp(`(?:^|\\s)-ports?\\s+${port}(?:[,\\s]|$)`).test(cmd);
    if (byAvd || byPort) hits.push(parseEtime(m[1]));
  }
  if (hits.length !== 1 || hits[0] == null) return null;
  return hits[0];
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

export function makeRun() {
  return (file, args, { binary = false } = {}) => new Promise((resolve) => {
    execFile(file, args, { timeout: EXEC_TIMEOUT_MS, maxBuffer: OUT_MAX, encoding: binary ? "buffer" : "utf8", windowsHide: true }, (err, stdout) => {
      resolve(err ? null : stdout);
    });
  });
}

const isPng = (b) => b && b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/**
 * One reading. `deps`: { run, exists, readFile, dataDir, platform, env, now }.
 * Ordinary states (no adb, no emulator) answer with a note, never throw.
 * @returns {Promise<{reading: object, status: {tone: string, text: string}}>}
 */
export async function readTile({ settings = {}, dataDir, run = makeRun(), exists = existsSync, platform = process.platform, env = process.env, now = Date.now() } = {}) {
  const adb = resolveAdb({ setting: settings.adb, env, platform }, exists);
  if (!adb) {
    const note = "adb not found — set its path in this plugin's settings";
    return { reading: { lines: [{ text: note, tone: "warn" }], frame: null, note }, status: { tone: "warn", text: note } };
  }
  const serials = parseDevices(await run(adb, ["devices", "-l"]));
  const wanted = String(settings.serial ?? "").trim();
  const serial = wanted ? (serials.includes(wanted) ? wanted : null) : serials[0] ?? null;
  if (!serial) {
    const note = wanted ? `${wanted} is not running.` : "No Android emulator is running.";
    return { reading: { lines: [], frame: null, note }, status: { tone: "ok", text: note } };
  }
  const lines = [];
  const avd = parseAvdName(await run(adb, ["-s", serial, "emu", "avd", "name"]));
  const model = String((await run(adb, ["-s", serial, "shell", "getprop", "ro.product.model"])) ?? "").trim();
  const head = [avd ?? serial, model].filter(Boolean).join(" · ");
  if (head) lines.push({ text: head });
  const fg = parseForeground(await run(adb, ["-s", serial, "shell", "dumpsys", "activity", "activities"]));
  if (fg) lines.push({ text: `Showing: ${fg.pkg}${fg.activity ? ` (${fg.activity})` : ""}` });
  const ps = await run("ps", ["-axo", "etime,command"]);
  const running = ps ? formatRunning(runningSeconds(ps, avd, serial)) : null;
  if (running) lines.push({ text: running });
  if (!wanted && serials.length > 1) lines.push({ text: `${serials.length} emulators running; showing ${serial} (choose one in Settings)`, tone: "dim" });

  let frame = null, note;
  const png = await run(adb, ["-s", serial, "exec-out", "screencap", "-p"], { binary: true });
  if (!isPng(png)) note = "The emulator's screen could not be read.";
  else {
    let bytes = null, mime = "image/jpeg";
    if (platform === "darwin" && dataDir) {
      try {
        mkdirSync(dataDir, { recursive: true });
        const inP = join(dataDir, "frame.png"), outP = join(dataDir, "frame.jpg");
        writeFileSync(inP, png);
        if (await run("sips", ["-Z", "800", "-s", "format", "jpeg", "-s", "formatOptions", "70", inP, "--out", outP]) !== null) bytes = readFileSync(outP);
        rmSync(inP, { force: true });
      } catch { bytes = null; }
    }
    if (!bytes && png.length <= FRAME_MAX) { bytes = png; mime = "image/png"; }
    if (bytes && bytes.length <= FRAME_MAX) frame = { mime, bytes: new Uint8Array(bytes), capturedAt: now };
    else note = "The emulator's screen is too large to show here.";
  }
  const out = { lines: lines.slice(0, 6), frame };
  if (note) out.note = note;
  return { reading: out, status: note ? { tone: "warn", text: note } : { tone: "ok", text: `Showing ${serial}${avd ? ` (${avd})` : ""}.` } };
}
