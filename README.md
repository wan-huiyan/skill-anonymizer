# Skill Anonymizer
[![GitHub release](https://img.shields.io/github/v/release/wan-huiyan/skill-anonymizer)](https://github.com/wan-huiyan/skill-anonymizer/releases) [![Claude Code](https://img.shields.io/badge/Claude_Code-skill-orange)](https://claude.com/claude-code) [![license](https://img.shields.io/github/license/wan-huiyan/skill-anonymizer)](LICENSE) [![last commit](https://img.shields.io/github/last-commit/wan-huiyan/skill-anonymizer)](https://github.com/wan-huiyan/skill-anonymizer/commits)

Scan Claude Code skills for client-specific data and anonymize them for safe public sharing. Handles current file content and git history cleaning via `git-filter-repo`.

## Why This Exists

Skills built during client engagements absorb specific details: brand names, GCP project IDs, exact revenue figures, p-values from specific analyses. The methodology and patterns are valuable to share; the client-specific numbers are confidential. This skill systematically finds and removes identifying information while preserving instructional value.

## Quick Start

```
You: "I want to publish my campaign-analysis skill. Check it for client data first."

Claude: Runs three-category sensitivity scan:

=== Sensitivity Scan: campaign-analysis ===

DIRECT IDENTIFIERS (must remove):
  SKILL.md:327 — "acme-prod-123.analytics" (GCP project ID)
  SKILL.md:338 — "BrandX" (client brand name, 4 occurrences)

QUASI-IDENTIFIERS (should anonymize):
  SKILL.md:635 — "p from 0.047 to 0.096" (exact p-values from engagement)
  SKILL.md:164 — "£64K (+36%)" (exact amount, percentage is OK to keep)

CONTEXTUAL (your call):
  SKILL.md:190 — "a mid-size retailer" (narrows the industry)

Total: 12 direct, 8 quasi, 2 contextual
```

## Installation

**Claude Code (plugin install — recommended):**
```bash
# Add the marketplace, then install the plugin
claude plugin marketplace add wan-huiyan/skill-anonymizer
claude plugin install skill-anonymizer@wan-huiyan-skill-anonymizer
```

**Claude Code (git clone):**
```bash
git clone https://github.com/wan-huiyan/skill-anonymizer.git ~/.claude/skills/skill-anonymizer
```

**Cursor** (2.4+):
```bash
# Per-project rule (most reliable)
mkdir -p .cursor/rules
# Copy plugins/skill-anonymizer/SKILL.md content into .cursor/rules/skill-anonymizer.mdc with alwaysApply: true

# Or via npx skills CLI
npx skills add wan-huiyan/skill-anonymizer --global
```

## What You Get

- **Three-category scan**: Direct identifiers (must remove), Quasi-identifiers (anonymize with relative terms), Contextual (judge case by case)
- **Smart replacement rules**: preserves instructional value while removing specifics (e.g., "p worsened ~2x" instead of exact values)
- **Git history cleaning**: `git-filter-repo` workflow that rewrites blobs AND commit messages
- **Post-push verification**: confirms zero leaks in the published repo

## How It Works

| Step | What it does |
|------|-------------|
| **1. Scan** | Reads SKILL.md + references/, categorizes sensitive data into A/B/C |
| **2. Rules** | Creates replacement mapping preserving instructional value |
| **3. Apply** | Applies replacements to current files, reviews diff with user |
| **4. History** | Cleans git history via `git-filter-repo` (local-only or fresh clone) |
| **5. Verify** | Searches entire history for leaks, checks GitHub API post-push |

## What It Catches

**Category A — Direct Identifiers** (always remove):
- Company/brand names, GCP/AWS project IDs, dataset paths
- Email addresses, domain names, API keys

**Category B — Quasi-Identifiers** (anonymize with relative terms):
- Exact currency amounts (£297K -> "a moderate uplift")
- Exact p-values from specific analyses (p=0.039 -> "p < 0.05")
- Exact dates from engagements, correlation values

**Category C — Contextual** (judge case by case):
- Industry-specific details that narrow to a single company
- Geographic specifics, team sizes, revenue ranges

## Limitations

- Requires `git-filter-repo` (Python package) for history cleaning
- Cannot detect sensitive data in binary files (images, PDFs)
- Contextual identifiers require human judgment — the skill surfaces them but can't decide for you
- Force-push after history rewriting is destructive — always confirm with user

## Dependencies

- **git-filter-repo** (`pip install git-filter-repo`) — for history rewriting. Optional if you only need current-file scanning.
- **gh CLI** — for post-push verification. Optional.
- No other external packages required.

## Related Skills

- [data-provenance-verifier](https://github.com/wan-huiyan/data-provenance-verifier) — Verify data files are genuine before publishing
- [publish-skill](https://github.com/wan-huiyan/publish-skill) — Publish skills to GitHub (runs anonymizer as a pre-step)

## Version History

| Version | Date | Changes |
|---------|------|---------|
| 1.3.2 | 2026-12-11 | The pre-push gate now scans the history a push sends, not only the files on disk. With `--push <url>` (the hook passes the URL git pushes to, and forwards the refs git gives it on stdin), `leak_scan.sh --gate` checks every line added by a commit the destination does not already have. Before, a client term that existed only in history got through: history from a private remote pushed to a new public one, a commit reachable only from a pushed tag, or commits a server-side scrub removed that a stale clone pushed back. What the destination has comes from `git ls-remote` on the push URL, not remote-tracking refs, so a repo that pushes by URL is not blocked by old history the remote already holds. If the destination cannot be listed, or a pushed tag points at a blob or tree, the push is blocked (exit 2) instead of going through unchecked. The history scan also catches a term in an added file's name and in a UTF-16 text file, and pins the git settings that change patch text (color, textconv, diff.relative, replace refs). When the destination has commits this clone lacks, the block message says to run `git fetch` and push again. An unknown option now stops the scanner with exit 2, so a mistyped `--push` cannot skip the history scan quietly. The SKILL.md hook example passes `--push "$2"`, gives exit 2 its own message, and refuses a scanner older than 1.3.2. Not scanned: commit messages, author emails, tag names, and text inside compressed files. The test for byte-wise matching now runs under a UTF-8 locale, so it fails on 1.3.0 as it should. 14 new tests. |
| 1.3.1 | 2026-12-11 | The pre-push gate (`leak_scan.sh --gate`) no longer scans ignored files whose path is in no commit. Text inside dependency, cache and build folders (`node_modules`, `.venv`, `dist`) used to block clean pushes: in one real check, a client term matched a variable name inside a dependency, and 4 of 18 public repos would have been blocked with no leak. Data that was committed and then ignored is still scanned. Like before, the gate reads files on disk, not unpushed history. If git cannot list the files, the gate scans the whole folder. Hits are now detected from the scan output, not grep's exit status, so a split file list or an unreadable file cannot hide a match (this also fixes the full audit's currency check). Matching is byte-wise, so a Latin-1 byte cannot hide the rest of its line. The terms file is cleaned first (blank lines, CRLF endings, trailing spaces, a byte-order mark); an invalid pattern now stops the scan with exit 2 instead of silently matching nothing, and a missing terms file stops the full audit (the gate only warns). A relative `-t` path is read from where you run the script, not from inside the scanned folder. The SKILL.md hook example now passes `--gate`; it used to run the full audit on every push. 22 new tests. |
| 1.3.0 | 2026-08-06 | Fixed the scanner lookup for plugin installs. SKILL.md invoked `scripts/leak_scan.sh` through a single hardcoded `~/.claude/skills/skill-anonymizer/` path, which does not exist when the skill is installed as a plugin, so the audit silently never ran. All three call sites now resolve across `$CLAUDE_PLUGIN_ROOT`, `~/.claude/skills/`, and the plugin cache, and report "not found - tried [the paths]" on a miss. The pre-push hook now fails closed. |
| 1.2.0 | 2026-06-17 | Whole-repo leak audit: bundled `scripts/leak_scan.sh` (format-string currency, symbol-stripped raw figures, git history + tags + stale branches + GitHub release archives), semantic name-scan guidance, and a pre-push gate. |
| 1.0.0 | 2026-03-31 | Initial release. Three-category scan, replacement rules, git-filter-repo workflow. Tested with planted client data and history cleaning scenarios. |

## License

MIT
