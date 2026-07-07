"""Iteration 28 review — /api/curators/featured must include `top_voted_post`.

- Field must exist on every entry
- Must be null OR a dict with expected keys (id, title, vote_score, favorite_count, comment_count)
- For curator 'bubbles' expect Lilly Bell post with vote_score 3
"""
import os
import pytest
import requests

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")

REQUIRED_TVP_KEYS = {"id", "title", "vote_score", "favorite_count", "comment_count"}


@pytest.fixture(scope="module")
def featured():
    r = requests.get(f"{BASE_URL}/api/curators/featured", timeout=30)
    assert r.status_code == 200, r.text
    body = r.json()
    assert "results" in body and isinstance(body["results"], list)
    return body["results"]


def test_field_present_on_every_entry(featured):
    assert featured, "expected at least 1 featured curator"
    for entry in featured:
        assert "top_voted_post" in entry, f"missing top_voted_post on {entry.get('curator', {}).get('username')}"


def test_field_shape_valid(featured):
    for entry in featured:
        tvp = entry["top_voted_post"]
        if tvp is None:
            continue
        assert isinstance(tvp, dict)
        missing = REQUIRED_TVP_KEYS - set(tvp.keys())
        assert not missing, f"top_voted_post missing keys: {missing}"
        assert isinstance(tvp["vote_score"], int)
        assert tvp["vote_score"] >= 1, "top voted post must have >=1 upvote"
        assert isinstance(tvp["title"], str) and tvp["title"]
        # not archived
        if "archived" in tvp:
            assert tvp["archived"] is False


def test_bubbles_has_lilly_bell(featured):
    bubbles = next(
        (e for e in featured if (e.get("curator") or {}).get("username", "").lower() == "bubbles"),
        None,
    )
    assert bubbles is not None, "expected 'bubbles' in featured curators"
    tvp = bubbles["top_voted_post"]
    assert tvp is not None, "bubbles should have a top_voted_post"
    assert tvp["title"] == "Lilly Bell"
    assert tvp["vote_score"] == 3
