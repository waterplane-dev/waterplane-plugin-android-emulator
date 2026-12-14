// Which waterplane checkout dev tooling may load code from (`npm run media`, the contract test in
// test/load.test.mjs). Never a guess: WATERPLANE_REPO when set, else the ONE sibling directory of this
// checkout that holds `marker`, belongs to the current user and is writable by nobody else. Several
// matches, or none, or a platform that cannot tell the owner (native Windows), is a problem the caller
// reports (the media script stops, the contract test skips).
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * `uid` null = this platform cannot say who owns a directory (native Windows has no `process.getuid`): then
 * no sibling is looked at and WATERPLANE_REPO is required. A sibling that group or others may write into is
 * not the owner's alone and is never chosen either.
 * @returns {{ path: string, how: string } | { problem: string }}
 */
export function findWaterplane({ marker, env = process.env, self = SELF, readdir = readdirSync, exists = existsSync, stat = statSync, uid = process.getuid?.() ?? null } = {}) {
  if (env.WATERPLANE_REPO) return { path: resolve(env.WATERPLANE_REPO), how: "WATERPLANE_REPO" };
  if (uid === null) return { problem: `this platform cannot check who owns a sibling directory, so none is used: set WATERPLANE_REPO to the waterplane checkout with ${marker}` };
  const parent = dirname(self);
  let names = [];
  try { names = readdir(parent); } catch {}
  const holding = names.map((n) => join(parent, n)).filter((d) => d !== self && exists(join(d, marker)));
  const ownedAlone = (d) => { try { const st = stat(d); return st.uid === uid && !(st.mode & 0o022); } catch { return false; } };
  const mine = holding.filter(ownedAlone);
  const foreign = holding.length - mine.length;
  const ignored = foreign ? ` (${foreign} more belong${foreign === 1 ? "s" : ""} to another user or ${foreign === 1 ? "is" : "are"} writable by others, and ${foreign === 1 ? "is" : "are"} ignored)` : "";
  if (mine.length === 1) return { path: mine[0], how: `the only sibling with ${marker}${ignored}` };
  if (mine.length > 1) return { problem: `${mine.length} sibling directories hold ${marker} (${mine.join(", ")}): set WATERPLANE_REPO to the one to use` };
  return { problem: `no waterplane checkout with ${marker} next to ${self}${ignored}: set WATERPLANE_REPO` };
}
