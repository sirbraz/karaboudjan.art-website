"""
search_index.py — helpers for case-insensitive + multi-token search across
the item collections (books, films, series, people).

Two fields are maintained for every searchable document:

  * `name_lower`  — full name lowercased, used for anchored prefix queries.
  * `name_tokens` — an array of individual lowercased tokens (words) drawn
                    from `name` after diacritics have been stripped. Allows
                    Firestore `array-contains-any` / `array-contains` queries
                    for multi-token searches like "tolkien silmar" matching
                    "O Silmarillion, J.R.R. Tolkien".

The `strip_diacritics` step means "cão", "cao" and "CÃO" all normalise to
the same token — critical for a Portuguese-first UI.

Public API:
  * `normalize_search_fields(name)` → dict with `name_lower` and
    `name_tokens` ready to be merged into a Firestore document.
  * `apply_name_search_fields(doc)` → mutates the dict in place, adding the
    two fields (used by seed scripts and any endpoint that writes items).
"""
import re
import unicodedata
from typing import Dict, List, Iterable, Set


_TOKEN_RE = re.compile(r"[A-Za-z0-9]+", re.UNICODE)


def strip_diacritics(text: str) -> str:
    """Return `text` with accents removed. Preserves case."""
    if not text:
        return ""
    # NFD decomposes é → e + ́ ; we then drop the combining marks.
    return "".join(
        ch for ch in unicodedata.normalize("NFD", text)
        if unicodedata.category(ch) != "Mn"
    )


def tokenize(name: str) -> List[str]:
    """Split `name` into lowercase, diacritic-free word tokens (min 2 chars).

    Words shorter than 2 characters are dropped — they're too short to
    provide useful search signal and would clutter `array-contains-any`
    queries. Duplicates are removed but order is preserved.
    """
    if not name:
        return []
    ascii_name = strip_diacritics(name).lower()
    seen: Set[str] = set()
    ordered: List[str] = []
    for match in _TOKEN_RE.findall(ascii_name):
        if len(match) < 2:
            continue
        if match in seen:
            continue
        seen.add(match)
        ordered.append(match)
    return ordered


def normalize_search_fields(name: str) -> Dict[str, object]:
    """Compute the two search fields for a display name.

    Returns a dict:
        {"name_lower": str, "name_tokens": List[str]}
    Empty inputs yield empty values (never None) so downstream Firestore
    writes stay predictable.
    """
    lower = (name or "").strip().lower()
    return {
        "name_lower":  lower,
        "name_tokens": tokenize(name or ""),
    }


def apply_name_search_fields(doc: Dict[str, object]) -> Dict[str, object]:
    """Mutate `doc` in place, adding the search fields based on `doc['name']`.

    Returns the same dict for chaining. Doc must already carry a `name`
    field; if it's missing or falsy, both search fields become empty.
    """
    doc.update(normalize_search_fields(doc.get("name", "")))
    return doc


def query_matches(name_tokens: Iterable[str], query: str) -> bool:
    """Client-side helper — returns True when every diacritic-free lowercase
    token in `query` is a prefix of at least one token in `name_tokens`.

    Used to enforce AND semantics on Firestore results retrieved via a
    single `array-contains-any` query (which only offers OR semantics).
    """
    qtokens = tokenize(query)
    if not qtokens:
        return True
    ntokens = list(name_tokens or [])
    for qt in qtokens:
        if not any(nt.startswith(qt) for nt in ntokens):
            return False
    return True
