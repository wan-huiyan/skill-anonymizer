#!/usr/bin/env python3
"""Writes tests/fixtures/remote.json: saved GitHub responses for an invented repo.

Everything here is made up. "Quillfeather" is the invented client. The shapes follow the
REST API and the GraphQL `userContentEdits` schema; they were not recorded from a live repo.
"""
import json
from pathlib import Path

R = "repos/example-owner/demo"
SAME, LATER = "2026-01-01T00:00:00Z", "2026-02-02T00:00:00Z"


def page(name, extra=""):
    return f"{R}/{name}?{extra}per_page=100&page=1"


def item(ident, node, body, edited=False, **more):
    return {"id": ident, "node_id": node, "body": body, "created_at": SAME,
            "updated_at": LATER if edited else SAME,
            "html_url": f"https://github.com/example-owner/demo/issues/{ident}", **more}


def edits(diffs, next_cursor=None):
    nodes = [{"editedAt": LATER, "deletedAt": None, "diff": d} for d in diffs]
    return {"data": {"node": {"userContentEdits": {
        "pageInfo": {"hasNextPage": bool(next_cursor), "endCursor": next_cursor}, "nodes": nodes}}}}


rest = {
    R: {"description": "A demo", "homepage": "", "topics": []},
    page("issues", "state=all&"): [
        item(1, "I_edited", "Now clean.", edited=True, number=1, title="Report"),
        item(2, "I_untouched", "Nothing here.", number=2, title="Question"),
    ],
    page("issues/comments"): [item(11, "IC_1", "A comment from the quillfeather_review.")],
    page("pulls/comments"): [item(21, "PRRC_1", "Looks fine now.", edited=True)],
    page("comments"): [],
    page("releases"): [{"id": 31, "tag_name": "v1.0.0", "name": "First", "body": "For Quillfeather Books.",
                        "assets": [], "html_url": "https://github.com/example-owner/demo/releases/tag/v1.0.0"}],
    page("issues/events"): [{"event": "renamed", "rename": {"from": "Quillfeather report", "to": "Report"},
                             "issue": {"number": 1, "html_url": "https://github.com/example-owner/demo/issues/1"}}],
    page("pulls", "state=all&"): [{"number": 3, "head": {"ref": "fix/quillfeather-banner"},
                                   "html_url": "https://github.com/example-owner/demo/pull/3"}],
    f"{R}/pulls/3/reviews?per_page=100&page=1": [
        {"id": 41, "node_id": "PRR_1", "body": "Approved.", "html_url": "https://github.com/example-owner/demo/pull/3"}],
    page("branches"): [{"name": "main"}],
    page("tags"): [{"name": "v1.0.0"}],
}
graphql = {
    "I_edited": edits(["Now clean."], next_cursor="c2"),
    "I_edited|c2": edits(["Numbers for quillfeather_causal_impact."]),
    "PRRC_1": edits(["Looks fine now.", "The old wording named Quillfeather."]),
    "PRR_1": edits([]),
}
Path(__file__).with_name("remote.json").write_text(json.dumps({"rest": rest, "graphql": graphql}, indent=1) + "\n")
