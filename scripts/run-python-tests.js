import { spawnSync } from "node:child_process";

const candidates = process.platform === "win32"
  ? [["py", "-3"], ["python",], ["python3"]]
  : [["python3"], ["python"]];
for (const [command, ...prefix] of candidates) {
  const probe = spawnSync(command, [...prefix, "--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0 || !/Python 3\./.test(probe.stdout + probe.stderr)) continue;
  const result = spawnSync(command, [...prefix, "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}
console.error("Python 3 is required to run snapshot tests.");
process.exit(1);
