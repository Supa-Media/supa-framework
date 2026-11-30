"use strict";

/**
 * `forbidden` in architecture.config.json: paths that must not be tracked,
 * and text that must not appear in tracked files. Driven as a subprocess
 * against real temp git repos, like architecture-check.test.js.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const CLI = path.join(__dirname, "..", "src", "architecture-check", "cli.js");

function git(dir, args) {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-forbidden-test-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  return dir;
}

function write(dir, relPath, text) {
  const abs = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

function writeConfig(dir, forbidden) {
  write(dir, "architecture.config.json", JSON.stringify({ thresholds: { warn: 500, review: 700, max: 1000 }, forbidden }, null, 2) + "\n");
}

function commitAll(dir, message) {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
}

function run(dir, args = []) {
  const result = spawnSync("node", [CLI, "--json", ...args], { cwd: dir, encoding: "utf8" });
  let findings = [];
  try {
    findings = JSON.parse(result.stdout).findings || [];
  } catch {
    findings = [];
  }
  return { status: result.status, findings, stdout: result.stdout, stderr: result.stderr };
}

const errors = (findings) => findings.filter((f) => f.level === "error");

const LEGACY = { reason: "Legacy code lives in its own repository.", paths: ["legacy/**"] };
const NAMES = {
  reason: "Nothing here names the legacy code.",
  content: "legacy/|@acme/legacy\\b",
  except: ["docs/history.md"],
};

test("a tracked file under a forbidden path fails, and names the entry's reason", () => {
  const dir = makeRepo();
  writeConfig(dir, [LEGACY]);
  write(dir, "legacy/a/b.js", "x\n");
  write(dir, "src/ok.js", "y\n");
  commitAll(dir, "init");
  const { status, findings } = run(dir);
  assert.equal(status, 1);
  const errs = errors(findings);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].path, "legacy/a/b.js");
  assert.match(errs[0].message, /Legacy code lives in its own repository/);
});

test("a tree with nothing forbidden passes", () => {
  const dir = makeRepo();
  writeConfig(dir, [LEGACY, NAMES]);
  write(dir, "src/ok.js", "const x = require('./y');\n");
  commitAll(dir, "init");
  const { status, findings } = run(dir);
  assert.equal(status, 0, JSON.stringify(findings));
});

test("forbidden text fails with the file and line, and `except` exempts a file", () => {
  const dir = makeRepo();
  writeConfig(dir, [NAMES]);
  write(dir, "src/a.js", "one\nimport x from '@acme/legacy';\nthree\n");
  write(dir, "docs/history.md", "We once had legacy/ here.\n");
  write(dir, "src/b.js", "@acme/legacyish is a different package\n");
  commitAll(dir, "init");
  const { status, findings } = run(dir);
  assert.equal(status, 1);
  const errs = errors(findings);
  assert.equal(errs.length, 1, JSON.stringify(errs));
  assert.equal(errs[0].path, "src/a.js");
  assert.match(errs[0].message, /line 2/);
});

test("`in` limits where text is checked", () => {
  const dir = makeRepo();
  writeConfig(dir, [{ ...NAMES, except: [], in: ["src/**"] }]);
  write(dir, "README.md", "legacy/ is mentioned here\n");
  write(dir, "src/a.js", "fine\n");
  commitAll(dir, "init");
  assert.equal(run(dir).status, 0);
  write(dir, "src/a.js", "// see legacy/x\n");
  commitAll(dir, "add");
  assert.equal(run(dir).status, 1);
});

test("`exclude` does not hide a file from `forbidden`", () => {
  const dir = makeRepo();
  write(dir, "architecture.config.json", JSON.stringify({ exclude: ["legacy/**", "src/**"], forbidden: [LEGACY, NAMES] }) + "\n");
  write(dir, "legacy/a.js", "x\n");
  write(dir, "src/a.js", "import '@acme/legacy';\n");
  commitAll(dir, "init");
  const errs = errors(run(dir).findings);
  assert.deepEqual(errs.map((e) => e.path).sort(), ["legacy/a.js", "src/a.js"]);
});

test("the config file itself is never checked for forbidden text", () => {
  const dir = makeRepo();
  writeConfig(dir, [NAMES]);
  commitAll(dir, "init");
  assert.equal(run(dir).status, 0);
});

test("a malformed entry is a config error", () => {
  const cases = [
    [{ paths: ["x/**"] }, /reason/],
    [{ reason: "r" }, /paths.*content/],
    [{ reason: "r", content: "(" }, /not a valid regular expression/],
    [{ reason: "r", paths: [""] }, /paths/],
    [{ reason: "r", content: "x", in: "src" }, /in/],
  ];
  for (const [entry, pattern] of cases) {
    const dir = makeRepo();
    writeConfig(dir, [entry]);
    commitAll(dir, "init");
    const { status, findings } = run(dir);
    assert.equal(status, 1, JSON.stringify(entry));
    assert.ok(
      errors(findings).some((f) => pattern.test(f.message)),
      `${JSON.stringify(entry)} → ${JSON.stringify(findings)}`
    );
  }
});

test("under --base, removing or loosening a forbidden entry fails without --allow-forbidden-change", () => {
  const dir = makeRepo();
  writeConfig(dir, [LEGACY, NAMES]);
  write(dir, "src/ok.js", "ok\n");
  commitAll(dir, "base");
  git(dir, ["branch", "-q", "base"]);

  writeConfig(dir, [NAMES]);
  commitAll(dir, "drop one");
  let result = run(dir, ["--base", "base"]);
  assert.equal(result.status, 1);
  assert.ok(errors(result.findings).some((f) => /POLICY CHANGE: forbidden entry removed or changed/.test(f.message)));

  result = run(dir, ["--base", "base", "--allow-forbidden-change"]);
  assert.equal(result.status, 0, JSON.stringify(result.findings));
});

test("under --base, adding a forbidden entry is allowed", () => {
  const dir = makeRepo();
  writeConfig(dir, [LEGACY]);
  write(dir, "src/ok.js", "ok\n");
  commitAll(dir, "base");
  git(dir, ["branch", "-q", "base"]);
  writeConfig(dir, [LEGACY, NAMES]);
  commitAll(dir, "tighten");
  assert.equal(run(dir, ["--base", "base"]).status, 0);
});
