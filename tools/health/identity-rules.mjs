// Prints how many regex literals in the plugin's source (not tests) encode what an emulator is: its
// serial (`emulator-<port>`) or its program (`qemu-system-*`, `emulator`). One copy each (2) is the floor;
// every extra copy is a place that can disagree with the others about which emulator is meant.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const root = new URL("../..", import.meta.url).pathname;
let n = 0;
for (const f of readdirSync(root).filter((f) => f.endsWith(".mjs"))) {
  for (const line of readFileSync(join(root, f), "utf8").split("\n")) {
    if (/^\s*(\/\/|\*|\/\*\*)/.test(line)) continue;
    for (const re of line.match(/\/(?:\\.|[^/\n])+\/[gimsuy]*/g) ?? []) if (/emulator-\\d|emulator-\(|qemu-system/.test(re)) n++;
  }
}
console.log(n);
