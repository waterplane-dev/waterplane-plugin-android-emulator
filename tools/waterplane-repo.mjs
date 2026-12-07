// Which waterplane checkout dev tooling may load code from (`npm run media`, the contract test in
// test/load.test.mjs). Never a guess: WATERPLANE_REPO when set, else the ONE sibling directory of this
// checkout that holds `marker` and belongs to the current user. Several matches, or none, is a problem
// the caller reports (the media script stops, the contract test skips).
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * @returns {{ path: string, how: string } | { problem: string }}
 */
export function findWaterplane({ marker, env = process.env, self = SELF, readdir = readdirSync, exists = existsSync, stat = statSync, uid = process.getuid?.() } = {}) {
  if (env.WATERPLANE_REPO) return { path: resolve(env.WATERPLANE_REPO), how: "WATERPLANE_REPO" };
  const parent = dirname(self);
  let names = [];
  try { names = readdir(parent); } catch {}
  const holding = names.map((n) => join(parent, n)).filter((d) => d !== self && exists(join(d, marker)));
  const ownedBy = (d) => { try { return uid === undefined || stat(d).uid === uid; } catch { return false; } };
  const mine = holding.filter(ownedBy);
  const foreign = holding.length - mine.length;
  const ignored = foreign ? ` (${foreign} more belong${foreign === 1 ? "s" : ""} to another user and ${foreign === 1 ? "is" : "are"} ignored)` : "";
  if (mine.length === 1) return { path: mine[0], how: `the only sibling with ${marker}${ignored}` };
  if (mine.length > 1) return { problem: `${mine.length} sibling directories hold ${marker} (${mine.join(", ")}): set WATERPLANE_REPO to the one to use` };
  return { problem: `no waterplane checkout with ${marker} next to ${self}${ignored}: set WATERPLANE_REPO` };
}
