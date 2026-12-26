<h1 align="center"><img src="docs/readme/banner.svg" width="100%" alt="Skill Anonymizer"/></h1>

<p align="center">
  <img src="docs/readme/how-it-works.svg" width="720" alt="A small film. A ghost is about to share a parcel called my-skill with everyone, then stops: wait, is the client, Quillfeather Books, still in there? With a magnifier it checks a README, an SQL file, an old commit and the release notes, and finds the name in all four. It misses an access key, so gitleaks looks for keys, and a name nobody listed, Project Marmalade, so Claude reads for names. Last, Quillfeather Books becomes the client, a figure becomes a moderate uplift, and the parcel goes out."/>
  <br/><sub>A drawn story with an invented client. The four finds and the two misses are from <a href="#what-it-finds-and-what-it-misses">the test below</a>.</sub>
</p>

<p align="center">
  <a href="https://github.com/wan-huiyan/skill-anonymizer/releases"><img src="https://img.shields.io/github/v/release/wan-huiyan/skill-anonymizer" alt="GitHub release"/></a>
  <a href="https://claude.com/claude-code"><img src="https://img.shields.io/badge/Claude_Code-skill-orange" alt="Claude Code skill"/></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/wan-huiyan/skill-anonymizer" alt="license"/></a>
  <a href="https://github.com/wan-huiyan/skill-anonymizer/commits"><img src="https://img.shields.io/github/last-commit/wan-huiyan/skill-anonymizer" alt="last commit"/></a>
</p>

> **Before you publish work done for a client, it looks for their name, figures and project details in files, git history, tags, releases, and GitHub issues and pull requests.** It is for consultants and agency staff who publish skills or repos that grew out of client work.

## What it finds and what it misses

A throwaway repo with invented leaks, searched by the scanner and by [gitleaks](https://github.com/gitleaks/gitleaks) ([script](demo/planted_leak_demo.py), [output](demo/results.txt)):

```text
planted_leak_demo.py
gitleaks 8.30.1, default rules. All data is invented; GitHub is played by saved responses.

planted                                     leak_scan.sh  gitleaks
client name in README                       found         missed
currency in a format string                 found         missed
listed figure as a bare number              found         missed
client name joined by underscores           found         missed
client name only in a tagged old commit     found         missed
client name in an old revision of an issue  found         not read
client name in release notes                found         not read
a project name nobody listed                missed        missed
an access key                               missed        found
```

```bash
python3 demo/planted_leak_demo.py
```

The two misses matter. The scanner only finds names and figures you list, and £, € and ¥ signs, so a name you did not think of gets through: the skill asks Claude to read every file for those. It does not look for keys, so **run gitleaks beside it**. gitleaks looks for keys and tokens rather than names, so its misses above are expected. The GitHub rows use saved, invented responses.

### Beside just asking Claude

Two fresh agents checked the same repo, one with this skill and one with a plain request. The skill found 7 of the 7 leaks planted in the repo and the plain request 6; the one it missed was the least serious, a pound sign with no figure. One run each, so take it as a tie. What the skill adds is the scanner. Once you set it up as a [pre-push hook](plugins/skill-anonymizer/SKILL.md#strongest-guarantee-gate-it-dont-just-remember-it), every push is checked for the names and figures you listed. [Prompts, replies and scores](demo/beside-plain-claude/).

<img src="docs/readme/washing-line.svg" width="100%" alt=""/>

## Quick Start

What you say and the kind of report you get. The names, figures and totals are made up.

```
You: "I want to publish my campaign-analysis skill. Check it for client data first."

Claude: Runs three-category sensitivity scan:

=== Sensitivity Scan: campaign-analysis ===

DIRECT IDENTIFIERS (must remove):
  SKILL.md:327 — "acme-prod-123.analytics" (GCP project ID)
  SKILL.md:338 — "BrandX" (client brand name, 4 occurrences)

QUASI-IDENTIFIERS (should anonymize):
  SKILL.md:635 — "p from 0.011 to 0.022" (exact p-values from engagement)
  SKILL.md:164 — "£12K (+10%)" (exact amount, percentage is OK to keep)

CONTEXTUAL (your call):
  SKILL.md:190 — "a mid-size retailer" (narrows the industry)

Total: 12 direct, 8 quasi, 2 contextual
```

## Installation

**Claude Code (plugin install), as two commands:**
```bash
claude plugin marketplace add wan-huiyan/skill-anonymizer
claude plugin install skill-anonymizer@wan-huiyan-skill-anonymizer
```

**Claude Code (git clone):**
```bash
git clone --depth 1 https://github.com/wan-huiyan/skill-anonymizer.git /tmp/skill-anonymizer
mkdir -p ~/.claude/skills && cp -R /tmp/skill-anonymizer/plugins/skill-anonymizer ~/.claude/skills/skill-anonymizer
```

**Cursor** (2.4+):
```bash
# Per-project rule (most reliable)
mkdir -p .cursor/rules
# Copy plugins/skill-anonymizer/SKILL.md content into .cursor/rules/skill-anonymizer.mdc with alwaysApply: true

# Or via npx skills CLI
npx skills add wan-huiyan/skill-anonymizer --global
```

<img src="docs/readme/washing-line.svg" width="100%" alt=""/>

## Run the scanner by itself

```bash
S=plugins/skill-anonymizer/scripts/leak_scan.sh      # in a clone of this repo
bash "$S" path/to/repo -t terms.txt -n "123456 98765" --remote owner/repo
```

`terms.txt` has one name, project id or email address per line. Exit 0: nothing found. 1: a candidate leak. 2: the scan could not run or a read failed, so nothing is verified. It can also run as a [pre-push hook](plugins/skill-anonymizer/SKILL.md#strongest-guarantee-gate-it-dont-just-remember-it).

## How It Works

| Step | What it does |
|------|-------------|
| **1. Scan** | The scanner searches for listed names and figures, and for £, € and ¥; Claude reads the files for ones you did not list |
| **2. Rules** | Makes a replacement mapping that keeps the instructional value |
| **3. Apply** | Changes current files and reviews the diff with you |
| **4. History** | Rewrites git history with `git-filter-repo`, then clears branches, tags and releases |
| **4b. GitHub text** | Edits issues and pull requests, and tells you which old revisions to delete by hand |
| **5. Verify** | Searches a fresh clone and GitHub again |

## What It Catches

**Category A — Direct Identifiers** (always remove):
- Company/brand names, GCP/AWS project IDs, dataset paths
- Email addresses, domain names
- API keys, if Claude sees one while reading. The scanner does not look for them, so run gitleaks too

**Category B — Quasi-Identifiers** (anonymize with relative terms):
- Exact currency amounts (£123K -> "a moderate uplift")
- Exact p-values from specific analyses (p=0.012 -> "p < 0.05")
- Exact dates from engagements, correlation values

**Category C — Contextual** (judge case by case):
- Industry-specific details that narrow to a single company
- Geographic specifics, team sizes, revenue ranges

<img src="docs/readme/washing-line.svg" width="100%" alt=""/>

## Limitations

- Listed names and figures only, plus £, € and ¥ signs in the full scan (the pre-push hook skips those signs). Matching covers `acme_corp`, `acme-corp` and `AcmeCorp` for the term `acme corp`; it does not cover abbreviations, translations or misspellings.
- Not read: binary files, text inside compressed files (.xlsx, .docx, .pdf, .zip), the wiki, discussions, gists, Actions logs, files attached to releases, commits reachable only from a pull request, and earlier text of a release.
- The GitHub reading was tested against saved responses. The REST reads were also run against a real repo; the GraphQL revision query was not.
- Industry details that point at one company need a person to judge them.
- Rewriting history and force-pushing is destructive, and cannot recall copies others already made.

## Dependencies

- `git` and `bash`. `gh` and `python3` for `--remote`.
- [git-filter-repo](https://github.com/newren/git-filter-repo) for rewriting history. Not needed to scan.
- [gitleaks](https://github.com/gitleaks/gitleaks) beside it, for keys.

## Tests

`npm test`. The demo and the `--remote` tests use a stand-in `gh`, so nothing is sent to GitHub.

<img src="docs/readme/washing-line.svg" width="100%" alt=""/>

## Related Skills

- [observational-analysis-rigor](https://github.com/wan-huiyan/observational-analysis-rigor) — Its data file check compares shipped data files with their source
- [publish-skill](https://github.com/wan-huiyan/publish-skill) — Publish skills to GitHub and check the install lines

## Version History

<details>
<summary>6 versions, 1.0.0 to 1.4.0</summary>

| Version | Date | Changes |
|---------|------|---------|
| 1.4.0 | 2026-12-23 | `--remote` now searches GitHub text (issues, pull requests, review comments, comments, releases, branch and tag names, old issue titles) and the old revisions of edited items, and stops with exit 2 if any read fails. Terms also match names joined by `_`, `-` or `.`, and figures written with `_`. A git history search that fails no longer reads as "history clean", and history hits are listed. The full audit also searches commit messages and author names and emails. Step 4b corrected: old revisions can be deleted by hand on the web page. Added the planted-leak demo. Fixed the `git clone` install line. |
| 1.3.2 | 2026-12-11 | The pre-push gate now scans the history a push sends, not only the files on disk. With `--push <url>` (the hook passes the URL git pushes to, and forwards the refs git gives it on stdin), `leak_scan.sh --gate` checks every line added by a commit the destination does not already have. Before, a client term that existed only in history got through: history from a private remote pushed to a new public one, a commit reachable only from a pushed tag, or commits a server-side scrub removed that a stale clone pushed back. What the destination has comes from `git ls-remote` on the push URL, not remote-tracking refs, so a repo that pushes by URL is not blocked by old history the remote already holds. If the destination cannot be listed, or a pushed tag points at a blob or tree, the push is blocked (exit 2) instead of going through unchecked. The history scan also catches a term in an added file's name and in a UTF-16 text file, and pins the git settings that change patch text (color, textconv, diff.relative, replace refs). When the destination has commits this clone lacks, the block message says to run `git fetch` and push again. An unknown option now stops the scanner with exit 2, so a mistyped `--push` cannot skip the history scan quietly. The SKILL.md hook example passes `--push "$2"`, gives exit 2 its own message, and refuses a scanner older than 1.3.2. Not scanned: commit messages, author emails, tag names, and text inside compressed files. The test for byte-wise matching now runs under a UTF-8 locale, so it fails on 1.3.0 as it should. 14 new tests. |
| 1.3.1 | 2026-12-11 | The pre-push gate (`leak_scan.sh --gate`) no longer scans ignored files whose path is in no commit. Text inside dependency, cache and build folders (`node_modules`, `.venv`, `dist`) used to block clean pushes: in one real check, a client term matched a variable name inside a dependency, and 4 of 18 public repos would have been blocked with no leak. Data that was committed and then ignored is still scanned. Like before, the gate reads files on disk, not unpushed history. If git cannot list the files, the gate scans the whole folder. Hits are now detected from the scan output, not grep's exit status, so a split file list or an unreadable file cannot hide a match (this also fixes the full audit's currency check). Matching is byte-wise, so a Latin-1 byte cannot hide the rest of its line. The terms file is cleaned first (blank lines, CRLF endings, trailing spaces, a byte-order mark); an invalid pattern now stops the scan with exit 2 instead of silently matching nothing, and a missing terms file stops the full audit (the gate only warns). A relative `-t` path is read from where you run the script, not from inside the scanned folder. The SKILL.md hook example now passes `--gate`; it used to run the full audit on every push. 22 new tests. |
| 1.3.0 | 2026-08-06 | Fixed the scanner lookup for plugin installs. SKILL.md invoked `scripts/leak_scan.sh` through a single hardcoded `~/.claude/skills/skill-anonymizer/` path, which does not exist when the skill is installed as a plugin, so the audit silently never ran. All three call sites now resolve across `$CLAUDE_PLUGIN_ROOT`, `~/.claude/skills/`, and the plugin cache, and report "not found - tried [the paths]" on a miss. The pre-push hook now fails closed. |
| 1.2.0 | 2026-06-17 | Whole-repo leak audit: bundled `scripts/leak_scan.sh` (format-string currency, symbol-stripped raw figures, git history + tags + stale branches + GitHub release archives), semantic name-scan guidance, and a pre-push gate. |
| 1.0.0 | 2026-03-31 | Initial release. Three-category scan, replacement rules, git-filter-repo workflow. Tested with planted client data and history cleaning scenarios. |

</details>

## License

MIT
