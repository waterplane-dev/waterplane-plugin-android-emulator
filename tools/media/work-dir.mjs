// The media script's temp folder. Its host gets a HOME of its own inside it, with a copy of the emulator
// console token (`adb emu …` needs it). The copy is a credential: cleanup removes it always, also with
// --debug, which keeps only the frames, screenshots and the host log; guardWork makes that hold for every
// way the script ends.
import { rmSync } from "node:fs";
import { join } from "node:path";

export const TOKEN = ".emulator_console_auth_token";
export const homeOf = (work) => join(work, "home");
export const tokenCopyOf = (work) => join(homeOf(work), TOKEN);

export const removeTokenCopy = (work) => rmSync(tokenCopyOf(work), { force: true });

export function cleanWork(work, { debug = false } = {}) {
  removeTokenCopy(work);
  if (!debug) rmSync(work, { recursive: true, force: true });
}

/**
 * Every way the script can end, not only Ctrl-C: `cleanup` (async) runs on SIGINT, a closed terminal
 * (SIGHUP), kill (SIGTERM) and an error nobody caught, once, and the process then exits. And whatever ends
 * the process, the token copy is removed in a synchronous `exit` handler. (kill -9 runs nothing; on native
 * Windows a kill cannot be caught either.)
 */
export function guardWork(work, cleanup, proc = process) {
  proc.on("exit", () => { try { removeTokenCopy(work); } catch {} });
  let ending = false;
  const end = (code) => async () => {
    if (ending) return;
    ending = true;
    try { await cleanup(); } catch {} finally { proc.exit(code); }
  };
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) proc.on(sig, end(code));
  proc.on("uncaughtException", (e) => { console.error(e); end(1)(); });
}
