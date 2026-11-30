/**
 * Android emulator tile — shows a running emulator's screen on waterplane's main phone view.
 * READ-ONLY: it only runs `screencap`, `dumpsys`, `getprop` and `emu avd name` through adb;
 * it never sends input and never grabs the desktop screen.
 *
 * @typedef {import("../usmc/packages/shared/dist/plugin.js").HostPluginApi} HostPluginApi
 */
import { makeRun, readTile } from "./emulator.mjs";

/** @param {HostPluginApi} api */
export function activate(api) {
  const run = makeRun();
  let lastStatus = "";
  api.tile({
    title: "Android emulator",
    read: async () => {
      const { reading, status } = await readTile({ settings: api.settings(), dataDir: api.dataDir, run });
      const key = `${status.tone}|${status.text}`;
      if (key !== lastStatus) { lastStatus = key; api.setStatus(status); }
      return reading;
    },
  });
}
