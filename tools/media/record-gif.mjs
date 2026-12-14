#!/usr/bin/env node
// Records media/tile.gif (and media/tile.mp4): the tile on a repo's card on waterplane's Home screen.
//   npm run media            (add --debug to keep the frames and the host log in a temp folder; the copied
//                             emulator console token is removed either way)
// Needs: a built waterplane checkout: WATERPLANE_REPO, or the only one next to this checkout, with Playwright in its
// node_modules, ffmpeg, and the Android SDK (ANDROID_HOME, or ~/Library/Android/sdk | ~/Android/Sdk).
// It boots two AVDs of its own (AVD_A, AVD_B below; override with MEDIA_AVDS="a,b"), starts an ISOLATED
// waterplane host (temp state dir, free port, loopback) that loads this plugin, makes a fictional repo
// "demo-app", films the tile, and shuts down only the emulators it started. Emulators that were already
// running are listed on the tile too but are never picked, filmed or shut down.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findWaterplane } from "../waterplane-repo.mjs";
import { TOKEN, cleanWork, guardWork, homeOf, tokenCopyOf } from "./work-dir.mjs";

const log = (...a) => console.log("[media]", ...a);
const PLUGIN = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// The waterplane checkout whose code this script runs: WATERPLANE_REPO, else the ONE sibling of this checkout
// that holds a built host and belongs to you; never a guess between several.
const found = findWaterplane({ marker: "packages/host/dist/main.js" });
if (found.problem) throw new Error(found.problem);
const WP = found.path;
log(`waterplane checkout: ${WP} (${found.how})`);
const DEBUG = process.argv.includes("--debug");
const [AVD_A, AVD_B] = (process.env.MEDIA_AVDS ?? "wp_demo2,wp_p8pro_2").split(",");
const PORT_A = 5560, PORT_B = 5562; // emulator console ports (serial emulator-<port>)
const FPS = 8, WIDTH = 300, MAX_BYTES = 2 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), "Library/Android/sdk"), join(homedir(), "Android/Sdk")]
  .find((p) => p && existsSync(join(p, "platform-tools"))) ?? null;
if (!sdk) throw new Error("Android SDK not found (set ANDROID_HOME)");
const ADB = join(sdk, "platform-tools/adb"), EMU = join(sdk, "emulator/emulator");
const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "ffmpeg"].find((f) => { try { execFileSync(f, ["-version"], { stdio: "ignore" }); return true; } catch { return false; } });
if (!ffmpeg) throw new Error("ffmpeg not found (brew install ffmpeg)");
if (!existsSync(join(WP, "packages/host/dist/main.js"))) throw new Error("no built waterplane checkout at the path above (set WATERPLANE_REPO, run its build)");

// The brand module of the checkout names the env knobs and isolates tmux in a socket dir of its own.
const brand = await import(pathToFileURL(join(WP, "scripts/lib-brand.mjs")).href);
const { E, rootEnv, PLUGIN_MANIFEST } = brand;
const wpRequire = createRequire(join(WP, "package.json"));
const { WebSocket } = wpRequire("ws");
const { chromium } = wpRequire("playwright");

const adb = (args, o = {}) => execFileSync(ADB, args, { encoding: "utf8", timeout: 20_000, ...o });
const running = () => adb(["devices"]).split("\n").slice(1).filter((l) => /\tdevice$/.test(l)).map((l) => l.split("\t")[0]);
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });

const started = []; // [{ serial, proc }] — the only emulators this script may shut down
const work = mkdtempSync(join(tmpdir(), "wp-media-"));
let host = null;
async function cleanup() {
  try { host?.kill("SIGTERM"); } catch {}
  for (const { serial, proc } of started) {
    try { adb(["-s", serial, "emu", "kill"], { stdio: "pipe" }); } catch {} // already gone when the filmed button shut it down
    setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} }, 8000).unref();
  }
  cleanWork(work, { debug: DEBUG }); // the token copy goes always; --debug keeps only frames and the host log
}
guardWork(work, cleanup); // Ctrl-C, a closed terminal, kill, an uncaught error: same cleanup; the token copy goes at every exit

async function bootEmulator(avd, port) {
  const serial = `emulator-${port}`;
  if (running().includes(serial)) throw new Error(`${serial} is already running and not ours; free that port`);
  const proc = spawn(EMU, ["-avd", avd, "-port", String(port), "-no-snapshot-save", "-no-window", "-no-audio", "-no-boot-anim"], { stdio: "ignore", detached: false });
  started.push({ serial, proc });
  const t0 = Date.now();
  while (Date.now() - t0 < 240_000) {
    await sleep(3000);
    try { if (running().includes(serial) && adb(["-s", serial, "shell", "getprop", "sys.boot_completed"]).trim() === "1") break; } catch {}
  }
  if (!running().includes(serial) || adb(["-s", serial, "shell", "getprop", "sys.boot_completed"]).trim() !== "1") throw new Error(`${avd} did not finish booting in 4 minutes`);
  return serial;
}

async function main() {
  const before = running();
  log("emulators already running (left alone):", before.join(", ") || "none");
  log("booting", AVD_A, AVD_B);
  const [serialA, serialB] = await Promise.all([bootEmulator(AVD_A, PORT_A), bootEmulator(AVD_B, PORT_B)]);
  for (const s of [serialA, serialB]) { adb(["-s", s, "shell", "input", "keyevent", "KEYCODE_HOME"]); }
  // Give each emulator a visibly different screen: open the system Settings on A, the clock-free launcher on B.
  adb(["-s", serialA, "shell", "am", "start", "-a", "android.settings.SETTINGS"]);
  await sleep(4000);

  // ── An isolated host: temp root + state dir, free loopback port, this plugin from plugin-paths.json ──
  const ROOT = join(work, "root"), CONFIG = join(work, "config"), HOME = homeOf(work);
  for (const d of [ROOT, CONFIG, HOME]) mkdirSync(d, { recursive: true });
  // The host runs with a HOME of its own (nothing of the real one is read or written), but `adb emu ...` needs the
  // emulator console's token, which lives in the real HOME: a copy of just that file (a symlink is not accepted),
  // removed by cleanup() always, also with --debug, and at every exit (guardWork).
  const token = join(homedir(), TOKEN);
  if (existsSync(token)) { copyFileSync(token, tokenCopyOf(work)); chmodSync(tokenCopyOf(work), 0o600); }
  writeFileSync(join(CONFIG, "plugin-paths.json"), JSON.stringify({ paths: [PLUGIN] }));
  const port = await freePort();
  const env = {
    ...process.env, HOME, [E.PREFLIGHT]: "0", [E.PORT]: String(port), [E.HOST]: "127.0.0.1",
    ...rootEnv(ROOT), [E.CONFIG_DIR]: CONFIG, [E.CLAUDE_BIN]: join(WP, "scripts/claude-stub.sh"), ANDROID_HOME: sdk,
  };
  host = spawn("node", [join(WP, "packages/host/dist/main.js")], { env, cwd: WP, stdio: ["ignore", "pipe", "pipe"] });
  let hostLog = "";
  host.stdout.on("data", (d) => (hostLog += d)); host.stderr.on("data", (d) => (hostLog += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + "/")).ok) break; } catch {}
    if (i > 120) throw new Error("the isolated host did not come up:\n" + hostLog.slice(-1500));
    await sleep(500);
  }
  await sleep(1500);
  const post = (p, body) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const repo = await post("/api/repo", { name: "demo-app" });
  if (!repo.path) throw new Error("could not create the demo repo: " + JSON.stringify(repo));
  execFileSync("git", ["init", "-q"], { cwd: repo.path }); // harmless if the host already did

  // ── One WebSocket: pin the tile to emulator A, start a session that uses it ──
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  let plugins = null;
  ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.t === "plugin.list") plugins = m.plugins; });
  await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
  const send = (m) => ws.send(JSON.stringify(m));
  send({ t: "hello", protocol: 1 });
  const until = async (c, ms = 15_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (c()) return true; await sleep(100); } return false; };
  await until(() => plugins?.some((p) => p.manifest.id === "android-emulator"));
  const me = plugins?.find((p) => p.manifest.id === "android-emulator");
  if (!me || me.state !== "active") throw new Error("the host did not load the plugin: " + JSON.stringify(me ?? plugins?.map((p) => [p.manifest.id, p.state, p.error])) + "\n" + hostLog.slice(-1500));
  send({ t: "plugin.set", id: "android-emulator", values: { adb: ADB, serial: serialA } });
  const on = await post("/api/plugin-tile/android-emulator/repo", { repo: repo.path, on: true });
  if (!on.ok) throw new Error("could not switch the tile on: " + JSON.stringify(on));
  let sid = null;
  ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.t === "session.created") sid = m.session.id; });
  send({ t: "session.create", cwd: repo.path, cols: 80, rows: 24 });
  await until(() => sid);
  send({ t: "session.attach", id: sid });
  await sleep(500);
  send({ t: "session.input", id: sid, data: `${ADB} -s ${serialA} logcat -s demo\r` });

  // ── Film Home: a phone-width page, the repo card cropped out of it ──
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark", reducedMotion: "reduce", locale: "en-US" });
  const page = await ctx.newPage();
  await page.goto(base + "/");
  const tile = page.locator('[data-tile="android-emulator"]');
  await tile.waitFor({ timeout: 30_000 });
  const chipsDrawn = page.getByRole("button", { name: new RegExp(`${serialB}|${AVD_B}`) }).first().waitFor({ timeout: 30_000 });
  // Wait for the first picture and the "Used by" line.
  await page.locator('[data-tile="android-emulator"] img').first().waitFor({ timeout: 30_000 });
  await page.getByText(/Used by/).first().waitFor({ timeout: 30_000 }).catch(() => log("note: no 'Used by' line appeared"));
  if (DEBUG) await page.screenshot({ path: join(work, "page.png") });

  const frames = join(work, "frames"); mkdirSync(frames);
  // Every frame is the same box (the tile's height, the page's width). Scene 1 films the tile where it sits on
  // the card; scene 2 films the bottom of the enlarged picture's sheet, where the button and its answers are.
  const VH = 900;
  await chipsDrawn;
  await sleep(1500);
  const box = await tile.boundingBox();
  const H = Math.ceil(box.height) + 24;
  let clip = { x: 0, y: Math.max(0, box.y - 6), width: 390, height: H };
  let n = 0, capturing = true, paused = false;
  const grab = async () => { if (paused) return sleep(30); await page.screenshot({ path: join(frames, `f${String(n++).padStart(5, "0")}.png`), clip }); };
  const t0 = Date.now();
  const loop = (async () => { while (capturing) { await grab(); } })();
  const hold = (s) => sleep(s * 1000);
  const chip = (serial, avd) => page.getByRole("button", { name: new RegExp(`${serial}|${avd}`) }).last();

  await hold(3);
  await chip(serialB, AVD_B).click(); await hold(3);          // pick the other emulator (one this script started)
  paused = true;                                               // cut to the enlarged picture's sheet, scrolled to its button
  await page.getByRole("button", { name: /enlarge/i }).first().click(); await hold(1);
  const shut = page.getByRole("button", { name: /Shut down this emulator/i }).first();
  await shut.scrollIntoViewIfNeeded();
  await page.evaluate(() => { for (const el of document.querySelectorAll("*")) if (el.scrollHeight > el.clientHeight + 20 && getComputedStyle(el).overflowY !== "visible") el.scrollTop = el.scrollHeight; });
  await hold(0.6);
  clip = { x: 0, y: VH - H, width: 390, height: H };
  paused = false; await hold(1.5);
  if (DEBUG) await page.screenshot({ path: join(work, "sheet.png") });
  await shut.click(); await hold(2.2);                          // tap 1: the question
  await page.getByRole("button", { name: /Shut down the emulator shown/i }).first().click(); await hold(3.5); // tap 2: it shuts down
  if (DEBUG) await page.screenshot({ path: join(work, "after.png") });
  capturing = false; await loop;
  const secs = (Date.now() - t0) / 1000;
  log(`${n} frames in ${secs.toFixed(1)} s`);
  await browser.close(); ws.close();

  // ── Encode: palette pass, loop forever; mp4 beside it ──
  const fps = (n / secs).toFixed(2);
  mkdirSync(join(PLUGIN, "media"), { recursive: true });
  const gif = join(PLUGIN, "media/tile.gif"), mp4 = join(PLUGIN, "media/tile.mp4");
  const scale = `scale=${WIDTH}:-1:flags=lanczos`;
  execFileSync(ffmpeg, ["-y", "-v", "error", "-framerate", fps, "-i", join(frames, "f%05d.png"), "-filter_complex",
    `${scale},split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, "-r", String(FPS), "-loop", "0", gif]);
  execFileSync(ffmpeg, ["-y", "-v", "error", "-framerate", fps, "-i", join(frames, "f%05d.png"), "-vf", `scale=${WIDTH * 2}:-2:flags=lanczos,format=yuv420p`, "-c:v", "libx264", "-crf", "26", "-movflags", "+faststart", mp4]);
  const size = statSync(gif).size;
  log(`wrote media/tile.gif (${(size / 1024).toFixed(0)} KB) and media/tile.mp4 (${(statSync(mp4).size / 1024).toFixed(0)} KB)`);
  if (size > MAX_BYTES) throw new Error(`tile.gif is ${size} bytes, over the ${MAX_BYTES} cap`);
}

main().then(async () => { await cleanup(); process.exit(0); }, async (e) => { console.error(e.message || e); await cleanup(); process.exit(1); });
