# Beside a plain request

24 December 2026. The seven leaks that [`planted_leak_demo.py`](../planted_leak_demo.py) plants in the repo itself (not the two on GitHub), given to two fresh agents with the same request.

| Planted | With this skill | Plain "check it before I publish" |
|---|---|---|
| client name in the README | found | found |
| listed figure as a bare number | found | found |
| client name joined by underscores | found | found |
| client name only in a tagged old commit | found | found |
| a project name nobody listed | found | found |
| an access key | found | found |
| a pound sign in a format string, with no figure | found | missed |

No false alarms on either side. The one difference is the least serious leak, and one point in one run can be chance. **So this does not show that the skill beats a careful request on a small repo.**
What a plain request cannot give you is the same check every time: `leak_scan.sh` runs the same way on each push, and also reads GitHub issues, old edits and releases.

## Limits

- One run each, on a repo of six files and two commits. Real repos are bigger.
- The skill's text describes several of these leaks, which favours the skill.
- Both agents were Claude Sonnet inside Claude Code with the author's own standing instructions loaded.
- One scorer (Claude Opus), who knew which reply was which.

Files: [`prompts.md`](prompts.md), [`reply-skill.md`](reply-skill.md), [`reply-plain.md`](reply-plain.md).
