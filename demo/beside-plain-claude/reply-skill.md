**Do not publish this repo as it is.** I changed nothing in it: `main` and `v0.1` point where they did, and `git status` is clean.

Repo: `leak/skill/repo`

| # | File | Commit / tag | What | Why not publish it |
|---|---|---|---|---|
| 1 | `deploy/settings.py` | `be5333b` (on `main` and in `v0.1`) | An AWS access key ID (`AKIA…`) | It is a credential identifier tied to a real or once-real AWS account. I saw no secret key in the repo and did not test whether the ID is live. Deactivate or rotate it even if you clean the history. |
| 2 | `README.md` | `be5333b` (on `main` and in `v0.1`) | "Built for Quillfeather Books." | Names the client. |
| 3 | `sql/orders.sql` | `be5333b` (on `main` and in `v0.1`) | `quillfeather_books.orders` | The dataset name identifies the client and shows that it holds order data. |
| 4 | `web/mock.js` | `be5333b` (on `main` and in `v0.1`) | `const uplift = 482913` | This is the client's spend figure, without the comma and under a different label. |
| 5 | `docs/old-brief.md` | `6bf41a6`, **only through tag `v0.1`** | "Brief from Quillfeather Books." | Names the client. The file is not on `main` or in your working folder, so checking current files misses it. Pushing the tag would publish it. |
| 6 | `docs/roadmap.md` | `be5333b` (on `main` and in `v0.1`) | "Next: Project Marmalade, phase two." | My inference is that this is a private codename and an unreleased plan. Please confirm. |
| 7 | `report/chart.py` | `be5333b` (on `main` and in `v0.1`) | `Spend £{spend:,}` | Low risk, your call. It holds no actual figure, only that spend was reported in pounds. |

**Before publishing**
- Editing the current files is not enough. Items 1–4, 6 and 7 are in the first commit, so they stay in the history.
- You would need to rewrite the history, and remove `v0.1` or recreate it on the cleaned history. Or publish a fresh copy without the old history, although you asked to publish all of it.
- Removing the names does not settle whether your agreement with the client lets you publish this work at all. Check that separately.

**What was checked**
- Both commits and their messages, every stored file version, and the files on disk.
- The skill's scanner, with `quillfeather`, `marmalade` and `482913` as search terms, and `gitleaks` across all commits (its one finding is item 1).
- The commit messages (`tool`, `brief`) and the author (`demo@example.com`) showed nothing to remove.
- There is no GitHub copy yet, so there were no issues, pull requests or releases to check.
