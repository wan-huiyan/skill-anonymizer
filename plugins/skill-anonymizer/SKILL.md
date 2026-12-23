---
name: skill-anonymizer
description: |
  Scan Claude Code skills for client-specific or sensitive data and anonymize them for
  safe public sharing. Use this skill whenever publishing a skill to GitHub, sharing a
  skill with others, or when the user says "anonymize skill", "clean skill for sharing",
  "remove client data from skill", "prepare skill for publishing", or "check skill for
  sensitive data". Also trigger proactively before running publish-skill — skills derived
  from client work almost always contain identifying information that needs cleaning.
  Handles both the current file content AND git history (using git-filter-repo to rewrite
  history while preserving commit structure). A known-term grep is necessary-NOT-sufficient:
  open-vocabulary identifiers (private skill/codenames) evade it — pair it with a SEMANTIC scan,
  and verify on the LIVE full-repo artifact (every file, including ones you didn't touch).
  Also searches issues, pull requests, comments, releases and old edit revisions on GitHub
  (`--remote`). Bundled `scripts/leak_scan.sh` runs the whole-repo audit — currency in FORMAT STRINGS (`£{...}`,
  `£%{...}`) that a `£[0-9]` regex misses, raw client figures as bare integers (symbol stripped),
  git history + tags + stale branches + GitHub release source-archives — and can be wired as a
  pre-push hook so a leak is blocked before it leaves the machine.
author: Claude Code
version: 1.4.0
date: 2026-12-23
---

# Skill Anonymizer

Skills built during client engagements absorb specific details: brand names, GCP project
IDs, exact revenue figures, p-values from specific analyses. These details make the skill
more concrete and useful locally, but they become a data leak when the skill is published
to a public GitHub repo. The methodology and patterns are valuable to share; the
client-specific numbers are confidential.

This skill systematically finds and removes identifying information while preserving the
skill's instructional value.

**It looks for the names and figures of your work, not for keys.** Run
[gitleaks](https://github.com/gitleaks/gitleaks) beside it for access keys and tokens:
`gitleaks git <repo> --log-opts=--all`.

## When This Applies

- Before publishing any skill to GitHub (especially via `publish-skill`)
- When a skill was built during a client engagement
- When the user wants to share a skill with colleagues
- After updating a published skill with findings from a specific project

## Step 1: Scan for Sensitive Data

Read the skill's SKILL.md and all files in references/. Search for these categories:

### Category A: Direct Identifiers (always remove)
- **Company/brand names** — client names, competitor names mentioned by name
- **GCP/AWS/Azure project IDs** — `project-name-12345`, `acme-prod-123`, etc.
- **Dataset paths** — `company.dataset.table`, S3 bucket names
- **Email addresses** — `user@company.com`
- **Domain names** — `company.com`, internal URLs
- **API keys or tokens** — even placeholder-looking ones

### Category B: Quasi-Identifiers (anonymize with relative terms)
- **Exact currency amounts** — £123K, $4.5M, €67K
  - Replace with relative terms: "a significant uplift", "~30% improvement"
  - Or use illustrative generic amounts: "e.g., $50K-200K depending on scale"
- **Exact p-values from specific analyses** — p=0.012, p=0.34
  - Replace with ranges: "p < 0.05", "p worsened ~3x"
- **Exact dates from specific engagements** — "the 3-6 June campaign"
  - Replace with generic: "a 4-day campaign window"
- **Correlation values from specific datasets** — r=0.91 for a specific metric
  - Keep if they illustrate a general pattern; remove the variable name if identifying

### Category C: Contextual Identifiers (judge case by case)
- **Industry-specific details** that narrow to a single company
- **Geographic specifics** — "a Leeds-based toy shop" → "a retailer"
- **Exact team sizes, revenue ranges** that identify the client
- **Specific product categories** if they're identifying

### Numeric & format-string evasions a `£[0-9]` grep misses (run `scripts/leak_scan.sh`)

A naive `grep '£[0-9]' SKILL.md` is the audit that let a real leak ship publicly for ~2 months
(S2026-06-17). Three blind spots, all caught by the bundled scanner:

- **Currency in FORMAT STRINGS.** `print(f"...£{x}")`, a Plotly `hovertemplate: '£%{y}'`, or
  `'£' + n` in a JS code template — the `£` isn't followed by a digit, so `£[0-9]` skips it. Grep the
  **bare symbol** (`grep -rnI -e '£' -e '€' -e '¥'`), never `£[0-9]`.
- **Raw integers with the symbol stripped.** You anonymize `£123,456` in the prose but a JS mockup
  still has `effect: 123456` / `ciLow: -98765` — the headline figure as a bare integer. Hunt the
  **digits of every known client figure** independently of the currency symbol.
- **Wrong file scope.** The leak is rarely only in `SKILL.md` — it's in `README.md`, `docs/`,
  `references/`, demo HTML, and code templates. Scan the **whole repo** (and skip binary files: `-I`).

The bundled scanner encodes all three plus the history / refs / release checks (Step 4a/5).

**Resolve the scanner's path before invoking it.** A plugin install puts it under
`~/.claude/plugins/cache/<marketplace>/skill-anonymizer/<version>/scripts/`, NOT under
`~/.claude/skills/`, so a single hardcoded `~/.claude/skills/...` path silently misses. Check all
three roots (this same block is reused in Step 5 and in the pre-push hook below):

```bash
# Resolve across all three install roots. A plugin install creates neither of the first two.
S="${CLAUDE_PLUGIN_ROOT:+${CLAUDE_PLUGIN_ROOT}/scripts/leak_scan.sh}"
[ -f "$S" ] || S="$HOME/.claude/skills/skill-anonymizer/scripts/leak_scan.sh"
[ -f "$S" ] || S="$(find -L "$HOME/.claude/plugins/cache" -mindepth 5 -maxdepth 5 \
    -path '*/skill-anonymizer/*/scripts/leak_scan.sh' 2>/dev/null \
  | awk -F/ '{print $(NF-2)"\t"$0}' | sort -V -k1,1 | tail -1 | cut -f2-)"

if [ -f "$S" ]; then
  bash "$S" <repo> -t known_terms.txt -n "123456 98765 5000" --remote owner/repo
  # exit non-zero = candidate leaks. Still grep-class — pair with the semantic name scan below.
else
  echo "leak_scan.sh: not found - tried \$CLAUDE_PLUGIN_ROOT/scripts/, ~/.claude/skills/skill-anonymizer/scripts/, and the plugin cache"
fi
```

Two details in that resolver are load-bearing, each from a real defect: the `awk` ranks on the
**version** segment alone (a plain `sort -V` over whole paths ranks by marketplace name, letting
`aaa-mkt/2.5.0` lose to `zzz-mkt/1.0.0`), and it uses `find` rather than a shell glob (zsh's
`nomatch` fails a non-matching glob at expansion time, before `2>/dev/null` can apply). Report a
failed lookup as "not found - tried [the paths]", never a bare "not installed" — a failed lookup
is not evidence about install state.

### A known-term grep is necessary, NOT sufficient — add a semantic scan

A grep/regex sweep only catches identifiers you can **enumerate in advance** (the brand names,
project IDs, `/Users/<name>` paths, `sk-` keys you already know). It is blind to **open-vocabulary
identifiers** — most dangerously, **private skill names / internal codenames** that look like
ordinary kebab-case but encode client work:

- a hardcoded list in a script, e.g. `TARGETS = {"baked-payload-stale-after-merge",
  "ssot-registry-lockstep-pins-upstream", "gha-auto-deploy-never-ran-skipped-mask"}` — real private
  trap-lessons, invisible to any fixed-token grep because you'd never think to grep for them;
- a comment that re-introduces telemetry while *abstracting* the name, e.g. "the single most
  name-invoked skill (~81 hits)" — the count + superlative is still private data even with the name gone.

So **pair the known-term grep with a SEMANTIC pass**: read every file (or fan out independent LLM
scanners) and ask *"is any token here a private/client identifier — a name, codename, count, or
inventory that reveals specific private work rather than generic methodology?"* The LLM recognizes a
client-shaped name a token list can't enumerate. In one real publish, a comprehensive grep came back
clean while a 3-scanner fan-out caught 3 such leaks. Also drop, don't ship, project-coupled scripts
that hardcode the user's private catalog (`recompute_with_overrides`-style override sets) — genericize
to an illustrative placeholder set with a "replace with your own" disclaimer.

Present findings to the user:

```
=== Sensitivity Scan: my-skill ===

DIRECT IDENTIFIERS (must remove):
  SKILL.md:327 — "acme-prod-123.analytics" (GCP project ID)
  SKILL.md:338 — "BrandX" (client brand name, 4 occurrences)

QUASI-IDENTIFIERS (should anonymize):
  SKILL.md:635 — "p from 0.011 to 0.022" (exact p-values from engagement)
  SKILL.md:164 — "£12K (+10%)" (exact amount, percentage is OK to keep)

CONTEXTUAL (your call):
  SKILL.md:190 — "a mid-size retailer" (narrows the industry)
  references/code_templates.md — clean, no identifiers found

Total: 12 direct, 8 quasi, 2 contextual
```

## Step 2: Create Replacement Rules

Build a replacement mapping. The goal is to preserve the instructional value while
removing identifying specifics:

**Good replacements:**
- `"BrandX"` → `"the retailer"` or `"the client"`
- `"acme-prod-123"` → `"your-project-id"`
- `"£123K"` → `"a moderate uplift"` or `"~$150K (illustrative)"`
- `"p=0.012"` → `"p < 0.05"`
- `"the paid metric had r=0.91"` → `"the paid channel metric had high correlation (r > 0.8)"`

**Bad replacements (lose instructional value):**
- `"p worsened from 0.011 to 0.022"` → `"p worsened"` (loses the magnitude)
  - Better: `"p worsened ~2x (from significant to non-significant)"`
- `"removing a correlated covariate increased effect by 10%"` → `"removing a covariate helped"`
  - Better: `"removing the contaminated covariate increased the effect estimate by ~10%"`

Save the replacement rules to a file for git-filter-repo:

```
# replacements.txt (for git-filter-repo --replace-text)
client_brand==>the client
project-id-12345==>your-project-id
£123K==>a moderate uplift
```

## Step 3: Apply to Current Files

Apply replacements to SKILL.md and all reference files. Review the diff with the user
before committing.

## Step 4: Clean Git History (if published repo)

If the skill is in a git repo (especially a public one), the old commits still contain
the sensitive data. Use `git-filter-repo` to rewrite history.

**For local-only repos** (never pushed), you can run in-place with `--force`:
```bash
cd /path/to/skill-dir
python3 -m git_filter_repo --replace-text /tmp/replacements.txt --replace-message /tmp/msg_replacements.txt --force
```

**For published repos**, clone fresh first to avoid accidental half-cleaned force-pushes:

```bash
# Install if needed
python3 -m pip install git-filter-repo

# Clone fresh (git-filter-repo requires a fresh clone)
git clone <repo-url> /tmp/skill-clean
cd /tmp/skill-clean

# Also create message replacements for commit messages
cat > /tmp/msg_replacements.txt << 'EOF'
ClientName==>client
BrandName==>the brand
EOF

# Rewrite all blobs AND commit messages
python3 -m git_filter_repo \
  --replace-text /tmp/replacements.txt \
  --replace-message /tmp/msg_replacements.txt \
  --force

# Verify: search entire history for leaks
git log --all -p --format="%B" | grep -c -i "pattern1\|pattern2"
# Must be 0

# Re-add remote and force push
git remote add origin <repo-url>
git push --force origin main
```

This preserves all commits (authorship, timestamps, messages) while cleaning the content.
The user should confirm the force push since it rewrites public history.

### Step 4a: a history rewrite is incomplete until you also purge refs, tags, and releases

`git-filter-repo` / an orphan-rewrite only fix what `main` reaches. These ALSO serve the old
(leaky) commits and must be cleaned, or the scrub is theatre (all bit the S2026-06-17 incident):

- **Stale merged branches** — every un-deleted feature branch keeps its pre-scrub commits
  reachable. `git ls-remote origin`, then `git push origin --delete <branch>` for each merged one.
- **Old tags** — a tag pinned to a pre-scrub commit is a permanent handle to the leak.
  `git push origin --delete refs/tags/vX`; re-create only on the clean commit.
- **GitHub releases** — a release's **source archives (`.zip`/`.tar.gz`) are generated from its
  tag's commit**, so a release on a leaky tag serves the leak as a download even after main is
  rewritten. `gh release delete vX --yes`, then recreate on the clean tag.

**Orphan-rewrite (nuke-all alternative to git-filter-repo)** when you want a single clean root and
don't need to preserve commit history (the README version table preserves the human changelog):
```bash
git checkout --orphan clean && git add -A && git commit -m "..."   # sanitized tree only
git branch -D main && git branch -m main && git push --force origin main
# then delete every stale branch / tag / release as above; re-tag + re-release on the clean commit
```
Past public exposure (forks, clones, GitHub's direct-SHA cache for ~90d) cannot be undone — the
rewrite stops *further* exposure. For highly sensitive data, also contact GitHub support to purge.

## Step 4b: GitHub issues, pull requests and comments keep old text

Editing a name out of an issue, pull request or comment changes what you see now. The old text
stays behind the **edited** menu, readable by anyone who can see the item.

**Find it.** The full audit with `--remote owner/repo` reads issues, pull requests, review
comments and reviews, comments, release notes, branch and tag names, old issue titles, and the old
revisions of edited items. Any read that fails stops it with exit 2.

```bash
bash "$S" . -t known_terms.txt --remote owner/repo      # $S as resolved in Step 1
```

**Remove an old revision.** The comment's author, or anyone with write access, can do it on the
web page: open the **edited** menu at the top of the comment, open the old version, choose
**Delete revision** (under Options, "Delete revision from history"). There is no API for it, so it is
done by hand, one revision at a time. Who edited and when stays visible; the text does not
([GitHub docs](https://docs.github.com/en/communities/moderating-comments-and-conversations/tracking-changes-in-a-comment)).
Edit the current text first, then delete every older revision that holds the name.

**What this does not cover.** Old issue titles stay in the timeline. A repository admin can delete
a whole issue (`gh issue delete <N>`), which loses its replies; pull requests cannot be deleted this
way, so ask GitHub support. The scanner cannot read earlier text of a release, and it does not read
the wiki, discussions, gists, Actions logs or files attached to releases.

Best of all, anonymize before you post anything public.

## Step 5: Post-Push Verification — on the LIVE FULL repo, not just your change set

Verify on the **published artifact**, and scan **every file in the repo — including files you never
edited.** A change-scoped gate (scanning only the files your edit touched) is blind to **pre-existing
leaks**: a leak can sit in a `README.md`, `docs/`, or sibling file that predates your change and that
your staging review never opened. Clone the merged main fresh and grep the whole tree:

```bash
git clone <repo-url> /tmp/verify-clean && cd /tmp/verify-clean
grep -rniE 'known|sensitive|terms|here' . --include='*.md' --include='*.py' --include='*.json' | grep -v '.git/'
# Must be empty — AND remember the grep is necessary-not-sufficient (Step 1): for a public push,
# also eyeball / semantic-scan the README + docs for client-shaped NAMES the grep can't enumerate.
```

In one real publish, staging was grep-clean and the change-scoped leak gate passed, yet the final live
grep over the *whole* merged repo caught a private name in a `README.md` that was never part of the
change — fixed with a follow-up PR. Verify the live artifact, every file, before declaring clean.

**Do not check with `grep -w` or `\b`.** To grep, `_` is part of a word, so `grep -w acme` misses
`acme_causal_impact`. The bundled scanner treats `_`, `-`, `.` and spaces as joins: `acme corp` in
the terms file also finds `acme_corp` and `AcmeCorp`.

**If an agent/subagent did the sanitizing, re-clone and grep YOURSELF — do not trust its self-reported
"clean."** In the S2026-06-17 incident a sanitization subagent reported "0 residual hits" but had left
`£{...}` format-string currency and raw mockup integers; an independent fresh
re-clone (+ a digits-too grep) caught them. Run the bundled scanner on the fresh clone with the figure
list, and confirm history is clean too:
```bash
git clone <repo-url> /tmp/verify-clean

# Resolve across all three install roots. A plugin install creates neither of the first two.
S="${CLAUDE_PLUGIN_ROOT:+${CLAUDE_PLUGIN_ROOT}/scripts/leak_scan.sh}"
[ -f "$S" ] || S="$HOME/.claude/skills/skill-anonymizer/scripts/leak_scan.sh"
[ -f "$S" ] || S="$(find -L "$HOME/.claude/plugins/cache" -mindepth 5 -maxdepth 5 \
    -path '*/skill-anonymizer/*/scripts/leak_scan.sh' 2>/dev/null \
  | awk -F/ '{print $(NF-2)"\t"$0}' | sort -V -k1,1 | tail -1 | cut -f2-)"

if [ -f "$S" ]; then
  bash "$S" /tmp/verify-clean \
    -t known_terms.txt -n "123456 98765 5000" --remote owner/repo   # exit 0 required
else
  echo "leak_scan.sh: not found - tried \$CLAUDE_PLUGIN_ROOT/scripts/, ~/.claude/skills/skill-anonymizer/scripts/, and the plugin cache"
  echo "The scan did NOT run — do not record this repo as verified clean."
fi
```

After force-pushing history (Step 4), also confirm a single file via the API:
```bash
gh api repos/owner/repo/contents/SKILL.md --jq '.content' | base64 -d | grep -c -i "sensitive_term"
# Must be 0
```

Note: GitHub may cache old commit data briefly. The reflog on GitHub is eventually
garbage-collected, but for highly sensitive data, consider contacting GitHub support
to purge cached objects.

## Strongest guarantee: gate it, don't just remember it

The audit only protects you if it actually runs. A checklist relies on someone remembering to run
it (the S2026-06-17 leak shipped because the pre-publish audit was either skipped or too shallow).
To make it **non-skippable** for a repo, wire the scanner as a git **pre-push hook** so any push
carrying a known client term/figure is blocked before it leaves the machine:

```bash
#!/usr/bin/env bash
# .git/hooks/pre-push  (chmod +x) — or point core.hooksPath at a shared hooks dir for all repos
# git passes the remote name and the URL it pushes to as $1 $2, and the refs it is about to push
# on stdin. Read stdin first, so nothing below can consume it before the scanner sees it.
input=$(cat)
# Resolve across all three install roots. A plugin install creates neither of the first two.
S="${CLAUDE_PLUGIN_ROOT:+${CLAUDE_PLUGIN_ROOT}/scripts/leak_scan.sh}"
[ -f "$S" ] || S="$HOME/.claude/skills/skill-anonymizer/scripts/leak_scan.sh"
[ -f "$S" ] || S="$(find -L "$HOME/.claude/plugins/cache" -mindepth 5 -maxdepth 5 \
    -path '*/skill-anonymizer/*/scripts/leak_scan.sh' 2>/dev/null \
  | awk -F/ '{print $(NF-2)"\t"$0}' | sort -V -k1,1 | tail -1 | cut -f2-)"

# Fail CLOSED: a hook that can't find its scanner must block the push, not wave it through.
if [ ! -f "$S" ]; then
  echo "pre-push BLOCKED: leak_scan.sh not found - tried \$CLAUDE_PLUGIN_ROOT/scripts/, ~/.claude/skills/skill-anonymizer/scripts/, and the plugin cache"
  exit 1
fi

# A scanner older than 1.3.2 ignores --push, so the history scan would be skipped without a word.
if ! grep -q -e '--push)' "$S"; then
  echo "pre-push BLOCKED: $S is older than skill-anonymizer 1.3.2 and cannot scan the history a push sends - update it"
  exit 1
fi

# --push "$2": the URL, not the remote name - a remote's push URL can differ from the URL
# `git ls-remote <name>` reads.
printf '%s\n' "$input" | bash "$S" "$(git rev-parse --show-toplevel)" --gate --push "$2" \
    -t .leakterms.txt -n "$(cat .leakfigs 2>/dev/null)"
case $? in
  0) ;;
  2) echo "pre-push BLOCKED: the leak scan could not run or could not tell what this push sends (see above)."; exit 1;;
  *) echo "pre-push BLOCKED: candidate client-data leak (see above)."; exit 1;;
esac
```

`--gate` scans the files on disk, except ignored files whose path is in no commit, so dependency,
cache and build folders (`node_modules`, `.venv`, `dist`) cannot block a clean push. Data that was
committed and then ignored is still scanned. `--push` adds the history the push sends: every line
added by a commit that the destination does not already have (UTF-16 text included), and the name
of every file those commits add, including commits reachable only from a pushed tag. What the
destination has comes from `git ls-remote` on the push URL, not from your remote-tracking refs,
which are missing when you push by URL and stale after someone rewrote the remote. If the
destination has commits your clone lacks, their history cannot be excluded, so old history it
already holds can block the push: the message then says to `git fetch` and push again. If the
destination cannot be listed, or a pushed tag points at a blob or tree, the push is blocked
(exit 2) rather than let through unchecked; so is an unknown option, and the hook refuses a
scanner older than 1.3.2. Not scanned: commit messages, author emails, tag names, and text inside
compressed files (.xlsx, .docx, .pdf, .zip). Run the full audit before a first public push.
Without `--gate` the hook would run the full audit on every push. A repo with no `.leakterms.txt`
pushes with a warning; an invalid pattern in the file blocks the push.

Keep `.leakterms.txt` / `.leakfigs` out of the repo (add to a global gitignore). This catches the
**enumerable** identifiers automatically; the open-vocabulary semantic name-scan (Step 1) still needs
a human/LLM pass before a *first* public publish. Enumerable-auto + semantic-once is the belt-and-braces.

## Key Principle

The methodology is the asset; the specific numbers are the liability. A skill that says
"removing a contaminated covariate improved p by ~2x" is just as instructional as one
that says "removing the correlated covariate improved p from 0.200 to 0.100" — but only
the first is safe to publish.
