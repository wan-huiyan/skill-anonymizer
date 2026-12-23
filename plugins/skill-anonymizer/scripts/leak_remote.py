#!/usr/bin/env python3
"""leak_remote.py <owner/repo> <out folder> - save a repo's GitHub text as files to be searched.

Used by leak_scan.sh --remote. It reads, through `gh api`:
  repo description, homepage and topics; branch and tag names;
  issues and pull requests (title, body, labels, branch name); old titles from rename events;
  issue comments, review comments, review bodies, commit comments; releases;
  and old revisions of edited items (GraphQL userContentEdits).

REST gives the current text. GraphQL is asked for revisions only where REST shows the item
was edited (updated_at differs from created_at). Review bodies carry no such dates, so every
review with a body is asked. An issue's updated_at also moves on comments and labels, so some
of these calls find nothing.

Every read must succeed. Any failure exits 2 with the reason, because a scan of half the
text must not read as clean.

Writes <out>/text/<item>.txt, <out>/links.tsv (item, URL), <out>/refs.txt and <out>/releases.txt.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

EDIT_TYPES = ("Issue", "PullRequest", "IssueComment", "PullRequestReview",
              "PullRequestReviewComment", "CommitComment")
QUERY = ("query($id: ID!, $after: String) { node(id: $id) { "
         + " ".join(f"... on {t} {{ userContentEdits(first: 100, after: $after) {{ ...E }} }}" for t in EDIT_TYPES)
         + " } } fragment E on UserContentEditConnection "
           "{ pageInfo { hasNextPage endCursor } nodes { editedAt deletedAt diff } }")


class ReadFailed(Exception):
    pass


def gh(*args):
    try:
        done = subprocess.run(["gh", "api", *args], capture_output=True, text=True,
                              errors="replace", timeout=120)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ReadFailed(f"could not run gh: {error}")
    what = args[-1] if args[0] != "graphql" else "graphql " + " ".join(a for a in args if a.startswith("id="))
    if done.returncode != 0:
        lines = (done.stderr or done.stdout).strip().splitlines() or ["no output"]
        raise ReadFailed(f"{what}: {lines[-1][:200]}")
    try:
        return json.loads(done.stdout)
    except ValueError:
        raise ReadFailed(f"{what}: reply is not JSON")


def listing(path):
    """Every page of a REST list."""
    items, page = [], 1
    while True:
        joiner = "&" if "?" in path else "?"
        batch = gh(f"{path}{joiner}per_page=100&page={page}")
        if not isinstance(batch, list):
            raise ReadFailed(f"{path}: expected a list")
        items += batch
        if len(batch) < 100:
            return items
        page += 1


def revisions(node_id):
    """Text of every stored revision of one item, newest first."""
    texts, after = [], None
    while True:
        args = ["graphql", "-f", f"query={QUERY}", "-f", f"id={node_id}"]
        reply = gh(*args, *(["-f", f"after={after}"] if after else []))
        if reply.get("errors"):
            raise ReadFailed(f"revisions of {node_id}: {reply['errors'][0].get('message', 'error')}")
        node = (reply.get("data") or {}).get("node")
        if node is None:
            raise ReadFailed(f"revisions of {node_id}: the item was not returned")
        edits = node.get("userContentEdits")
        if edits is None:  # no edit history recorded
            return texts
        for edit in edits["nodes"]:
            if edit.get("diff") is not None:
                texts.append(edit["diff"])
            elif not edit.get("deletedAt"):
                raise ReadFailed(f"revisions of {node_id}: a revision came back without its text")
        if not edits["pageInfo"]["hasNextPage"]:
            return texts
        after = edits["pageInfo"]["endCursor"]


class Store:
    def __init__(self, out):
        self.text = out / "text"
        self.text.mkdir(parents=True)
        self.links = (out / "links.tsv").open("w", encoding="utf-8")
        self.count = self.revision_reads = 0

    def add(self, name, url, *parts):
        body = "\n".join(str(p) for p in parts if p)
        if body:
            name = re.sub(r"[^\w.-]", "_", name)
            (self.text / f"{name}.txt").write_text(body + "\n", encoding="utf-8")
            self.links.write(f"{name}\t{url}\n")
            self.count += 1

    def add_revisions(self, name, url, item):
        self.revision_reads += 1
        texts = revisions(item["node_id"])
        if texts:
            self.add(f"{name}.revision-history", url, *texts)


def edited(item):
    return item.get("updated_at") != item.get("created_at")


def fetch(repo, out):
    out.mkdir(parents=True, exist_ok=True)
    store, root = Store(out), f"repos/{repo}"
    page = f"https://github.com/{repo}"

    about = gh(root)
    store.add("repo", page, about.get("description"), about.get("homepage"), " ".join(about.get("topics") or []))

    pull_numbers = []
    for issue in listing(f"{root}/issues?state=all"):
        kind = "pull" if "pull_request" in issue else "issue"
        name = f"{kind}-{issue['number']}"
        store.add(name, issue["html_url"], issue.get("title"), issue.get("body"),
                  " ".join(label.get("name", "") for label in issue.get("labels") or []))
        if edited(issue):
            store.add_revisions(name, issue["html_url"], issue)

    for pull in listing(f"{root}/pulls?state=all"):
        pull_numbers.append(pull["number"])
        store.add(f"pull-{pull['number']}.branch", pull["html_url"], (pull.get("head") or {}).get("ref"))

    for path, label in (("issues/comments", "issue-comment"), ("pulls/comments", "review-comment"),
                        ("comments", "commit-comment")):
        for comment in listing(f"{root}/{path}"):
            name = f"{label}-{comment['id']}"
            store.add(name, comment["html_url"], comment.get("body"))
            if edited(comment):
                store.add_revisions(name, comment["html_url"], comment)

    for number in pull_numbers:
        for review in listing(f"{root}/pulls/{number}/reviews"):
            if review.get("body"):
                name = f"review-{review['id']}"
                store.add(name, review["html_url"], review["body"])
                store.add_revisions(name, review["html_url"], review)

    for event in listing(f"{root}/issues/events"):
        if event.get("event") == "renamed":
            issue = event.get("issue") or {}
            store.add(f"issue-{issue.get('number')}.renamed-{event.get('id', len(event))}",
                      issue.get("html_url", page), "renamed from: " + event["rename"]["from"],
                      "renamed to: " + event["rename"]["to"])

    releases = listing(f"{root}/releases")
    for release in releases:
        store.add(f"release-{release['id']}", release["html_url"], release.get("tag_name"), release.get("name"),
                  release.get("body"),
                  *[f"{a.get('name', '')} {a.get('label') or ''}" for a in release.get("assets") or []])
    (out / "releases.txt").write_text("".join(f"{r.get('tag_name')}\t{r.get('name') or ''}\n" for r in releases))

    refs = [f"refs/heads/{b['name']}" for b in listing(f"{root}/branches")]
    refs += [f"refs/tags/{t['name']}" for t in listing(f"{root}/tags")]
    (out / "refs.txt").write_text("".join(ref + "\n" for ref in refs))
    for index, ref in enumerate(refs):
        store.add(f"ref-{index}", page, ref)

    store.links.close()
    print(f"  read {store.count} pieces of text from {repo}; asked for old revisions of "
          f"{store.revision_reads} item(s)")


def main():
    if len(sys.argv) != 3 or not re.fullmatch(r"[\w.-]+/[\w.-]+", sys.argv[1]):
        print("usage: leak_remote.py owner/repo out-folder", file=sys.stderr)
        return 2
    try:
        fetch(sys.argv[1], Path(sys.argv[2]))
    except ReadFailed as error:
        print(f"leak_remote: {error}", file=sys.stderr)
        return 2
    except (KeyError, TypeError, AttributeError) as error:
        print(f"leak_remote: a reply did not have the expected shape ({error!r})", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
