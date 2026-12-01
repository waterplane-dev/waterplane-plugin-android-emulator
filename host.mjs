/**
 * Android emulator tile — shows a running emulator's screen on a repo's card in waterplane.
 * READ-ONLY: it only runs `screencap`, `dumpsys`, `getprop` and `emu avd name` through adb;
 * it never sends input and never grabs the desktop screen. Picking which emulator to show (a tap on
 * the tile) changes only what this plugin reads.
 *
 * @typedef {import("../usmc/packages/shared/dist/plugin.js").HostPluginApi} HostPluginApi
 */
import { isSerial, loadPick, makeRun, readTile, savePick } from "./emulator.mjs";

/** @param {HostPluginApi} api */
export function activate(api) {
  const run = makeRun();
  let lastStatus = "";
  // The emulator picked on the tile (plugin API 2.14 `choose`): in memory and in this plugin's own
  // folder, so it survives a restart. It wins over the Settings field until that emulator is gone.
  let picked = loadPick(api.dataDir);
  api.tile({
    title: "Android emulator",
    read: async () => {
      const { reading, status, pickGone } = await readTile({ settings: api.settings(), dataDir: api.dataDir, picked, run });
      if (pickGone) { picked = null; savePick(api.dataDir, null); }
      const key = `${status.tone}|${status.text}`;
      if (key !== lastStatus) { lastStatus = key; api.setStatus(status); }
      return reading;
    },
    // Only a person's tap on the tile reaches this, with an id the last reading offered.
    choose: async (id) => {
      if (!isSerial(id)) throw new Error(`${String(id)} is not an emulator`);
      picked = id;
      savePick(api.dataDir, id);
    },
  });
}
