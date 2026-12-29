"""Offline regression tests for the 2026-12 dependency security hardening.

These tests are self-contained: they do not contact Firestore, MongoDB, Google
or any other external service and do not need production credentials. They are
safe to run alongside the existing integration suite.

Covered areas:
  * requirements.txt remediation invariants (patched pins, removed packages,
    no URL/external dependencies);
  * JWT / cryptography stack used by Firebase auth (PyJWT + cryptography);
  * real image-upload/cover/OG processing code under Pillow 13;
  * real FastAPI/Starlette application boot (uploads + main server app);
  * Motor/PyMongo client construction and BSON round-trip.
"""

from __future__ import annotations

import importlib.metadata
import importlib.util
import re
import subprocess
import sys
from pathlib import Path

import pytest
from packaging.version import Version

BACKEND_DIR = Path(__file__).resolve().parents[1]
REQUIREMENTS = BACKEND_DIR / "requirements.txt"


def _normalize(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _manifest() -> dict[str, str]:
    pins: dict[str, str] = {}
    for raw in REQUIREMENTS.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        assert "@" not in line, f"URL/external dependency not allowed: {line}"
        assert line.count("==") == 1, f"dependency must be pinned with ==: {line}"
        name, version = line.split("==", 1)
        pins[_normalize(name)] = version.split(";", 1)[0].strip()
    return pins


# Minimum patched versions required by the Dependabot alerts present on
# 2026-12-29 (the exact values are verified against the advisory ranges).
MINIMUM_FIXED = {
    "pillow": "13.0.0",
    "anyio": "4.14.2",
    "pyjwt": "2.14.0",
    "certifi": "2026.10.18",
    "starlette": "1.3.1",
    "pyasn1": "0.6.4",
    "aiohttp": "3.14.2",
    "cryptography": "50.0.0",
    "h2": "4.4.1",
    "oauthlib": "4.0.0",
    "urllib3": "2.8.0",
    "pymongo": "4.18.1",
    "multidict": "6.9.1",
    "black": "26.10.1",
    "filelock": "4.2.1",
    "msgpack": "1.2.3",
    "dnspython": "2.9.0",
    "fastapi": "0.110.1",
    "motor": "3.3.1",
}

REMOVED = ["python-jose", "ecdsa", "emergentintegrations", "litellm"]


def test_manifest_is_fully_pinned_and_has_no_url_dependencies():
    pins = _manifest()
    assert pins, "requirements.txt is empty"
    assert "emergentintegrations" not in pins
    assert "litellm" not in pins
    # Every entry is name==version (checked in _manifest) and names are unique.
    lines = [
        l.strip()
        for l in REQUIREMENTS.read_text(encoding="utf-8").splitlines()
        if l.strip() and not l.strip().startswith("#")
    ]
    names = [_normalize(l.split("==", 1)[0]) for l in lines]
    assert len(names) == len(
        set(names)
    ), "duplicate package entries in requirements.txt"


def test_manifest_has_all_minimum_fixed_versions():
    pins = _manifest()
    for pkg, minimum in MINIMUM_FIXED.items():
        assert pkg in pins, f"{pkg} missing from requirements.txt"
        assert Version(pins[pkg]) >= Version(
            minimum
        ), f"{pkg}=={pins[pkg]} is below patched minimum {minimum}"
    # Group D: coordinated FastAPI/Starlette pair must resolve together.
    assert Version(pins["starlette"]) >= Version("1.3.1")
    # httpx stays at the exact version required by firebase-admin 7.5.0.
    assert pins["httpx"] == "0.28.1"


def test_removed_packages_are_not_declared_or_installed():
    pins = _manifest()
    for name in REMOVED:
        assert name not in pins, f"{name} must not be in requirements.txt"
    for module in ("jose", "ecdsa", "litellm", "emergentintegrations"):
        assert (
            importlib.util.find_spec(module) is None
        ), f"{module} should not be installed in the hardened environment"


def test_key_installed_versions_match_manifest():
    pins = _manifest()
    for pkg in (
        "pillow",
        "fastapi",
        "starlette",
        "anyio",
        "pydantic",
        "pyjwt",
        "cryptography",
        "aiohttp",
        "httpx",
        "pymongo",
        "motor",
        "python-multipart",
        "firebase-admin",
        "h2",
        "oauthlib",
        "certifi",
    ):
        installed = importlib.metadata.version(pkg)
        assert (
            installed == pins[pkg]
        ), f"{pkg}: installed {installed} != manifest {pins[pkg]}"


def test_crypto_stack_jwt_roundtrip_and_algorithm_enforcement():
    import time

    import jwt
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    secret = "unit-test-secret-with-sufficient-length-0123456789"
    claims = {"sub": "user-1", "aud": "karaboudjan", "exp": int(time.time()) + 300}
    token = jwt.encode(claims, secret, algorithm="HS256")
    assert (
        jwt.decode(token, secret, algorithms=["HS256"], audience="karaboudjan")["sub"]
        == "user-1"
    )
    with pytest.raises(jwt.InvalidSignatureError):
        jwt.decode(token, secret + "x", algorithms=["HS256"], audience="karaboudjan")

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    public_pem = key.public_key().public_bytes(
        serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    firebase_claims = {
        "sub": "firebase-uid",
        "iss": "https://securetoken.google.com/demo",
        "aud": "demo",
        "exp": int(time.time()) + 300,
    }
    rsa_token = jwt.encode(
        firebase_claims, private_pem, algorithm="RS256", headers={"kid": "k1"}
    )
    decoded = jwt.decode(
        rsa_token,
        public_pem,
        algorithms=["RS256"],
        audience="demo",
        issuer="https://securetoken.google.com/demo",
    )
    assert decoded["sub"] == "firebase-uid"
    # RS256 tokens must never be accepted through HMAC algorithms.
    with pytest.raises(jwt.InvalidAlgorithmError):
        jwt.decode(rsa_token, public_pem, algorithms=["HS256"], audience="demo")


def test_firebase_admin_and_webpush_import_on_upgraded_crypto():
    import firebase_admin
    from firebase_admin import auth as fb_auth, firestore  # noqa: F401

    assert callable(fb_auth.verify_id_token)
    assert hasattr(firebase_admin, "_apps")
    from pywebpush import WebPushException, webpush  # noqa: F401

    assert callable(webpush)


def test_motor_pymongo_client_construction_and_bson_roundtrip():
    import asyncio

    import bson
    from bson import ObjectId
    from motor.motor_asyncio import AsyncIOMotorClient
    from pymongo.errors import ServerSelectionTimeoutError

    oid = ObjectId()
    decoded = bson.decode(bson.encode({"_id": oid, "name": "Karaboudjan", "n": 42}))
    assert decoded["_id"] == oid and decoded["name"] == "Karaboudjan"

    client = AsyncIOMotorClient(
        "mongodb://127.0.0.1:27017",
        serverSelectionTimeoutMS=120,
        connectTimeoutMS=120,
        uuidRepresentation="standard",
    )
    try:
        assert client["karaboudjan_test"]["items"].name == "items"

        async def _ping():
            try:
                await client.admin.command("ping")
            except ServerSelectionTimeoutError:
                return "unreachable"
            return "connected"

        # No MongoDB server is required: either outcome proves the driver works.
        assert asyncio.run(_ping()) in ("unreachable", "connected")
    finally:
        client.close()


# Isolated subprocess: imports the real backend modules with a stubbed
# auth_firebase and temporary media directories, so no credentials are needed
# and the parent pytest process keeps its real modules untouched.
_APP_SMOKE = r"""
import io, os, sys, types
from pathlib import Path
from PIL import Image

backend = Path(sys.argv[1])
work = Path(sys.argv[2])
sys.path.insert(0, str(backend))
os.environ.update({
    "MONGO_URL": "mongodb://127.0.0.1:27017",
    "DB_NAME": "karaboudjan_test",
    "IMG_CACHE_DIR": str(work / "img_cache"),
    "USER_UPLOADS_DIR": str(work / "user_uploads"),
    "POST_COVERS_DIR": str(work / "post_covers"),
    "COLLECTION_COVERS_DIR": str(work / "collection_covers"),
    "RATE_LIMIT_BACKEND": "memory",
})

class _Doc:
    def __init__(self, store, key):
        self.store, self.key = store, key
    def set(self, data, merge=False):
        cur = dict(self.store.get(self.key, {}))
        if merge:
            cur.update(data)
        else:
            cur = dict(data)
        self.store[self.key] = cur

class _Collection:
    def __init__(self, store):
        self.store = store
    def document(self, doc_id=None):
        return _Doc(self.store, doc_id or "auto")

class _FS:
    def __init__(self):
        self.store = {}
    def collection(self, name):
        return _Collection(self.store)

fs = _FS()
stub = types.ModuleType("auth_firebase")
async def require_firebase_user():
    return {"uid": "test_uid", "email_verified": True}
async def require_active_user(user=None):
    return {"uid": "test_uid", "email_verified": True}
async def require_admin(user=None):
    return {"uid": "admin_uid", "is_admin": True}
from fastapi import APIRouter
stub.fs = fs
stub.USERS_COL = "Users"
stub.USERNAMES_COL = "usernames"
stub.require_firebase_user = require_firebase_user
stub.require_active_user = require_active_user
stub.require_admin = require_admin
stub.auth_router = APIRouter()
stub.is_valid_username = lambda u: (True, "ok")
stub.normalize_username = lambda u: (u or "").strip().lower()
stub._is_verified = lambda raw: bool(raw)
stub._serialize_user = lambda uid, doc, include_email=False: {"uid": uid}
stub.USERNAME_RE = None
sys.modules["auth_firebase"] = stub

import anyio, httpx
from fastapi import FastAPI
import user_uploads, server, collection_og

def png(w, h, mode="RGB", color=(120, 60, 30)):
    b = io.BytesIO()
    Image.new(mode, (w, h), color).save(b, format="PNG")
    return b.getvalue()

def jpeg(img, **kw):
    b = io.BytesIO()
    img.save(b, format="JPEG", **kw)
    return b.getvalue()

# --- Pillow 13: avatar with EXIF orientation -> 256x512 JPEG ----------------
src = Image.new("RGB", (600, 300), (200, 30, 30))
exif = Image.Exif()
exif[0x0112] = 6
out = user_uploads._process_image(jpeg(src, exif=exif))
im = Image.open(io.BytesIO(out)); im.load()
assert im.size == (256, 512) and im.mode == "RGB" and im.format == "JPEG", (im.size, im.mode, im.format)

# RGBA transparency converted safely to RGB JPEG
out = user_uploads._process_image(png(300, 200, "RGBA", (0, 0, 0, 0)))
im = Image.open(io.BytesIO(out)); im.load()
assert im.size == (300, 200) and im.mode == "RGB"

# Post cover: 2000x1000 -> 1600x800
out = user_uploads._process_cover(png(2000, 1000))
im = Image.open(io.BytesIO(out)); im.load()
assert im.size == (1600, 800) and im.format == "JPEG"

# Collection cover: 1000x600 -> centered 600x600
out = user_uploads._process_collection_cover(png(1000, 600))
im = Image.open(io.BytesIO(out)); im.load()
assert im.size == (600, 600) and im.format == "JPEG"

# Server image resizing preserves PNG alpha, passes through GIF / invalid data
data, ct = server._resize_bytes(png(300, 150, "RGBA", (1, 2, 3, 0)), 100, 80, "image/png")
assert ct == "image/png"
im = Image.open(io.BytesIO(data)); im.load()
assert im.size == (100, 50) and im.mode == "RGBA"
assert server._resize_bytes(b"gifdata", 100, 80, "image/gif") == (b"gifdata", "image/gif")
assert server._resize_bytes(b"not-an-image", 100, 80, "image/png") == (b"not-an-image", "image/png")

# OG renderer (Pillow drawing/crop/text, default font fallback)
og = collection_og._render_png(
    {"name": "Colecao Teste", "description": "Descricao", "cover_image": "", "item_count": 0},
    {"username": "alice", "name": "Alice"},
    [],
)
im = Image.open(io.BytesIO(og)); im.load()
assert im.size == (1200, 630) and im.format == "PNG"

async def run():
    # --- FastAPI upload endpoints (multipart + dependency overrides) --------
    app = FastAPI()
    app.include_router(user_uploads.uploads_router, prefix="/api")
    app.dependency_overrides[stub.require_firebase_user] = lambda: {"uid": "test_uid"}
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/users/me/photo", files={"file": ("a.png", png(300, 200, "RGBA", (0, 0, 0, 0)), "image/png")})
        assert r.status_code == 200 and r.json()["image"].startswith("/api/users/photo/test_uid.jpg"), r.text
        assert fs.store["test_uid"]["image"] == r.json()["image"]
        r = await c.get(r.json()["image"].split("?")[0])
        assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
        r = await c.post("/api/users/me/photo", files={"file": ("a.txt", b"hello", "text/plain")})
        assert r.status_code == 415, r.status_code
        r = await c.post("/api/posts/covers/upload", files={"file": ("c.png", png(2000, 1000), "image/png")})
        assert r.status_code == 200 and r.json()["cover_image"].startswith("/api/posts/covers/"), r.text
        r = await c.post("/api/collections/covers/upload", files={"file": ("s.png", png(1000, 600), "image/png")})
        assert r.status_code == 200 and r.json()["cover_image"].startswith("/api/collections/covers/"), r.text

    # --- Main server application (no lifespan started; no DB/Firebase calls) -
    srv = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=srv, base_url="http://test") as c:
        r = await c.get("/api/")
        assert r.status_code == 200 and r.json() == {"message": "Hello World"}, r.text
        r = await c.get("/api/img/stats")
        assert r.status_code == 200 and "hits" in r.json() and "cache_dir" in r.json(), r.text
        r = await c.get("/api/img", params={"url": "ftp://example.com/x.png"})
        assert r.status_code == 400 and r.json()["detail"] == "Invalid url", r.text
        r = await c.get("/api/img", params={"url": "https://example.com/x.png", "w": 8})
        assert r.status_code == 422, r.status_code
    schema = server.app.openapi()
    assert len(schema["paths"]) > 50, len(schema["paths"])

anyio.run(run)
print("APP SMOKE OK")
"""


def test_real_backend_image_upload_and_app_boot(tmp_path):
    script = tmp_path / "app_smoke.py"
    script.write_text(_APP_SMOKE, encoding="utf-8")
    env = {
        **{
            k: v
            for k, v in __import__("os").environ.items()
            if k not in ("MONGO_URL", "DB_NAME", "CORS_ORIGINS")
        },
        "PYTHONIOENCODING": "utf-8",
    }
    proc = subprocess.run(
        [sys.executable, str(script), str(BACKEND_DIR), str(tmp_path / "work")],
        capture_output=True,
        text=True,
        timeout=180,
        env=env,
        cwd=str(BACKEND_DIR),
    )
    assert (
        proc.returncode == 0
    ), f"smoke subprocess failed (rc={proc.returncode})\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    assert "APP SMOKE OK" in proc.stdout, proc.stdout
