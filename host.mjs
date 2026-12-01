/**
 * Android emulator tile — shows a running emulator's screen on a repo's card in waterplane.
 * It reads through adb (`screencap`, `dumpsys`, `getprop`, `emu avd name`) and never sends input or grabs
 * the desktop screen. ONE button changes anything: `shutdown` (`adb -s <serial> emu kill` on the emulator
 * the tile shows). It is a person's tap only — handled in `api.on("action")`, never `api.handle`, a route
 * or a hook, and no `answers` are declared — and the manifest asks for two taps (`confirm`, API 2.15).
 * Picking which emulator to show (a tap on the tile) changes only what this plugin reads.
 *
 * @typedef {import("../usmc/packages/shared/dist/plugin.js").HostPluginApi} HostPluginApi
 */
import { isSerial, loadPick, makeRun, readTile, savePick, shutdownShown } from "./emulator.mjs";

/** @param {HostPluginApi} api @param {{run?: Function, exists?: Function}} [opts] test seams */
export function activate(api, opts = {}) {
  const run = opts.run ?? makeRun();
  const deps = opts.exists ? { exists: opts.exists } : {};
  let lastStatus = "";
  // The emulator picked on the tile (plugin API 2.14 `choose`): in memory and in this plugin's own
  // folder, so it survives a restart. It wins over the Settings field until that emulator is gone.
  let picked = loadPick(api.dataDir);
  // The emulator the last reading showed: what "Shut down this emulator" acts on. Undefined = no reading
  // yet in this run, null = the last reading showed none.
  let shown;
  api.on("action", async (e) => {
    if (e.action !== "shutdown") return { ok: false, message: "That button is not known." };
    return shutdownShown({ settings: api.settings(), shown, picked, run, ...deps });
  });
  api.tile({
    title: "Android emulator",
    actions: ["shutdown"],
    read: async () => {
      const r = await readTile({ settings: api.settings(), dataDir: api.dataDir, picked, run, ...deps });
      if (r.pickGone) { picked = null; savePick(api.dataDir, null); }
      shown = r.shown;
      const key = `${r.status.tone}|${r.status.text}`;
      if (key !== lastStatus) { lastStatus = key; api.setStatus(r.status); }
      return r.reading;
    },
    // Only a person's tap on the tile reaches this, with an id the last reading offered.
    choose: async (id) => {
      if (!isSerial(id)) throw new Error(`${String(id)} is not an emulator`);
      picked = id;
      savePick(api.dataDir, id);
    },
  });
}
