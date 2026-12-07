// The media script's temp folder. Its host gets a HOME of its own inside it, with a copy of the emulator
// console token (`adb emu …` needs it). The copy is a credential: cleanup removes it always, also with
// --debug, which keeps only the frames, screenshots and the host log.
import { rmSync } from "node:fs";
import { join } from "node:path";

export const TOKEN = ".emulator_console_auth_token";
export const homeOf = (work) => join(work, "home");
export const tokenCopyOf = (work) => join(homeOf(work), TOKEN);

export function cleanWork(work, { debug = false } = {}) {
  rmSync(tokenCopyOf(work), { force: true });
  if (!debug) rmSync(work, { recursive: true, force: true });
}
