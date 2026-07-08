"""
Unit tests for search_index.py — verifies token normalisation, diacritic
stripping, multi-token AND matching. Run under pytest from /app/backend:

    cd /app/backend && python -m pytest tests/test_search_index.py -v
"""
from search_index import (
    strip_diacritics, tokenize, normalize_search_fields,
    apply_name_search_fields, query_matches,
)


def test_strip_diacritics_portuguese():
    assert strip_diacritics("O Silmarillion") == "O Silmarillion"
    assert strip_diacritics("Coração") == "Coracao"
    assert strip_diacritics("São Paulo") == "Sao Paulo"
    assert strip_diacritics("ção, é, í, ó, ú") == "cao, e, i, o, u"
    assert strip_diacritics("") == ""
    assert strip_diacritics(None) == ""


def test_tokenize_basic():
    assert tokenize("O Silmarillion, J.R.R. Tolkien") == ["silmarillion", "tolkien"]
    # "O" and "J", "R", "R" all dropped (<2 chars)
    assert tokenize("Harry Potter and the Prisoner of Azkaban") == [
        "harry", "potter", "and", "the", "prisoner", "of", "azkaban",
    ]


def test_tokenize_duplicates_dedup():
    assert tokenize("Star Wars Star") == ["star", "wars"]


def test_tokenize_diacritics_stripped():
    assert tokenize("Coração de Leão") == ["coracao", "de", "leao"]


def test_tokenize_empty():
    assert tokenize("") == []
    assert tokenize(None) == []
    assert tokenize("   ") == []
    assert tokenize("a b c") == []  # all under 2 chars


def test_normalize_search_fields():
    r = normalize_search_fields("O Silmarillion")
    assert r["name_lower"] == "o silmarillion"
    assert r["name_tokens"] == ["silmarillion"]


def test_apply_name_search_fields_mutates():
    doc = {"name": "Harry Potter", "id": "abc"}
    apply_name_search_fields(doc)
    assert doc["name_lower"] == "harry potter"
    assert doc["name_tokens"] == ["harry", "potter"]
    assert doc["id"] == "abc"  # untouched


def test_query_matches_and_semantics():
    tokens = ["silmarillion", "tolkien"]
    assert query_matches(tokens, "tolkien silmar") is True
    assert query_matches(tokens, "silmar") is True
    assert query_matches(tokens, "tolk") is True
    assert query_matches(tokens, "harry potter") is False
    # AND semantics — one match + one miss = miss
    assert query_matches(tokens, "tolkien harry") is False


def test_query_matches_empty_query_is_true():
    assert query_matches(["anything"], "") is True
    assert query_matches([], "") is True


def test_query_matches_diacritic_insensitive():
    # Tokens stored diacritic-free ("coracao"); query has diacritics.
    assert query_matches(["coracao"], "Coração") is True
    assert query_matches(["coracao"], "coração") is True
