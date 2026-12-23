// leak_scan.sh --gate must block what git could push and ignore what it never will.
// Each case builds a throwaway repo, so the scanner runs exactly as the pre-push hook runs it.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, unlinkSync, symlinkSync, chmodSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// A git hook sets GIT_DIR. With it, the commits these tests make would go into the caller's repo.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// LEAK_SCANNER: run this suite against another copy of the scanner, e.g. an old release, to
// confirm a new test fails on it. The copy must sit in a scripts/ folder (the plugin layout).
const SCANNER = process.env.LEAK_SCANNER
  ? resolve(process.env.LEAK_SCANNER)
  : join(ROOT, "plugins/skill-anonymizer/scripts/leak_scan.sh");
const TERM = "acmeclientco";
const FIG = "123456";

let work, terms;

const GIT_CONFIG = ["-c", "init.templateDir=", "-c", "protocol.file.allow=always", "-c", "init.defaultBranch=main", "-c", "user.name=t", "-c", "user.email=t@example.com"];

function git(dir, ...args) {
  execFileSync("git", [...GIT_CONFIG, ...args], { cwd: dir, stdio: "ignore" });
}
function gitOut(dir, ...args) {
  return execFileSync("git", [...GIT_CONFIG, ...args], { cwd: dir, encoding: "utf8" }).trim();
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
  return run(termsFile, dir, flags);
}
function run(termsFile, dir, flags, { env = process.env, input } = {}) {
  const r = spawnSync("bash", [SCANNER, dir, ...flags, "-t", termsFile, "-n", FIG], { encoding: "utf8", env, input });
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
    writeFileSync(join(d, "mock.js"), "const budget = 123,456;\n");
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

  it("finds a term after a non-UTF-8 byte on the same line, under a UTF-8 locale", () => {
    // Under a UTF-8 locale grep reads the Latin-1 byte as an encoding error and skips the file
    // (GNU) or the rest of the line (BSD). The scanner must match bytes whatever locale it gets.
    const d = repo("latin1");
    writeFileSync(join(d, "export.csv"), Buffer.concat([Buffer.from("Soci\xe9t\xe9 ", "latin1"), Buffer.from(`${TERM}\n`)]));
    git(d, "add", "export.csv");
    git(d, "commit", "-q", "-m", "export");
    const env = { ...process.env, LC_ALL: "C.UTF-8", LANG: "C.UTF-8" };
    assert.equal(run(terms, d, ["--gate"], { env }).code, 1);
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

// Real `git push` to real bare remotes, through the pre-push hook exactly as SKILL.md prints it,
// so the hook's wiring (stdin passed on, the push URL as --push) is tested along with the scanner.
describe("leak_scan.sh --gate --push scans the history a push sends", () => {
  let hooks;
  before(() => {
    const md = readFileSync(join(ROOT, "plugins/skill-anonymizer/SKILL.md"), "utf8");
    const m = md.match(/```bash\n(#!\/usr\/bin\/env bash\n# \.git\/hooks\/pre-push[\s\S]*?)```/);
    assert.ok(m, "SKILL.md must carry the pre-push hook example, starting with its #! line");
    hooks = join(work, "hooks");
    mkdirSync(hooks);
    writeFileSync(join(hooks, "pre-push"), m[1]);
    chmodSync(join(hooks, "pre-push"), 0o755);
  });

  function pushRepo(name) {
    const d = join(work, name);
    mkdirSync(d);
    git(d, "init", "-q");
    writeFileSync(join(d, ".gitignore"), ".leakterms.txt\n.leakfigs\n"); // how SKILL.md says to keep them
    writeFileSync(join(d, ".leakterms.txt"), `${TERM}\n`);
    writeFileSync(join(d, ".leakfigs"), `${FIG}\n`);
    writeFileSync(join(d, "README.md"), "clean\n");
    git(d, "add", ".gitignore", "README.md");
    git(d, "commit", "-q", "-m", "init");
    return d;
  }
  function commit(d, file, text) {
    mkdirSync(dirname(join(d, file)), { recursive: true });
    writeFileSync(join(d, file), text);
    git(d, "add", file);
    git(d, "commit", "-q", "-m", `edit ${file}`);
  }
  function bare(name) {
    const b = join(work, name);
    mkdirSync(b);
    git(b, "init", "-q", "--bare");
    return b;
  }
  function push(d, ...args) {
    return pushWith({}, d, ...args);
  }
  function pushWith(extraEnv, d, ...args) {
    const env = { ...process.env, CLAUDE_PLUGIN_ROOT: dirname(dirname(SCANNER)), ...extraEnv };
    const r = spawnSync("git", [...GIT_CONFIG, "-c", `core.hooksPath=${hooks}`, "push", ...args], { cwd: d, encoding: "utf8", env });
    return { code: r.status, out: r.stdout + r.stderr };
  }
  function refIn(b, ref) {
    return spawnSync("git", ["rev-parse", "-q", "--verify", ref], { cwd: b, encoding: "utf8" }).stdout.trim();
  }
  function assertBlocked(r, b, ref, before = "") {
    assert.notEqual(r.code, 0, `the push must be blocked:\n${r.out}`);
    assert.match(r.out, /leak_scan --gate: BLOCKED/, `blocked by the scanner, not by git:\n${r.out}`);
    assert.equal(refIn(b, ref), before, `${ref} must not move on the remote`);
  }

  it("(A) blocks history from a private remote pushed to a new public remote", () => {
    const priv = bare("a-priv.git");
    const pub = bare("a-pub.git");
    const d = pushRepo("a");
    commit(d, "notes.md", `call with ${TERM}\n`);
    commit(d, "notes.md", "call with the client\n"); // redacted on disk, still in history
    git(d, "remote", "add", "origin", priv);
    git(d, "push", "-q", "--no-verify", "origin", "main");
    git(d, "remote", "add", "public", pub);
    const r = push(d, "public", "main");
    assertBlocked(r, pub, "refs/heads/main");
    assert.match(r.out, new RegExp(`commit [0-9a-f]{12}: call with ${TERM}`), "the hit names its commit");
  });

  it("(A) blocks it too when the remote's push URL differs from its fetch URL", () => {
    // `git ls-remote origin` reads the fetch URL (the private server, which has every commit),
    // so a hook that passed the remote name instead of the URL would wave this through.
    const priv = bare("f-priv.git");
    const pub = bare("f-pub.git");
    const d = pushRepo("f");
    commit(d, "notes.md", `${TERM}\n`);
    commit(d, "notes.md", "redacted\n");
    git(d, "push", "-q", "--no-verify", priv, "main");
    git(d, "remote", "add", "origin", priv);
    git(d, "config", "remote.origin.pushurl", pub);
    assertBlocked(push(d, "origin", "main"), pub, "refs/heads/main");
  });

  it("(C) blocks a commit reachable only from the tag being pushed", () => {
    const o = bare("c.git");
    const d = pushRepo("c");
    git(d, "remote", "add", "origin", o);
    git(d, "push", "-q", "--no-verify", "origin", "main");
    git(d, "checkout", "-q", "-b", "release");
    commit(d, "data.md", `${TERM}\n`);
    git(d, "tag", "-a", "v1.0", "-m", "release");
    git(d, "checkout", "-q", "main");
    git(d, "branch", "-q", "-D", "release"); // the files on disk are clean
    assertBlocked(push(d, "origin", "v1.0"), o, "refs/tags/v1.0");
  });

  it("(D) blocks pushing back commits a server-side scrub removed, from a stale clone", () => {
    const o = bare("d.git");
    const d = pushRepo("d");
    git(d, "remote", "add", "origin", o);
    commit(d, "leak.md", `${TERM}\n`);
    git(d, "push", "-q", "--no-verify", "origin", "main");
    // Someone rewrites the remote without the leaky commit. This clone never fetches, so its
    // origin/main still points at the leak.
    const s = join(work, "d-scrub");
    git(work, "clone", "-q", o, s);
    git(s, "reset", "-q", "--hard", "HEAD~1");
    git(s, "commit", "-q", "--allow-empty", "-m", "scrubbed");
    git(s, "push", "-q", "--no-verify", "--force", "origin", "main");
    const scrubbed = refIn(o, "refs/heads/main");
    unlinkSync(join(d, "leak.md"));
    git(d, "commit", "-q", "-am", "remove leak"); // clean on disk, leak one commit back
    assertBlocked(push(d, "--force", "origin", "main"), o, "refs/heads/main", scrubbed);
  });

  it("(E) pushing by URL, passes a clean commit over history the remote already has", () => {
    const o = bare("e.git");
    const d = pushRepo("e"); // no remote configured, so no remote-tracking refs
    commit(d, "notes.md", `${TERM}\n`);
    commit(d, "notes.md", "redacted long ago\n");
    git(d, "push", "-q", "--no-verify", o, "main");
    commit(d, "more.md", "clean work\n");
    const r = push(d, o, "main");
    assert.equal(r.code, 0, `the term is only in history the remote already has:\n${r.out}`);
    assert.equal(refIn(o, "refs/heads/main"), gitOut(d, "rev-parse", "HEAD"));
    // ...and it is reading history, not passing everything: a new history-only term blocks.
    commit(d, "notes.md", `${TERM} again\n`);
    commit(d, "notes.md", "redacted again\n");
    const before = refIn(o, "refs/heads/main");
    assertBlocked(push(d, o, "main"), o, "refs/heads/main", before);
  });

  it("is not fooled by git settings that change the patch text", () => {
    // Each setting alone hides the term from a plain `git log -p`: colour codes before every "+",
    // no diff for the first commit, and a textconv that turns the file into nothing.
    const o = bare("cfg.git");
    const d = join(work, "cfg");
    mkdirSync(d);
    git(d, "init", "-q");
    writeFileSync(join(d, ".gitignore"), ".leakterms.txt\n.leakfigs\n");
    writeFileSync(join(d, ".leakterms.txt"), `${TERM}\n`);
    writeFileSync(join(d, ".gitattributes"), "*.md diff=hide\n");
    writeFileSync(join(d, "data.md"), `${TERM}\n`);
    git(d, "add", ".");
    git(d, "commit", "-q", "-m", "first commit"); // the term is only in the root commit
    commit(d, "data.md", "redacted\n");
    const env = {
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: "color.ui", GIT_CONFIG_VALUE_0: "always",
      GIT_CONFIG_KEY_1: "log.showRoot", GIT_CONFIG_VALUE_1: "false",
      GIT_CONFIG_KEY_2: "diff.hide.textconv", GIT_CONFIG_VALUE_2: "true",
    };
    assertBlocked(pushWith(env, d, o, "main"), o, "refs/heads/main");
  });

  it("blocks a client term in a file name: a rename, an empty file, a non-ASCII name", () => {
    // None of these prints a "+" line with the name: a pure rename shows "rename to", an empty
    // file shows no hunk, and git quotes non-ASCII bytes as \303\251 unless told not to.
    const cases = [
      ["rename", (d) => { commit(d, "notes.md", "plan\n"); git(d, "mv", "notes.md", `${TERM}-pricing.md`); git(d, "commit", "-q", "-m", "mv"); }],
      ["empty", (d) => { commit(d, `clients/${TERM}/.gitkeep`, ""); }],
      ["non-ascii", (d) => { commit(d, "clients/société-acme/plan.md", "plan\n"); }],
    ];
    for (const [name, change] of cases) {
      const o = bare(`names-${name}.git`);
      const d = pushRepo(`names-${name}`);
      writeFileSync(join(d, ".leakterms.txt"), `${TERM}\nsociété-acme\n`);
      git(d, "push", "-q", "--no-verify", o, "main");
      const before = refIn(o, "refs/heads/main");
      change(d);
      const r = push(d, o, "main");
      assertBlocked(r, o, "refs/heads/main", before);
      assert.match(r.out, /commit [0-9a-f]{12}: file name /, `${name}: reported as a file name`);
    }
  });

  it("blocks a client term in a UTF-16 file in history", () => {
    // Excel's "Unicode Text" export and Windows PowerShell's > write UTF-16: a NUL after each letter.
    const o = bare("utf16.git");
    const d = pushRepo("utf16");
    writeFileSync(join(d, "export.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`Client: ${TERM}\r\n`, "utf16le")]));
    git(d, "add", "export.txt");
    git(d, "commit", "-q", "-m", "export");
    git(d, "rm", "-q", "export.txt");
    git(d, "commit", "-q", "-m", "remove export");
    assertBlocked(push(d, o, "main"), o, "refs/heads/main");
  });

  it("says to fetch when the remote has commits this clone lacks", () => {
    // A teammate pushed since the last fetch: their tip cannot be excluded, so old history the
    // remote already holds is scanned and blocks. The message must name the way out.
    const o = bare("stale.git");
    const d = pushRepo("stale");
    commit(d, "notes.md", `${TERM}\n`);
    commit(d, "notes.md", "redacted\n");
    git(d, "remote", "add", "origin", o);
    git(d, "push", "-q", "--no-verify", "origin", "main");
    const mate = join(work, "stale-mate");
    git(work, "clone", "-q", o, mate);
    commit(mate, "mate.md", "teammate work\n");
    git(mate, "push", "-q", "--no-verify", "origin", "main");
    git(d, "checkout", "-q", "-b", "feature");
    commit(d, "feature.md", "clean work\n");
    const r = push(d, "origin", "feature");
    assertBlocked(r, o, "refs/heads/feature");
    assert.match(r.out, /run git fetch and push again/);
    git(d, "fetch", "-q", "origin");
    assert.equal(push(d, "origin", "feature").code, 0, "after a fetch the old history is excluded");
  });

  it("the SKILL.md hook blocks a scanner too old to scan history", () => {
    const old = join(work, "old-plugin");
    mkdirSync(join(old, "scripts"), { recursive: true });
    writeFileSync(join(old, "scripts/leak_scan.sh"), "#!/bin/bash\n# a 1.3.1-style scanner: unknown flags are skipped\nexit 0\n");
    const o = bare("old.git");
    const d = pushRepo("old");
    const r = pushWith({ CLAUDE_PLUGIN_ROOT: old }, d, o, "main");
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /older than skill-anonymizer 1\.3\.2/);
  });

  it("stops with exit 2 on an unknown option, so a mistyped --push is not skipped quietly", () => {
    const d = repo("typo");
    const r = run(terms, d, ["--gate", "--psuh", join(work, "x.git")], { input: "" });
    assert.equal(r.code, 2, r.out);
  });

  it("blocks a tag that points at a blob, which git log would read as empty", () => {
    const o = bare("blob.git");
    const d = pushRepo("blob");
    git(d, "remote", "add", "origin", o);
    git(d, "push", "-q", "--no-verify", "origin", "main");
    commit(d, "data.md", `${TERM}\n`);
    git(d, "tag", "data", "HEAD:data.md");
    git(d, "reset", "-q", "--hard", "HEAD~1");
    const r = push(d, "origin", "data");
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /not a commit/);
    assert.equal(refIn(o, "refs/tags/data"), "");
  });

  it("does not block deleting a remote branch", () => {
    const o = bare("del.git");
    const d = pushRepo("del");
    git(d, "remote", "add", "origin", o);
    git(d, "push", "-q", "--no-verify", "origin", "main", "main:old");
    const r = push(d, "origin", "--delete", "old");
    assert.equal(r.code, 0, r.out);
    assert.equal(refIn(o, "refs/heads/old"), "");
  });

  it("stops with exit 2 when it cannot list what the destination has", () => {
    const d = repo("no-remote");
    const sha = gitOut(d, "rev-parse", "HEAD");
    const input = `refs/heads/main ${sha} refs/heads/main ${"0".repeat(40)}\n`;
    const r = run(terms, d, ["--gate", "--push", join(work, "does-not-exist.git")], { input });
    assert.equal(r.code, 2, r.out);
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
