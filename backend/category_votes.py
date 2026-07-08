"""
category_votes.py — Democratic voting for upcoming categories.

Users with a verified email can cast ONE vote per proposed category (toggle:
click again to remove). Aggregated counts are publicly visible so the
community can see which categories the platform should ship next.

Endpoints (under /api):
  GET  /categories/proposals            — public list with totals + my_voted
  POST /categories/proposals/{id}/vote  — auth + email_verified toggle
"""
from __future__ import annotations
import logging
from typing import Optional
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from firebase_admin import firestore, auth as fb_auth

from auth_firebase import fs, USERS_COL

logger = logging.getLogger(__name__)
category_votes_router = APIRouter()

VOTES_COL = "category_votes"

# Static catalog of upcoming categories (source of truth — the frontend also
# maps these ids to icons). Keep in sync with pages/categories.html.
PROPOSALS = [
    {"id": "podcasts",  "name": "Podcasts",   "icon": "podcast",  "blurb": "Recomendações e resenhas de programas em áudio — jornalismo, ensaio, ficção sonora."},
    {"id": "music",     "name": "Música",     "icon": "music",    "blurb": "Álbuns, discografias, contexto histórico e cruzamentos entre gêneros."},
    {"id": "games",     "name": "Jogos",      "icon": "gamepad",  "blurb": "Narrativas interativas, design de jogos e comentários sobre indie/AAA."},
    {"id": "comics",    "name": "Quadrinhos", "icon": "comics",   "blurb": "HQs, mangás, graphic novels e o cânone do desenho sequencial."},
    {"id": "poetry",    "name": "Poesia",     "icon": "poem",     "blurb": "Uma seção só pra versos — antologias, lançamentos e traduções."},
    {"id": "essays",    "name": "Ensaios",    "icon": "essay",    "blurb": "Textos de fôlego, crítica cultural e escritos originais da comunidade."},
    {"id": "paintings", "name": "Pinturas",   "icon": "brush",    "blurb": "Pintura clássica, moderna e contemporânea — do museu ao ateliê independente."},
    {"id": "graffiti",  "name": "Grafite",    "icon": "spray",    "blurb": "Arte urbana, muralismo, street art e a cultura do spray."},
    {"id": "theater",   "name": "Teatro",     "icon": "mask",     "blurb": "Dramaturgia, espetáculos, encenação e a vida das companhias."},
    {"id": "sculpture", "name": "Esculturas e Antiguidades", "icon": "statue", "blurb": "Escultura, arte tridimensional, arqueologia e objetos históricos."},
]
PROPOSAL_IDS = {p["id"] for p in PROPOSALS}


def _vote_id(uid: str, proposal_id: str) -> str:
    return f"{uid}__{proposal_id}"


def _current_user_from_request(request: Request) -> Optional[dict]:
    """Optional auth — used by GET to return `my_voted` when signed-in."""
    auth_hdr = request.headers.get("authorization") or request.headers.get("Authorization") or ""
    if not auth_hdr.lower().startswith("bearer "):
        return None
    try:
        decoded = fb_auth.verify_id_token(auth_hdr.split(" ", 1)[1])
        return {"uid": decoded["uid"], "email_verified": bool(decoded.get("email_verified"))}
    except Exception:
        return None


@category_votes_router.get("/categories/proposals")
async def list_proposals(request: Request):
    """Public — returns the proposal catalog with counts and (if signed-in)
    the caller's `my_voted` array so the UI can toggle-highlight."""
    # Aggregate counts. Firestore aggregation queries are cheap for <5k docs.
    counts: dict[str, int] = {p["id"]: 0 for p in PROPOSALS}
    try:
        for snap in fs.collection(VOTES_COL).stream():
            d = snap.to_dict() or {}
            pid = d.get("proposal_id")
            if pid in counts:
                counts[pid] += 1
    except Exception as e:
        logger.warning("category proposals count failed: %s", e)

    me = _current_user_from_request(request)
    my_voted: list[str] = []
    if me:
        for pid in PROPOSAL_IDS:
            snap = fs.collection(VOTES_COL).document(_vote_id(me["uid"], pid)).get()
            if snap.exists:
                my_voted.append(pid)

    return {
        "results": [
            {**p, "votes": counts.get(p["id"], 0)}
            for p in PROPOSALS
        ],
        "my_voted": my_voted,
    }


@category_votes_router.post("/categories/proposals/{proposal_id}/vote")
async def toggle_vote(proposal_id: str, request: Request):
    """Auth + email_verified — toggle the caller's vote on `proposal_id`."""
    me = _current_user_from_request(request)
    if not me:
        raise HTTPException(status_code=401, detail="auth_required")
    if not me["email_verified"]:
        raise HTTPException(status_code=403, detail="email_not_verified")
    if proposal_id not in PROPOSAL_IDS:
        raise HTTPException(status_code=404, detail="proposal_not_found")

    ref = fs.collection(VOTES_COL).document(_vote_id(me["uid"], proposal_id))
    if ref.get().exists:
        ref.delete()
        voted = False
    else:
        ref.set({
            "uid": me["uid"],
            "proposal_id": proposal_id,
            "created_at": datetime.now(timezone.utc).isoformat(),
        })
        voted = True

    # Return the new count for this proposal so the UI can update in place.
    q = fs.collection(VOTES_COL).where(
        filter=firestore.FieldFilter("proposal_id", "==", proposal_id)
    ).limit(5000)
    total = sum(1 for _ in q.stream())
    return {"proposal_id": proposal_id, "voted": voted, "votes": total}


__all__ = ["category_votes_router", "PROPOSALS"]
