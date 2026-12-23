// leak_scan.sh: names joined by underscores, and --remote over GitHub text and old revisions.
// GitHub is played by tests/fake-gh/gh serving saved, invented responses: no network, no live calls.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCANNER = process.env.LEAK_SCANNER
  ? resolve(process.env.LEAK_SCANNER)
  : join(ROOT, "plugins/skill-anonymizer/scripts/leak_scan.sh");
const SAVED = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/remote.json"), "utf-8"));

// A git hook sets GIT_DIR. With it, the commits these tests make would go into the caller's repo.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

let work, clean;
before(() => {
  work = mkdtempSync(join(tmpdir(), "leak-remote-"));
  clean = join(work, "clean");
  mkdirSync(clean);
  writeFileSync(join(clean, "README.md"), "clean\n");
});
after(() => rmSync(work, { recursive: true, force: true }));

function scan({ terms = "quillfeather\n", dir = clean, saved, flags = [], figures } = {}) {
  const termsFile = join(work, "terms.txt");
  writeFileSync(termsFile, terms);
  const env = { ...process.env };
  if (saved) {
    const file = join(work, "responses.json");
    writeFileSync(file, JSON.stringify(saved));
    env.FAKE_GH_RESPONSES = file;
    env.FAKE_GH_LOG = join(work, "calls.log");
    env.PATH = join(ROOT, "tests/fake-gh") + delimiter + env.PATH;
    writeFileSync(env.FAKE_GH_LOG, "");
  }
  const args = [SCANNER, dir, ...flags, "-t", termsFile];
  if (figures) args.push("-n", figures);
  if (saved) args.push("--remote", "example-owner/demo");
  const r = spawnSync("bash", args, { encoding: "utf8", env, timeout: 60_000 });
  return { code: r.status, out: r.stdout + r.stderr, calls: saved ? readFileSync(env.FAKE_GH_LOG, "utf8") : "" };
}

function withFile(name, text) {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "notes.md"), text);
  return dir;
}

const copy = () => structuredClone(SAVED);
const REST = "repos/example-owner/demo";

describe("leak_scan.sh matches names joined by underscores and other separators", () => {
  for (const [terms, text] of [
    ["\\bquillfeather\\b\n", "quillfeather_causal_impact = 1\n"],
    ["quillfeather books\n", "table: quillfeather_books\n"],
    ["quillfeather books\n", "class QuillfeatherBooks:\n"],
    ["quillfeather-books\n", "path/quillfeather_books/x\n"],
  ]) {
    it(`finds ${JSON.stringify(terms.trim())} in ${JSON.stringify(text.trim())}`, () => {
      const r = scan({ terms, dir: withFile(`u${Math.random().toString(36).slice(2)}`, text), flags: ["--gate"] });
      assert.equal(r.code, 1, r.out);
    });
  }

  for (const [terms, text] of [
    ["\\bacme\\b \\bcorp\\b\n", "we met Acme Corp today\n"],
    ["\\bacme\\b.corp\n", "acme.corp\n"],
  ]) {
    it(`does not lose what a term found as written: ${JSON.stringify(terms.trim())}`, () => {
      const r = scan({ terms, dir: withFile(`w${Math.random().toString(36).slice(2)}`, text), flags: ["--gate"] });
      assert.equal(r.code, 1, r.out);
    });
  }

  it("joins up a name with an accented letter", () => {
    const r = scan({ terms: "café nero\n", dir: withFile("accent", "the café_nero file\n"), flags: ["--gate"] });
    assert.equal(r.code, 1, r.out);
  });

  it("still keeps a \\b term out of longer words", () => {
    const r = scan({ terms: "\\bacme\\b\n", dir: withFile("longer", "the macmeter and acmeist\n"), flags: ["--gate"] });
    assert.equal(r.code, 0, r.out);
  });

  it("does not change what is inside a bracket expression", () => {
    const r = scan({ terms: "quill[- ]x\n", dir: withFile("bracket", "quill-x\n"), flags: ["--gate"] });
    assert.equal(r.code, 1, r.out);
  });

  it("keeps a named character class inside brackets as it was", () => {
    const r = scan({ terms: "quill[[:space:]_-]x\n", dir: withFile("posix", "quill_x\n"), flags: ["--gate"] });
    assert.equal(r.code, 1, r.out);
  });

  it("finds a figure written with underscores", () => {
    const r = scan({ dir: withFile("figure", "budget = 482_913\n"), flags: ["--gate"], figures: "482913" });
    assert.equal(r.code, 1, r.out);
  });
});

describe("leak_scan.sh --remote reads GitHub text, not just files", () => {
  it("finds terms in comments, releases, branch names, old titles and old revisions", () => {
    const r = scan({ saved: copy() });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /issue-comment-11/, "issue comment");
    assert.match(r.out, /release-31/, "release notes");
    assert.match(r.out, /pull-3\b.*quillfeather-banner/, "pull request branch name");
    assert.match(r.out, /renamed.*Quillfeather report/, "old issue title");
    assert.match(r.out, /issue-1\.revision.*quillfeather_causal_impact/, "old revision on the second page");
    assert.match(r.out, /review-comment-21\.revision.*Quillfeather/, "old review comment revision");
    assert.match(r.out, /https:\/\/github\.com\/example-owner\/demo\/issues\/1/, "hits come with a link");
  });

  it("asks GraphQL only about edited items and review bodies", () => {
    const { calls } = scan({ saved: copy() });
    for (const id of ["I_edited", "PRRC_1", "PRR_1"]) assert.match(calls, new RegExp(`id=${id}`));
    for (const id of ["I_untouched", "IC_1"]) assert.doesNotMatch(calls, new RegExp(`id=${id}`));
  });

  it("passes a repo whose GitHub text is clean", () => {
    const r = scan({ saved: copy(), terms: "nobodyatall\n" });
    assert.equal(r.code, 0, r.out);
  });

  for (const [what, breakIt] of [
    ["a list read", (s) => delete s.rest[`${REST}/releases?per_page=100&page=1`]],
    ["a review read", (s) => delete s.rest[`${REST}/pulls/3/reviews?per_page=100&page=1`]],
    ["the second page of revisions", (s) => delete s.graphql["I_edited|c2"]],
    ["a GraphQL reply with errors", (s) => { s.graphql.PRRC_1 = { errors: [{ message: "rate limited" }] }; }],
    ["a GraphQL reply without the item", (s) => { s.graphql.PRRC_1 = { data: { node: null } }; }],
    ["a revision with no text that was not deleted", (s) => {
      s.graphql.PRRC_1.data.node.userContentEdits.nodes[0].diff = null;
    }],
  ]) {
    it(`fails loudly (exit 2) when ${what} fails, even if nothing else matched`, () => {
      const saved = copy();
      breakIt(saved);
      const r = scan({ saved, terms: "nobodyatall\n" });
      assert.equal(r.code, 2, r.out);
      assert.match(r.out, /REMOTE READ FAILED/);
      assert.doesNotMatch(r.out, /no candidate leaks/);
    });
  }

  it("reads every page of a list", () => {
    const saved = copy();
    const filler = Array.from({ length: 100 }, (_, i) => ({ name: `b${i}` }));
    saved.rest[`${REST}/branches?per_page=100&page=1`] = filler;
    saved.rest[`${REST}/branches?per_page=100&page=2`] = [{ name: "quillfeather-old" }];
    const r = scan({ saved });
    assert.match(r.out, /quillfeather-old/, r.out);
  });

  it("refuses --remote with --gate instead of skipping it quietly", () => {
    const r = scan({ saved: copy(), flags: ["--gate"] });
    assert.equal(r.code, 2, r.out);
  });
});

describe("leak_scan.sh history read", () => {
  it("finds a term in a commit message or an author's email", () => {
    for (const [name, message, email] of [["msg", "tidy the quillfeather files", "t@example.com"],
                                          ["author", "tidy", "t@quillfeather.example"]]) {
      const dir = withFile(`history-${name}`, "fine\n");
      const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", `user.email=${email}`, ...a], { cwd: dir, encoding: "utf8" });
      git("init", "-q");
      git("add", ".");
      git("commit", "-q", "--no-verify", "-m", message);
      const r = scan({ dir });
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /commit message or author: .*quillfeather/);
    }
  });

  it("fails (exit 2) rather than calling history clean when git cannot search it", () => {
    const dir = withFile("broken-history", "fine\n");
    const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "one");
    const blob = git("rev-parse", "HEAD:notes.md").stdout.trim();
    rmSync(join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    const r = scan({ dir });
    assert.equal(r.code, 2, r.out);
    assert.doesNotMatch(r.out, /history clean/);
  });
});

describe("planted-leak demo", () => {
  it("does not commit into the caller's repo when git variables are set, as they are in a git hook", () => {
    const own = withFile("callers-repo", "mine\n");
    const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: own, encoding: "utf8" });
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "--no-verify", "-m", "one");
    spawnSync("python3", [join(ROOT, "demo/planted_leak_demo.py")], {
      encoding: "utf8", timeout: 60_000, env: { ...process.env, GIT_DIR: join(own, ".git") },
    });
    assert.equal(git("rev-list", "--all", "--count").stdout.trim(), "1");
  });

  it("still finds and misses what demo/results.txt says", () => {
    const rows = (text) => text.split("\n").map((l) => l.match(/^(.{44})(found|missed)\b/)).filter(Boolean).map((m) => `${m[1].trim()}: ${m[2]}`);
    const run = spawnSync("python3", [join(ROOT, "demo/planted_leak_demo.py")], { encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const recorded = rows(readFileSync(join(ROOT, "demo/results.txt"), "utf8"));
    assert.equal(recorded.length, 9);
    assert.deepEqual(rows(run.stdout), recorded);
  });
});
