// leak_scan.sh --gate must block what git could push and ignore what it never will.
// Each case builds a throwaway repo, so the scanner runs exactly as the pre-push hook runs it.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, unlinkSync, symlinkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCANNER = join(ROOT, "plugins/skill-anonymizer/scripts/leak_scan.sh");
const TERM = "acmeclientco";
const FIG = "250000";

let work, terms;

function git(dir, ...args) {
  execFileSync("git", ["-c", "init.templateDir=", "-c", "protocol.file.allow=always", "-c", "init.defaultBranch=main", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: dir,
    stdio: "ignore",
  });
}

function repo(name, { gitRepo = true } = {}) {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  if (gitRepo) {
    git(dir, "init", "-q");
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n.venv/\n");
    writeFileSync(join(dir, "README.md"), "clean\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
  }
  return dir;
}

function scan(dir, ...flags) {
  return scanWith(terms, dir, ...flags);
}
function scanWith(termsFile, dir, ...flags) {
  const r = spawnSync("bash", [SCANNER, dir, ...flags, "-t", termsFile, "-n", FIG], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}

before(() => {
  work = mkdtempSync(join(tmpdir(), "leak-gate-"));
  terms = join(work, "terms.txt");
  writeFileSync(terms, `${TERM}\n`);
});
after(() => rmSync(work, { recursive: true, force: true }));

describe("leak_scan.sh --gate scans only what git could push", () => {
  it("passes when the only hit is inside an ignored folder", () => {
    const d = repo("ignored-only");
    mkdirSync(join(d, "node_modules/dep"), { recursive: true });
    writeFileSync(join(d, "node_modules/dep/index.js"), `const x = "${TERM.toUpperCase()}Map";\n`);
    const r = scan(d, "--gate");
    assert.equal(r.code, 0, `ignored dependency text must not block a push:\n${r.out}`);
  });

  it("blocks a client term in a tracked file", () => {
    const d = repo("tracked");
    writeFileSync(join(d, "notes.md"), `call with ${TERM} on Monday\n`);
    git(d, "add", "notes.md");
    git(d, "commit", "-q", "-m", "notes");
    const r = scan(d, "--gate");
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /\.\/notes\.md:1:/, "the hit must be reported with its path");
  });

  it("blocks a client term in an untracked file that is not ignored", () => {
    const d = repo("untracked");
    writeFileSync(join(d, "draft.md"), `${TERM}\n`);
    assert.equal(scan(d, "--gate").code, 1, "a file `git add -A` would sweep in must still block");
  });

  it("blocks a client figure, separator-tolerant, in a tracked file", () => {
    const d = repo("figure");
    writeFileSync(join(d, "mock.js"), "const budget = 250,000;\n");
    git(d, "add", "mock.js");
    git(d, "commit", "-q", "-m", "mock");
    assert.equal(scan(d, "--gate").code, 1);
  });

  it("still blocks when the file list is large enough for xargs to split it", () => {
    const d = repo("many");
    mkdirSync(join(d, "many"));
    for (let i = 0; i < 6000; i++) writeFileSync(join(d, "many", `f${String(i).padStart(5, "0")}.txt`), "x\n");
    writeFileSync(join(d, "many", "f05999.txt"), `${TERM}\n`);
    assert.equal(scan(d, "--gate").code, 1, "a hit in a later xargs batch must not be lost");
  });

  it("is not thrown by a tracked file deleted from the working tree", () => {
    const d = repo("deleted");
    writeFileSync(join(d, "gone.md"), "bye\n");
    writeFileSync(join(d, "kept.md"), `${TERM}\n`);
    git(d, "add", ".");
    git(d, "commit", "-q", "-m", "two");
    unlinkSync(join(d, "gone.md"));
    assert.equal(scan(d, "--gate").code, 1);
  });

  it("falls back to scanning the whole folder outside a git repo", () => {
    const d = repo("plain", { gitRepo: false });
    mkdirSync(join(d, "node_modules"));
    writeFileSync(join(d, "node_modules/a.js"), `${TERM}\n`);
    assert.equal(scan(d, "--gate").code, 1);
  });

  it("full audit mode (no --gate) still scans ignored folders", () => {
    const d = repo("full-mode");
    mkdirSync(join(d, ".venv"));
    writeFileSync(join(d, ".venv/lib.py"), `${TERM}\n`);
    const r = scan(d);
    assert.notEqual(r.code, 0, `the manual audit must stay whole-folder:\n${r.out}`);
    assert.match(r.out, /\.venv\/lib\.py/);
  });
});

describe("leak_scan.sh --gate keeps every ignored file git has committed, and fails safe", () => {
  it("blocks data that was committed and then untracked and ignored", () => {
    // The regression a files-only gate would ship: `git rm --cached` + .gitignore leaves the
    // file on disk but ignored, while the unpushed commit that added it still goes out.
    const d = repo("untracked-later");
    writeFileSync(join(d, "data.csv"), `client ${TERM}\n`);
    git(d, "add", "data.csv");
    git(d, "commit", "-q", "-m", "add data");
    git(d, "rm", "-q", "--cached", "data.csv");
    writeFileSync(join(d, ".gitignore"), "node_modules/\n.venv/\ndata.csv\n");
    git(d, "add", ".gitignore");
    git(d, "commit", "-q", "-m", "untrack data");
    const r = scan(d, "--gate");
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /data\.csv/);
  });

  it("blocks committed-then-ignored data on a detached HEAD", () => {
    const d = repo("detached");
    git(d, "checkout", "-q", "--detach");
    writeFileSync(join(d, "data.csv"), `${TERM}\n`);
    git(d, "add", "data.csv");
    git(d, "commit", "-q", "-m", "data");
    git(d, "rm", "-q", "--cached", "data.csv");
    writeFileSync(join(d, ".gitignore"), "node_modules/\n.venv/\n*.csv\n");
    git(d, "commit", "-q", "-am", "untrack");
    assert.equal(scan(d, "--gate").code, 1);
  });

  it("blocks committed-then-ignored data when another committed file had the same content", () => {
    // git rev-list --objects names each blob once; the path list must not lose the second name.
    const d = repo("same-content");
    writeFileSync(join(d, "a.csv"), `${TERM}\n`);
    writeFileSync(join(d, "b.csv"), `${TERM}\n`);
    git(d, "add", "a.csv", "b.csv");
    git(d, "commit", "-q", "-m", "data");
    git(d, "rm", "-q", "--cached", "a.csv", "b.csv");
    writeFileSync(join(d, ".gitignore"), "node_modules/\n.venv/\n*.csv\n");
    git(d, "commit", "-q", "-am", "untrack");
    unlinkSync(join(d, "a.csv"));
    assert.equal(scan(d, "--gate").code, 1, "b.csv is still on disk and in a commit");
  });

  it("blocks committed-then-ignored data with a non-ASCII file name", () => {
    const d = repo("non-ascii");
    writeFileSync(join(d, "données.csv"), `${TERM}\n`);
    git(d, "add", "données.csv");
    git(d, "commit", "-q", "-m", "data");
    git(d, "rm", "-q", "--cached", "données.csv");
    writeFileSync(join(d, ".gitignore"), "node_modules/\n.venv/\n*.csv\n");
    git(d, "commit", "-q", "-am", "untrack");
    assert.equal(scan(d, "--gate").code, 1);
  });

  it("finds a term after a non-UTF-8 byte on the same line", () => {
    const d = repo("latin1");
    writeFileSync(join(d, "export.csv"), Buffer.concat([Buffer.from("Soci\xe9t\xe9 ", "latin1"), Buffer.from(`${TERM}\n`)]));
    git(d, "add", "export.csv");
    git(d, "commit", "-q", "-m", "export");
    assert.equal(scan(d, "--gate").code, 1);
  });

  it("stops with exit 2 on an invalid pattern instead of reading as clean", () => {
    const bad = join(work, "terms-bad.txt");
    writeFileSync(bad, `${TERM}\nAcme (Holdings\n`);
    const d = repo("bad-pattern");
    writeFileSync(join(d, "n.md"), `${TERM}\n`);
    assert.equal(scanWith(bad, d, "--gate").code, 2);
    assert.equal(scanWith(bad, d).code, 2);
  });

  it("strips a byte-order mark from the terms file", () => {
    const bom = join(work, "terms-bom.txt");
    writeFileSync(bom, `﻿${TERM}\n`);
    const d = repo("bom");
    writeFileSync(join(d, "n.md"), `${TERM}\n`);
    assert.equal(scanWith(bom, d, "--gate").code, 1);
  });

  it("a missing terms file stops the full audit but only warns in the gate", () => {
    const d = repo("no-terms");
    const missing = join(work, "does-not-exist.txt");
    assert.equal(scanWith(missing, d).code, 2);
    const r = scanWith(missing, d, "--gate");
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /known terms not checked/);
  });

  it("falls back to the whole folder when git cannot read the index", () => {
    const d = repo("corrupt-index");
    writeFileSync(join(d, "n.md"), `${TERM}\n`);
    git(d, "add", "n.md");
    git(d, "commit", "-q", "-m", "n");
    writeFileSync(join(d, ".git/index"), "garbage");
    assert.equal(scan(d, "--gate").code, 1, "a git failure must not empty the scan");
  });

  it("scans a submodule's files", () => {
    const sub = repo("sub-src");
    const d = repo("super");
    git(d, "submodule", "add", "-q", sub, "sub");
    git(d, "commit", "-q", "-m", "add sub");
    writeFileSync(join(d, "sub/leak.md"), `${TERM}\n`);
    assert.equal(scan(d, "--gate").code, 1);
  });

  it("scans the whole folder when run on a subfolder an outer repo ignores", () => {
    const outer = repo("outer");
    writeFileSync(join(outer, ".gitignore"), "skills/\n");
    git(outer, "add", ".gitignore");
    git(outer, "commit", "-q", "-m", "ignore skills");
    mkdirSync(join(outer, "skills/my"), { recursive: true });
    writeFileSync(join(outer, "skills/my/SKILL.md"), `${TERM}\n`);
    assert.equal(scan(join(outer, "skills/my"), "--gate").code, 1);
  });

  it("does not follow a tracked symlink out of the repo", () => {
    const outside = join(work, "outside.txt");
    writeFileSync(outside, `${TERM}\n`);
    const d = repo("symlink");
    symlinkSync(outside, join(d, "link.txt"));
    git(d, "add", "link.txt");
    git(d, "commit", "-q", "-m", "link");
    const r = scan(d, "--gate");
    assert.doesNotMatch(r.out, /link\.txt/, `the link's target content is not pushed:\n${r.out}`);
  });

  it("ignores a blank line in the terms file and still matches CRLF terms", () => {
    const blank = join(work, "terms-blank.txt");
    writeFileSync(blank, `${TERM}\n\n`);
    const crlf = join(work, "terms-crlf.txt");
    writeFileSync(crlf, `${TERM}\r\n`);
    const clean = repo("terms-clean");
    assert.equal(scanWith(blank, clean, "--gate").code, 0, "a blank term must not match every line");
    const dirty = repo("terms-dirty");
    writeFileSync(join(dirty, "n.md"), `${TERM}\n`);
    assert.equal(scanWith(crlf, dirty, "--gate").code, 1, "a CRLF term must still match");
  });
});

describe("leak_scan.sh full audit", () => {
  it("still reports currency symbols when another file is unreadable", () => {
    const d = repo("unreadable");
    writeFileSync(join(d, "p.md"), "price £{x}\n");
    writeFileSync(join(d, "locked.md"), "hi\n");
    chmodSync(join(d, "locked.md"), 0o000);
    try {
      const r = scan(d);
      assert.notEqual(r.code, 0, r.out);
      assert.match(r.out, /currency symbols present/);
    } finally {
      chmodSync(join(d, "locked.md"), 0o644);
    }
  });
});
