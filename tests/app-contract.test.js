import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const app = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
const css = await readFile(new URL("../styles.css", import.meta.url), "utf8");

const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map((match) => match[1]);

test("every static app element lookup has a matching unique HTML id", () => {
  const unique = new Set(ids);
  assert.equal(unique.size, ids.length, "duplicate element ids make app lookups ambiguous");
  const referenced = [...app.matchAll(/\$\(["']([A-Za-z][\w-]*)["']\)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(referenced.filter((id) => !unique.has(id)))], [], "missing selectors");
});

test("the primary views and external scientific modules are wired in the document", () => {
  for (const id of ["tab-explore", "tab-monitor", "tab-analyze", "view-explore", "view-monitor", "view-analyze", "globe", "satelliteList", "sourceRows"]) {
    assert.ok(ids.includes(id), `${id} should be present in the page`);
  }
  assert.match(html, /"three"\s*:\s*"https:\/\/cdn\.jsdelivr\.net\/npm\/three@0\.187\.0/);
  assert.match(html, /"satellite\.js"\s*:\s*"https:\/\/cdn\.jsdelivr\.net\/npm\/satellite\.js@7\.2\.0/);
});

test("reduced-motion preferences are respected in the visual system", () => {
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});
