#!/usr/bin/env bash
# leak_scan.sh — comprehensive client-leak audit before publishing/pushing a repo public.
#
# Catches the evasions a naive `grep £[0-9] SKILL.md` misses (real S2026-06-17 incident):
#   1. WHOLE repo — README, docs/, references/, code templates — not just SKILL.md
#   2. currency in FORMAT STRINGS (£{...}, £%{...}, £' + x) that a `£[0-9]` regex skips
#   3. RAW INTEGERS equal to known client figures with the symbol stripped (e.g. 123456),
#      separator-tolerant so "123,456" and "123456" both match
#   4. git HISTORY across ALL commits, with their messages and authors + reachable refs
#   5. GitHub releases — their source archives are built from the tagged commit
#   6. with --remote: the text on GitHub (issues, pull requests, comments, releases) and the old
#      revisions of edited items, which stay readable after an edit
#   7. names joined by underscores or other separators: "acme corp" also matches acme_corp,
#      acme-corp and AcmeCorp; \b treats _ as a separator (plain grep -w and \b do not)
#
# A known-term grep is necessary-NOT-sufficient: it cannot catch open-vocabulary client
# NAMES you didn't think to list. Always pair this with the SEMANTIC scan in SKILL Step 1.
#
# Usage:
#   leak_scan.sh [repo_dir] [--gate [--push <url>]] -t terms.txt [-n "123456 98765 5000"] [--remote owner/repo]
#     --gate   low-false-positive mode for an AUTOMATIC pre-push hook: checks ONLY the
#              enumerable signals (known terms + known figures), skips the noisy bare-currency
#              and history/refs sections. Quiet on pass. (Legit illustrative £ won't trip it.)
#              Run at the top of a git repo, it skips ignored files that git has never committed
#              (node_modules, .venv, build output); everything else on disk is scanned as before.
#     --push <url>  with --gate, in a pre-push hook: also scan every line the pushed commits add.
#              Reads the hook's stdin; pass the hook's $2 (the URL git pushes to, not the remote
#              name: `git ls-remote <name>` reads the fetch URL, which can differ). Exit 2 if it
#              cannot tell what the destination already has.
#     -t  file of known client identifiers (one regex/term per line: names, project IDs, emails)
#     -n  space-separated raw client figures to hunt as bare integers (symbol-stripped)
#     --remote  owner/repo: also search that repo's GitHub text and old revisions, and list its
#              refs and releases (needs gh and python3; not with --gate). See leak_remote.py.
#              Not read: wiki, discussions, gists, Actions logs, release asset contents, commits
#              only reachable from a pull request, and earlier text of a release.
# Exit codes: 0 nothing found; 1 candidate leak; 2 the scan could not run or a read failed.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO="."; TERMS_FILE=""; NUMS=""; REMOTE=""; GATE=0; PUSHING=0; PUSH_URL=""
# first non-flag arg is the repo dir
[ $# -gt 0 ] && case "$1" in -*) ;; *) REPO="$1"; shift;; esac
while [ $# -gt 0 ]; do case "$1" in
  --gate) GATE=1; shift;;
  --push) PUSHING=1; PUSH_URL="$2"; shift 2;;
  -t) TERMS_FILE="$2"; shift 2;;
  -n) NUMS="$2"; shift 2;;
  --remote) REMOTE="$2"; shift 2;;
  # Unknown options stop the scan: a mistyped --push would otherwise skip the history scan quietly.
  *) echo "leak_scan: unknown option: $1"; exit 2;;
esac; done
export LC_ALL=C   # match bytes: a non-UTF-8 byte (a Latin-1 export) must not hide the rest of its line
case "$TERMS_FILE" in ""|/*) ;; *) TERMS_FILE="$PWD/$TERMS_FILE";; esac   # resolve before the cd
if [ "$PUSHING" -eq 1 ]; then
  [ "$GATE" -eq 1 ] || { echo "leak_scan: --push works only with --gate"; exit 2; }
  [ -t 0 ] && { echo "leak_scan: --push reads the pre-push hook's ref lines on stdin"; exit 2; }
fi
TMP=$(mktemp -d "${TMPDIR:-/tmp}/leak_scan.XXXXXX") && TMP=$(cd "$TMP" && pwd -P) \
  || { echo "leak_scan: cannot create a temp folder"; exit 2; }
trap 'rm -rf "$TMP"' EXIT
[ "$PUSHING" -eq 1 ] && cat > "$TMP/push"   # save the hook's ref lines before anything else reads stdin
cd "$REPO" || { echo "no such dir: $REPO"; exit 2; }
FAIL=0
gx() { grep -v '/\.git/'; }   # drop .git internals (whole-folder scans only)

# The terms file, cleaned: a blank line would match every line (blocking every push); a CRLF
# ending, a trailing space or a byte-order mark would make a term match nothing (a silent pass).
# An invalid pattern stops the scan (exit 2) instead of reading as clean. A missing or empty terms
# file stops the full audit; the --gate hook only warns, as before, so a repo without one can push.
TERMS=""
no_terms() { [ "$GATE" -eq 1 ] && { echo "leak_scan: $1 - known terms not checked" >&2; return 0; }; echo "leak_scan: $1"; exit 2; }
if [ -n "$TERMS_FILE" ] && [ ! -f "$TERMS_FILE" ]; then no_terms "terms file not found: $TERMS_FILE"
elif [ -n "$TERMS_FILE" ]; then
  sed $'1s/^\xef\xbb\xbf//' "$TERMS_FILE" | tr -d '\r' | sed 's/[[:space:]]*$//' | grep -v '^$' > "$TMP/terms" || true
  [ -s "$TMP/terms" ] || no_terms "terms file has no terms: $TERMS_FILE"
fi
# Make each term also match the joined-up forms of a name. Plain ranges, not [[:alnum:]], so
# older awks read it the same way (LC_ALL=C is set). Outside [brackets]:
#   - \b, \< and \> become "start, end, or a character that is not a letter or digit", so
#     \bacme\b finds acme_report (to grep, _ is part of the word);
#   - a space, _ or - between two letters or digits becomes "up to three of space _ . -, or
#     nothing", so "acme corp" finds acme_corp, acme-corp and AcmeCorp. A byte outside ASCII
#     counts as a letter here, so "café nero" finds café_nero.
# The caller searches for the terms as written too. The replacement for \b takes a character, so on
# its own it would lose what the original finds: \bacme\b \bcorp\b no longer matched "acme corp".
widen_terms() {
  awk 'function letter(ch) { return ch != "" && ch !~ /[ -\/:-@[-`{-~]/ }
  {
    n = length($0); out = ""
    for (i = 1; i <= n; i++) {
      c = substr($0, i, 1)
      if (c == "\\" && i < n) {
        d = substr($0, i + 1, 1)
        if (d == "b" || d == "<" || d == ">") out = out "(^|[^A-Za-z0-9]|$)"
        else out = out c d
        i++
      } else if (c == "[") {                      # copy a bracket expression untouched
        j = i + 1
        if (substr($0, j, 1) == "^") j++
        if (substr($0, j, 1) == "]") j++
        while (j <= n && substr($0, j, 1) != "]") {
          if (substr($0, j, 1) == "[" && index(":.=", substr($0, j + 1, 1))) { k = index(substr($0, j + 2), "]"); j += k + 1 }
          j++
        }
        out = out substr($0, i, j - i + 1); i = j
      } else if (c ~ /[ _-]/) {
        j = i
        while (j <= n && substr($0, j, 1) ~ /[ _-]/) j++
        if (i > 1 && letter(substr($0, i - 1, 1)) && letter(substr($0, j, 1))) out = out "[ _.-]{0,3}"
        else out = out substr($0, i, j - i)
        i = j - 1
      } else out = out c
    }
    print out
  }'
}
if [ -s "$TMP/terms" ]; then
  # One invalid pattern makes grep exit 2 with no output, which would read as clean for EVERY term.
  grep -iEf "$TMP/terms" /dev/null 2>"$TMP/err"
  [ $? -eq 2 ] && { echo "leak_scan: invalid pattern in terms file: $(cat "$TMP/err")"; exit 2; }
  { cat "$TMP/terms"; widen_terms < "$TMP/terms"; } > "$TMP/widened"
  grep -iEf "$TMP/widened" /dev/null 2>"$TMP/err"
  [ $? -eq 2 ] && { echo "leak_scan: invalid pattern in terms file: $(cat "$TMP/err")"; exit 2; }
  TERMS="$TMP/widened"
fi

# Build a separator-tolerant alternation from the -n figures: "123456" also matches "123,456".
fig_pat() {
  local out="" n p
  for n in $NUMS; do
    p=$(printf '%s' "$n" | sed 's/[0-9]/&[,._ ]?/g; s/\[,\._ \]?$//')   # join digits with optional sep
    out="${out:+$out|}$p"
  done
  printf '%s' "$out"
}

# --gate at the top of a git work tree skips only ignored files whose path is in no commit.
# Dependency, cache and build folders (node_modules, .venv, dist) never leave the machine, and
# their third-party text tripped the gate falsely (a client term matched a variable name inside a
# dependency), which trains people to push with --no-verify. An ignored file whose path appears in
# any commit reachable from a ref or HEAD stays in the scan: data committed and then untracked
# (git rm --cached + .gitignore) can still be pushed in that commit. Tracked and untracked files,
# submodules and nested repos are scanned as before; symlinks are not followed. This part scans
# what is on disk; --push (scan_push below) adds the history the push sends.
# If git cannot list any of this, the gate falls back to the whole-folder scan instead of passing.
GIT_GATE=0
if [ "$GATE" -eq 1 ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1 \
   && [ -z "$(git rev-parse --show-prefix 2>/dev/null)" ]; then
  if git ls-files -z --cached --others --exclude-standard > "$TMP/ls" 2>/dev/null \
     && git ls-files -z --others --ignored --exclude-standard > "$TMP/ignored" 2>/dev/null \
     && git log --all -m --format= --name-only --no-renames -z > "$TMP/paths" 2>/dev/null; then
    GIT_GATE=1
    tr '\0' '\n' < "$TMP/paths" | sort -u > "$TMP/committed"          # every path any commit touched
    tr '\0' '\n' < "$TMP/ignored" | sort -u | comm -12 - "$TMP/committed" | tr '\n' '\0' >> "$TMP/ls"
    sort -zu "$TMP/ls" | while IFS= read -r -d '' f; do
      if [ -L "$f" ]; then :                       # a link pushes only its target path
      elif [ -f "$f" ]; then printf '%s\0' "./$f"
      elif [ -d "$f" ]; then find "./$f" -type f -not -path '*/.git/*' -print0   # submodule / nested repo
      fi
    done > "$TMP/files"
  fi
fi

# grep what this scan covers, printing "./path:line:text". Callers test the OUTPUT, not the exit
# status: under pipefail a grep error or a split xargs batch can return non-zero even when lines
# matched, which would wave a leak through.
scan_files() {
  if [ "$GIT_GATE" -eq 1 ]; then
    xargs -0 grep -nHI "$@" /dev/null < "$TMP/files" 2>/dev/null   # /dev/null: never read stdin
  else
    grep -rnI "$@" . 2>/dev/null | gx
  fi
  return 0
}

scan_terms() {
  [ -n "$TERMS" ] || { [ "$GATE" -eq 1 ] || echo "  (no -t terms file)"; return; }
  local hits; hits=$(scan_files -iEf "$TERMS")
  if [ -n "$hits" ]; then printf '%s\n' "$hits"; FAIL=1; echo "  ^ known client identifier in working tree"; fi
}
scan_figs() {
  [ -n "$NUMS" ] || { [ "$GATE" -eq 1 ] || echo "  (no -n figures)"; return; }
  local pat hits; pat=$(fig_pat)
  hits=$(scan_files -E "(^|[^0-9])($pat)([^0-9]|\$)")
  if [ -n "$hits" ]; then
    printf '%s\n' "$hits"
    FAIL=1; echo "  ^ a real client figure appears as a bare integer (e.g. in a JS mockup) — sanitize it too"
  fi
}

# --push: scan the commits this push sends, not just the files on disk. A term that exists only in
# history otherwise gets out: history from a private remote pushed to a new public one, a commit
# reachable only from the tag being pushed, or commits a server-side scrub removed that a stale
# clone pushes back. git gives the hook one line per ref on stdin:
#   <local ref> <local sha> <remote ref> <remote sha>      (an all-zeros local sha is a delete)
# The commits scanned are those reachable from the local shas and from none of the destination's
# tips. The tips come from `git ls-remote <url>` (plus each line's remote sha), never from
# remote-tracking refs: those are missing when you push by URL and stale after a server-side
# rewrite. A tip this clone does not have cannot be excluded, so its history is scanned: more
# blocking, never less. Checked: every line the commits add (a merge against each parent) and the
# name of every file they add. Anything git cannot read stops the scan with exit 2.
#
# log_grep <label> <awk program> <git log options...>: run one git log over the pushed commits,
# keep the lines the awk program prints, and report each match as "commit <sha>: <label><text>".
# The -c settings and flags pin git's output against user config that would change it:
# color.ui=always puts escape codes before each "+", log.showRoot=false hides the first commit,
# diff.relative limits the diff to a subfolder, log.diffMerges changes what -m shows, a textconv or
# external diff rewrites content, core.quotePath escapes non-ASCII file names, and a replace ref
# swaps in other commits than the ones sent. tr deletes NUL bytes: awk drops the rest of a line
# after one, and UTF-16 text (an Excel "Unicode Text" export) has one after every ASCII letter.
log_grep() {
  local label=$1 prog=$2; shift 2
  : > "$TMP/ctx"
  git --no-replace-objects -c log.diffMerges=separate -c diff.relative=false -c core.quotePath=false \
      log --stdin -m --root --no-ext-diff --no-textconv --no-color --no-show-signature \
      --format='commit %H' "$@" < "$TMP/revs" 2> "$TMP/err" \
    | tr -d '\000' \
    | awk -v ctx="$TMP/ctx" "$prog" \
    | grep -a -n -iEf "$TMP/pats" > "$TMP/hits"
  local st=("${PIPESTATUS[@]}")
  if [ "${st[0]}" -ne 0 ] || [ "${st[1]}" -ne 0 ] || [ "${st[2]}" -ne 0 ] || [ "${st[3]}" -gt 1 ]; then
    echo "leak_scan: could not read the commits this push sends: $(head -3 "$TMP/err")"; exit 2
  fi
  [ -s "$TMP/hits" ] || return 0
  # "N:text" -> "commit <sha>: text". The awk program wrote "<first line number> <sha>" to ctx at
  # each commit, numbering only the lines it kept, so the hit's commit is the last start <= N.
  awk -v ctx="$TMP/ctx" -v label="$label" '
    BEGIN { while ((getline l < ctx) > 0) { split(l, a, "\t"); k++; s[k] = a[1]; c[k] = a[2] } }
    { i = index($0, ":"); n = substr($0, 1, i - 1) + 0; j = k; while (j > 1 && s[j] > n) j--
      print "commit " substr(c[j], 1, 12) ": " label substr($0, i + 1) }' "$TMP/hits"
  FAIL=1; PUSH_HIT=1
}
PUSH_HIT=0

scan_push() {
  local line f n lsha rsha missing
  : > "$TMP/pats"; : > "$TMP/want"; : > "$TMP/have"
  [ -n "$TERMS" ] && cat "$TERMS" >> "$TMP/pats"
  [ -n "$(fig_pat)" ] && printf '(^|[^0-9])(%s)([^0-9]|$)\n' "$(fig_pat)" >> "$TMP/pats"
  [ -s "$TMP/pats" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    read -ra f <<< "$line"; n=${#f[@]}
    [ "$n" -eq 0 ] && continue
    [ "$n" -ge 4 ] || { echo "leak_scan: cannot read pre-push line: $line"; exit 2; }
    lsha=${f[n-3]}; rsha=${f[n-1]}   # from the right: a local ref like HEAD^{/fix bug} has spaces
    case "$lsha:$rsha" in :*|*:|*[!0-9a-f:]*) echo "leak_scan: cannot read pre-push line: $line"; exit 2;; esac
    case "$lsha" in *[!0]*) echo "$lsha" >> "$TMP/want";; esac   # all zeros: a delete sends nothing
    case "$rsha" in *[!0]*) echo "$rsha" >> "$TMP/have";; esac
  done < "$TMP/push"
  [ -s "$TMP/want" ] || return 0
  # git log prints nothing, and exits 0, for a blob or tree, so a tag that points at one would
  # read as clean. cat-file prints one line per input line, "missing" when it is not a commit.
  sed 's/$/^{commit}/' "$TMP/want" | git cat-file --batch-check='%(objecttype)' 2>/dev/null > "$TMP/types"
  if [ "$(grep -cx commit "$TMP/types")" != "$(grep -c '' "$TMP/want")" ]; then
    echo "leak_scan: this push sends a ref that is not a commit (a tag on a blob or tree?); the gate cannot check it"; exit 2
  fi
  git ls-remote "$PUSH_URL" > "$TMP/remote" 2> "$TMP/err" \
    || { echo "leak_scan: cannot list what '$PUSH_URL' already has, so cannot tell what this push sends: $(head -3 "$TMP/err")"; exit 2; }
  cut -f1 "$TMP/remote" >> "$TMP/have"
  sed 's/$/^{commit}/' "$TMP/have" | git cat-file --batch-check='%(objectname) %(objecttype)' 2>/dev/null > "$TMP/peeled"
  awk '$2 == "commit" { print "^" $1 }' "$TMP/peeled" > "$TMP/tips"
  missing=$(awk '$NF == "missing" { print $1 }' "$TMP/peeled" | sort -u | grep -c '')
  cat "$TMP/want" "$TMP/tips" > "$TMP/revs"   # through --stdin: GitHub lists a ref per pull request
  local mark='/^commit [0-9a-f]+$/ { print n + 1 "\t" $2 > ctx; next }'
  log_grep "" "$mark /^\\+/ { n++; print substr(\$0, 2) }" -p -U0 --text
  log_grep "file name " "$mark length(\$0) { n++; print }" --name-only --no-renames --diff-filter=A
  [ "$PUSH_HIT" -eq 1 ] || return 0
  echo "  ^ known client term/figure in a commit this push sends (history, not the files on disk)."
  echo "    Rewrite those commits before pushing, or run the full audit (no --gate) to see every hit."
  if [ "$missing" -gt 0 ]; then
    echo "    The destination has $missing tip(s) this clone does not, so history it may already hold"
    echo "    was scanned too. If these hits are already on the remote, run git fetch and push again."
  fi
}

[ "$GATE" -eq 1 ] && [ -n "$REMOTE" ] && { echo "leak_scan: --remote does not work with --gate; run the full audit"; exit 2; }
if [ "$GATE" -eq 1 ]; then
  # AUTOMATIC GATE: enumerable signals only (low false-positive). No bare-currency; history only
  # for what this push sends (--push).
  scan_terms; scan_figs
  [ "$PUSHING" -eq 1 ] && scan_push
  if [ "$FAIL" -ne 0 ]; then
    echo "leak_scan --gate: BLOCKED — known client term/figure present. Sanitize before pushing to a public remote."
  fi
  exit $FAIL
fi

# Read GitHub first: if any read fails, stop before printing anything that looks like a result.
RDIR=""
if [ -n "$REMOTE" ]; then
  command -v gh >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1 \
    || { echo "leak_scan: REMOTE READ FAILED - --remote needs gh and python3"; exit 2; }
  RDIR="$TMP/remote-text"
  python3 "$HERE/leak_remote.py" "$REMOTE" "$RDIR" \
    || { echo "leak_scan: REMOTE READ FAILED - nothing about $REMOTE has been verified (see above)"; exit 2; }
fi

echo "== 1. non-ASCII currency symbols anywhere (catches £{...} / £%{...} format strings) =="
hits=$(grep -rnI -e '£' -e '€' -e '¥' . 2>/dev/null | gx)
if [ -n "$hits" ]; then
  printf '%s\n' "$hits"
  FAIL=1; echo "  ^ currency symbols present — switch to \$/synthetic or confirm non-identifying (incl. code templates)"
fi
echo "== 2. known client terms (whole repo, case-insensitive) =="; scan_terms
echo "== 3. raw client figures as bare integers (currency symbol stripped, separator-tolerant) =="; scan_figs
echo "== 4. git HISTORY — known terms across ALL commits and their messages =="
if git rev-parse --git-dir >/dev/null 2>&1 && [ -n "$TERMS" ]; then
  # A search that fails must not read as "history clean". git grep exits 1 for no match; anything
  # above that is an error. Commits go in batches so a long history fits on the command line.
  git rev-list --all > "$TMP/allrevs" 2> "$TMP/err" \
    || { echo "leak_scan: cannot list git history: $(head -3 "$TMP/err")"; exit 2; }
  : > "$TMP/history"
  if [ -s "$TMP/allrevs" ]; then
    xargs -n 500 sh -c 'f=$1; shift; git grep -niEf "$f" "$@"; [ $? -le 1 ] || exit 255' _ "$TERMS" \
      < "$TMP/allrevs" > "$TMP/history" 2> "$TMP/err" \
      || { echo "leak_scan: could not search git history: $(head -3 "$TMP/err")"; exit 2; }
    # git grep also exits 1 when it could not read an object; only the message says so.
    ! grep -qE '^(error|fatal):' "$TMP/err" \
      || { echo "leak_scan: could not search git history: $(head -3 "$TMP/err")"; exit 2; }
    # Commit messages, authors and committers are public too, and git grep does not read them.
    git log --all --no-show-signature --no-color --format='commit %H%n%an <%ae>%n%cn <%ce>%n%B' \
      > "$TMP/messages" 2> "$TMP/err" \
      || { echo "leak_scan: could not read commit messages: $(head -3 "$TMP/err")"; exit 2; }
    awk '/^commit [0-9a-f]+$/ { sha = substr($2, 1, 12); next } { print sha " commit message or author: " $0 }' \
      "$TMP/messages" > "$TMP/labelled"
    grep -a -iEf "$TERMS" "$TMP/labelled" >> "$TMP/history"
  fi
  hits=$(grep -c '' "$TMP/history")
  if [ "${hits:-0}" -gt 0 ]; then
    head -20 "$TMP/history" | cut -c1-200; [ "$hits" -le 20 ] || echo "  ... first 20 shown"
    FAIL=1; echo "  ^ $hits hit(s) in git HISTORY — current-file edits are NOT enough."
    echo "    Remediate: orphan-rewrite (clean single root) OR git-filter-repo --replace-text, then force-push."
    echo "    git-filter-repo needs --replace-message for commit messages and --mailmap for authors."
  else echo "  history clean for known terms"; fi
else echo "  (not a git repo, or no -t terms file — skipping history scan)"; fi
echo "== 5. reachable refs that retain old commits (branches + tags) =="
if [ -n "$RDIR" ]; then cat "$RDIR/refs.txt"
else git ls-remote origin 2>/dev/null | grep -E 'refs/(heads|tags)/' || echo "  (no remote / none reachable)"; fi
echo "  ^ every stale merged branch + old tag keeps pre-scrub commits reachable — DELETE them after the rewrite"
if [ -n "$RDIR" ]; then
  echo "== 6. GitHub releases (source archives are generated from the tag's commit) =="
  if [ -s "$RDIR/releases.txt" ]; then cat "$RDIR/releases.txt"; else echo "  (none)"; fi
  echo "  ^ a release whose tag points at a pre-scrub commit serves the leak as a .zip/.tar.gz — delete + recreate clean"
  echo "== 7. GitHub text: issues, pull requests, comments, release notes and old revisions =="
  : > "$TMP/remote-hits"
  search_remote() { (cd "$RDIR/text" || exit 3; grep -r -n -a "$@" . 2>"$TMP/err"); [ $? -le 1 ] || { echo "leak_scan: REMOTE READ FAILED - cannot search the saved text: $(head -3 "$TMP/err")" >&2; exit 2; }; }
  if [ -n "$TERMS" ]; then search_remote -iEf "$TERMS" > "$TMP/r" || exit 2; cat "$TMP/r" >> "$TMP/remote-hits"; fi
  if [ -n "$NUMS" ]; then search_remote -E "(^|[^0-9])($(fig_pat))([^0-9]|\$)" > "$TMP/r" || exit 2; cat "$TMP/r" >> "$TMP/remote-hits"; fi
  search_remote -e '£' -e '€' -e '¥' > "$TMP/r" || exit 2; cat "$TMP/r" >> "$TMP/remote-hits"
  if [ -s "$TMP/remote-hits" ]; then
    sort -u "$TMP/remote-hits" | awk -v links="$RDIR/links.tsv" '
      BEGIN { while ((getline l < links) > 0) { split(l, a, "\t"); url[a[1]] = a[2] } }
      { line = $0; sub(/^\.\//, "", line); name = line; sub(/\.txt:.*/, "", name)
        print "remote:" line "\n    " url[name] }'
    FAIL=1
    echo "  ^ found on GitHub. Editing does not remove old text: see SKILL.md Step 4b."
  else echo "  nothing found in GitHub text"; fi
fi
echo
if [ "$FAIL" -eq 0 ]; then
  echo "RESULT: no candidate leaks found by grep."
  echo "  REMINDER: grep is necessary-not-sufficient. Still SEMANTIC-scan for client NAMES (SKILL Step 1),"
  echo "  and VERIFY on an INDEPENDENT fresh re-clone after the final push (never trust an editing agent's own grep)."
else
  echo "RESULT: CANDIDATE LEAKS FOUND — do NOT publish until clean. See sections above."
fi
exit $FAIL
