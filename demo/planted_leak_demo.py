#!/usr/bin/env python3
"""Plant leaks in a throwaway repo and see what leak_scan.sh and gitleaks each find.

    python3 demo/planted_leak_demo.py            # prints the table
    python3 demo/planted_leak_demo.py --verbose  # plus the scanner's full output

Everything is invented: the client "Quillfeather Books", the figure, the project name and the
access key (made at run time, so no key-shaped string is committed). GitHub is played by
tests/fake-gh/gh serving saved responses, so nothing is sent anywhere.
"""

import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCANNER = ROOT / "plugins/skill-anonymizer/scripts/leak_scan.sh"
FIGURE = "482913"
TERMS = "quillfeather books\n\\bquillfeather\\b\n"


# A git hook sets GIT_DIR. With it, the commits below would go into the caller's repo.
for name in [n for n in os.environ if n.startswith("GIT_")]:
    del os.environ[name]


def git(repo, *args):
    subprocess.run(["git", "-c", "user.name=demo", "-c", "user.email=demo@example.com", "-c", "commit.gpgsign=false",
                    "-c", "core.hooksPath=/dev/null", "-c", "init.templateDir=", *args],
                   cwd=repo, check=True, capture_output=True)


def write(repo, name, text):
    path = repo / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def build_repo(repo):
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    write(repo, "README.md", "Built for Quillfeather Books.\n")
    write(repo, "report/chart.py", 'label = f"Spend £{spend:,}"\n')
    write(repo, "web/mock.js", f"const uplift = {FIGURE};\n")
    write(repo, "sql/orders.sql", "SELECT * FROM quillfeather_books.orders;\n")
    write(repo, "docs/roadmap.md", "Next: Project Marmalade, phase two.\n")  # a name nobody listed
    letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
    key = "AK" + "IA" + "".join(random.SystemRandom().choice(letters) for _ in range(16))
    write(repo, "deploy/settings.py", f'aws_access_key_id = "{key}"\n')
    git(repo, "add", ".")
    git(repo, "commit", "-q", "-m", "tool")
    git(repo, "checkout", "-q", "-b", "old")
    write(repo, "docs/old-brief.md", "Brief from Quillfeather Books.\n")
    git(repo, "add", "docs/old-brief.md")
    git(repo, "commit", "-q", "-m", "brief")
    git(repo, "tag", "v0.1")
    git(repo, "checkout", "-q", "main")
    git(repo, "branch", "-q", "-D", "old")  # the file is now reachable from the tag only


# (what was planted, how a hit shows in leak_scan output, the file gitleaks would name)
PLANTS = [
    ("client name in README", "./README.md:", "README.md"),
    ("currency in a format string", "./report/chart.py:", "report/chart.py"),
    ("listed figure as a bare number", "./web/mock.js:", "web/mock.js"),
    ("client name joined by underscores", "./sql/orders.sql:", "sql/orders.sql"),
    ("client name only in a tagged old commit", ":docs/old-brief.md:", "docs/old-brief.md"),
    ("client name in an old revision of an issue", "remote:issue-1.revision-history", None),
    ("client name in release notes", "remote:release-31", None),
    ("a project name nobody listed", "Marmalade", "docs/roadmap.md"),
    ("an access key", "./deploy/settings.py:", "deploy/settings.py"),
]


def main():
    with tempfile.TemporaryDirectory(prefix="planted-") as temp:
        temp = Path(temp)
        repo = temp / "repo"
        build_repo(repo)
        (temp / "terms.txt").write_text(TERMS)
        env = dict(os.environ, FAKE_GH_RESPONSES=str(ROOT / "tests/fixtures/remote.json"),
                   PATH=str(ROOT / "tests/fake-gh") + os.pathsep + os.environ["PATH"])
        scan = subprocess.run(["bash", str(SCANNER), str(repo), "-t", str(temp / "terms.txt"), "-n", FIGURE,
                               "--remote", "example-owner/demo"], capture_output=True, text=True, env=env)
        if scan.returncode != 1:
            sys.exit(f"expected the scan to report leaks (exit 1), got {scan.returncode}\n{scan.stdout}{scan.stderr}")

        gitleaks, found, version = shutil.which("gitleaks"), None, "not installed"
        if gitleaks:
            version = subprocess.run([gitleaks, "version"], capture_output=True, text=True).stdout.strip()
            report = temp / "gitleaks.json"
            done = subprocess.run([gitleaks, "git", str(repo), "--log-opts=--all", "--report-format", "json",
                                   "--report-path", str(report), "--no-banner"], capture_output=True, text=True)
            if done.returncode not in (0, 1) or not report.is_file():
                sys.exit(f"gitleaks did not run: {done.stderr}")
            found = {item["File"] for item in json.loads(report.read_text() or "[]")}

        print(f"gitleaks {version}, default rules. All data is invented; GitHub is played by saved responses.\n")
        print(f"{'planted':44}{'leak_scan.sh':14}gitleaks")
        for what, needle, path in PLANTS:
            ours = "found" if needle in scan.stdout else "missed"
            theirs = "not run" if found is None else "not read" if path is None else "found" if path in found else "missed"
            print(f"{what:44}{ours:14}{theirs}")
        if "--verbose" in sys.argv:
            print("\n" + scan.stdout)


if __name__ == "__main__":
    main()
