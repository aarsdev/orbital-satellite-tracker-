import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = await readFile(path.join(root, "src/index.html"), "utf8");
const css = await readFile(path.join(root, "src/styles/tokens.css"), "utf8");

const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]);
const idSet = new Set(ids);

async function listJs(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await listJs(full));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

test("HTML element IDs are unique and all core views and controls exist", () => {
  assert.equal(new Set(ids).size, ids.length, "duplicate IDs make lookups ambiguous");
  for (const required of [
    "tab-tracker", "tab-passes", "tab-environment",
    "view-tracker", "view-passes", "view-environment",
    "globeMount", "catalogList", "catalogSearch", "groundMapCanvas",
    "skyplotSvgWrap", "solarWindChart", "kpChart", "xrayChart",
    "commandModal", "settingsModal", "tleModal", "compareDrawer",
  ]) assert.ok(idSet.has(required), `${required} must be present`);
});

test("every static $(id) lookup across UI modules resolves to a real HTML id", async () => {
  const files = await listJs(path.join(root, "src"));
  const dynamicIds = new Set(["loadMoreRowsBtn", "miniChangeObserver"]);
  const missing = new Set();
  for (const file of files) {
    const source = await readFile(file, "utf8");
    for (const match of source.matchAll(/\$\(["']([A-Za-z][\w-]*)["']\)/g)) {
      if (!idSet.has(match[1]) && !dynamicIds.has(match[1])) missing.add(`${match[1]} (${path.relative(root, file)})`);
    }
  }
  assert.deepEqual([...missing], [], `missing element IDs: ${[...missing].join(", ")}`);
});

test("root native ESM entry wires import map, src modules, and styles", async () => {
  const rootHtml = await readFile(path.join(root, "index.html"), "utf8");
  assert.match(rootHtml, /type="importmap"/);
  assert.match(rootHtml, /src="\.\/src\/main\.js"/);
  for (const css of ["tokens.css", "layout.css", "components.css"]) {
    assert.ok(rootHtml.includes(`./src/styles/${css}`), `root entry should link ${css}`);
  }
});

test("no placeholder href links, reduced motion supported, and PWA manifest linked", () => {
  assert.doesNotMatch(html, /href=["']#["']/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(html, /rel="manifest"/);
  assert.match(html, /<meta name="viewport"/);
});
