const fs = require("fs");
const path = require("path");

const allLinks = [];
(function walk(dir, depth) {
  if (depth > 40) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) {
      allLinks.push(p);
    } else if (e.isDirectory()) {
      walk(p, depth + 1);
    }
  }
})("/app", 0);

let fixed = 0;
let skipped = 0;
for (const p of allLinks) {
  let target;
  try {
    target = fs.readlinkSync(p);
  } catch {
    continue;
  }
  const normalized = target.replace(/\\/g, "/");
  const marker = "/.pnpm/";
  const idx = normalized.indexOf(marker);
  if (idx === -1) {
    if (target.startsWith("/")) skipped++;
    continue;
  }
  const pkg = normalized.slice(idx + marker.length).replace(/\/$/, "");
  const parent = path.dirname(p);
  // Locate the nearest node_modules ancestor — the .pnpm root for that tree.
  let nm = parent;
  while (path.basename(nm) !== "node_modules" && nm !== path.dirname(nm)) {
    nm = path.dirname(nm);
  }
  const rel = path.relative(parent, path.join(nm, ".pnpm", pkg));
  fs.unlinkSync(p);
  fs.symlinkSync(rel, p);
  fixed++;
}
console.log(`relinked=${fixed} skipped=${skipped} totalLinks=${allLinks.length}`);
