import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");

function copyDir(src, dest, filter = () => true) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to, filter);
    else if (filter(entry.name)) fs.copyFileSync(from, to);
  }
}

copyDir(path.join(root, "data"), path.join(dist, "data"));
copyDir(path.join(root, "assets"), path.join(dist, "assets"), (name) => name.startsWith("earth-"));

const swPath = path.join(dist, "sw.js");
if (fs.existsSync(swPath)) {
  const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(dist, "index.html"))).digest("hex").slice(0, 10);
  const sw = fs.readFileSync(swPath, "utf8").replace("orbital-static-v2.0.0", `orbital-static-${hash}`);
  fs.writeFileSync(swPath, sw);
}
console.log("Static data and Earth textures copied to dist/.");
