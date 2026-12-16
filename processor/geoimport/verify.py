"""Verification of an untrusted bundle, in the order of contract section 7.

Nothing here touches published layers: it either returns a verified extraction or raises
BundleRejected with a stable code and a hint for the operator. Trust is a JSON list of raw Ed25519
public keys (no certificates).
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
import shutil
import tarfile
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from jsonschema import Draft202012Validator

from .config import CONTRACT_SCHEMA, Settings

CONTRACT_MAJOR = 1
FILE_NAME_RE = re.compile(r"^geobundle-(\d{8})-(\d{6,})-(baseline|delta)-c(\d+)\.tar$")
DATA_RE = re.compile(r"^data/[a-z0-9_]{1,32}/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$")
DIR_RE = re.compile(r"^data(/[a-z0-9_]{1,32})?$")
FIXED = {"manifest.json", "manifest.sig", "checksums.sha256", "REPORT.md"}
KNOWN_PROVIDERS = {"copdem", "worldcover", "overture"}

HINTS = {
    "BUNDLE_TOO_LARGE": "Raise geodata.max_bundle_gb if the bundle is genuine.",
    "ARCHIVE_UNREADABLE": "Not a readable .tar. Re-transfer it from the aggregator's dispatch directory.",
    "UNSAFE_ENTRY": "The archive contains a path or file type the contract forbids. Treat the file as suspicious.",
    "MANIFEST_MISSING": "manifest.json or manifest.sig is missing: this is not a geodata bundle.",
    "TRUST_STORE_MISSING": "Create config/geodata-trust-store.json with the aggregator's public key (FIRST_DEPLOYMENT.md).",
    "TRUST_STORE_INVALID": "Fix config/geodata-trust-store.json (see the message for the entry).",
    "SIGNATURE_INVALID": "The bundle was altered or signed by another key. Do not import; re-transfer.",
    "KEY_UNKNOWN": "The signing key is not in config/geodata-trust-store.json. Add the aggregator's public entry if it is legitimate.",
    "KEY_REVOKED": "The signing key is revoked. Ask for a bundle signed with a current key.",
    "KEY_NOT_VALID": "The bundle's creation time is outside the signing key's validity window.",
    "MANIFEST_INVALID": "The manifest does not match the bundle contract.",
    "CONTRACT_UNSUPPORTED": "Bundle contract version unsupported. Upgrade the workstation or ask for a supported bundle.",
    "FILENAME_MISMATCH": "The file name disagrees with the signed manifest. Re-transfer the original file.",
    "FILE_LIST_MISMATCH": "The archive's files differ from the signed manifest's file list.",
    "CHECKSUM_MISMATCH": "A file's SHA-256 differs from the signed manifest: corrupted or tampered.",
    "SIZE_MISMATCH": "A file's size differs from the signed manifest.",
    "PROVIDER_UNSUPPORTED": "The bundle requires a provider this version cannot import.",
    "SEQUENCE_CONFLICT": "Another bundle with this producer and sequence was already imported.",
    "OLDER_THAN_ACTIVE": "This bundle is older than data already imported; nothing was changed.",
    "PROCESSING_FAILED": "Verified bundle, but processing failed. Fix the cause and run the import again: it resumes.",
}


class BundleRejected(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


@dataclass(frozen=True)
class TrustedKey:
    key_id: str
    public_key: bytes
    status: str
    not_before: datetime | None
    not_after: datetime | None


def _ts(v) -> datetime | None:
    return datetime.fromisoformat(str(v).replace("Z", "+00:00")) if v else None


def load_trust_store(path: Path, production: bool) -> dict[str, TrustedKey]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise BundleRejected("TRUST_STORE_MISSING", f"trust store {path} not found") from None
    except (OSError, ValueError) as exc:
        raise BundleRejected("TRUST_STORE_INVALID", f"trust store {path} is not valid JSON: {exc}") from None
    keys: dict[str, TrustedKey] = {}
    for i, raw in enumerate(data.get("keys") or []):
        try:
            if raw.get("algorithm", "Ed25519") != "Ed25519":
                raise ValueError("only Ed25519 keys are supported")
            public = base64.b64decode(raw["public_key"], validate=True)
            if len(public) != 32:
                raise ValueError("public_key must be 32 bytes (base64)")
            status = raw.get("status", "active")
            if status not in ("active", "retired", "revoked"):
                raise ValueError("status must be active, retired or revoked")
            if raw.get("demo") and production:
                raise ValueError(f"key {raw['key_id']!r} is a demo key; refused in production")
            if raw["key_id"] in keys:
                raise ValueError("duplicate key_id")
            keys[raw["key_id"]] = TrustedKey(raw["key_id"], public, status, _ts(raw.get("not_before")),
                                             _ts(raw.get("not_after")))
        except (KeyError, ValueError, binascii.Error) as exc:
            raise BundleRejected("TRUST_STORE_INVALID", f"trust store entry {i}: {exc}") from None
    return keys


def verify_signature(mbytes: bytes, sig_bytes: bytes, keys: dict[str, TrustedKey]) -> TrustedKey:
    try:
        sig = json.loads(sig_bytes.decode("utf-8"))
        algorithm, key_id = sig["algorithm"], str(sig["key_id"])
        signature = base64.b64decode(sig["signature"], validate=True)
    except (ValueError, KeyError, TypeError, binascii.Error) as exc:
        raise BundleRejected("SIGNATURE_INVALID", f"manifest.sig is malformed: {exc}") from None
    if algorithm != "Ed25519" or sig.get("signed_file", "manifest.json") != "manifest.json":
        raise BundleRejected("SIGNATURE_INVALID", "manifest.sig: unsupported algorithm or signed file")
    if sig.get("manifest_sha256") and sig["manifest_sha256"].lower() != hashlib.sha256(mbytes).hexdigest():
        raise BundleRejected("SIGNATURE_INVALID", "manifest.json SHA-256 differs from the value in manifest.sig")
    key = keys.get(key_id)
    if key is None:
        raise BundleRejected("KEY_UNKNOWN", f"signing key {key_id!r} is not in the trust store")
    if key.status == "revoked":
        raise BundleRejected("KEY_REVOKED", f"signing key {key_id!r} is revoked")
    try:
        Ed25519PublicKey.from_public_bytes(key.public_key).verify(signature, mbytes)
    except InvalidSignature:
        raise BundleRejected("SIGNATURE_INVALID", f"Ed25519 signature does not verify with key {key_id!r}") from None
    return key


@lru_cache(maxsize=1)
def _validator() -> Draft202012Validator:
    return Draft202012Validator(json.loads(CONTRACT_SCHEMA.read_text(encoding="utf-8")))


def validate_manifest(m: dict, file_name: str) -> datetime:
    if not str(m.get("contract_version", "")).startswith(f"{CONTRACT_MAJOR}."):
        raise BundleRejected("CONTRACT_UNSUPPORTED", f"contract_version {m.get('contract_version')!r} unsupported")
    errors = sorted(_validator().iter_errors(m), key=lambda e: list(e.path))
    if errors:
        raise BundleRejected("MANIFEST_INVALID", "; ".join(
            f"{'/'.join(map(str, e.path)) or '<root>'}: {e.message}" for e in errors[:5]))
    try:
        created = _ts(m["created_at"])
    except ValueError:
        raise BundleRejected("MANIFEST_INVALID", "created_at is not a timestamp") from None
    match = FILE_NAME_RE.match(file_name)
    if not match or int(match.group(2)) != m["sequence"] or match.group(3) != m["bundle_type"]:
        raise BundleRejected("FILENAME_MISMATCH", f"{file_name} disagrees with the manifest sequence/type")
    for name, p in m["providers"].items():
        if name not in KNOWN_PROVIDERS and p["required"]:
            raise BundleRejected("PROVIDER_UNSUPPORTED", f"provider {name!r} is required but not supported")
    for f in m["files"]:
        if f["provider"] not in m["providers"] or not f["path"].startswith(f"data/{f['provider']}/"):
            raise BundleRejected("MANIFEST_INVALID", f"{f['path']}: provider mismatch")
    return created


def _sha(fh) -> str:
    h = hashlib.sha256()
    for block in iter(lambda: fh.read(1 << 20), b""):
        h.update(block)
    return h.hexdigest()


def verify_and_extract(archive: Path, dest: Path, settings: Settings) -> dict:
    """Steps 1-6 of contract section 7. Returns {manifest, manifest_sha256, archive_sha256, key_id}."""
    size = archive.stat().st_size
    if size > settings.max_bundle_gb * 1e9:
        raise BundleRejected("BUNDLE_TOO_LARGE", f"{size} bytes, limit {settings.max_bundle_gb} GB")
    with archive.open("rb") as fh:
        archive_sha = _sha(fh)
    try:
        tar = tarfile.open(archive, "r:")
    except (tarfile.TarError, OSError) as exc:
        raise BundleRejected("ARCHIVE_UNREADABLE", str(exc)) from None
    with tar:
        files: dict[str, tarfile.TarInfo] = {}
        for m in tar.getmembers():
            if "\\" in m.name or m.name.startswith("/") or ".." in m.name.split("/") or not m.name:
                raise BundleRejected("UNSAFE_ENTRY", f"illegal entry path {m.name!r}")
            if m.isdir():
                if not DIR_RE.match(m.name):
                    raise BundleRejected("UNSAFE_ENTRY", f"unexpected directory {m.name!r}")
                continue
            if not m.isreg():
                raise BundleRejected("UNSAFE_ENTRY", f"{m.name}: links and special files are not allowed")
            if (m.name not in FIXED and not DATA_RE.match(m.name)) or m.name in files:
                raise BundleRejected("UNSAFE_ENTRY", f"entry {m.name!r} not allowed (or duplicated)")
            files[m.name] = m
        if not {"manifest.json", "manifest.sig", "REPORT.md"} <= set(files):
            raise BundleRejected("MANIFEST_MISSING", "manifest.json, manifest.sig or REPORT.md missing")
        mbytes = tar.extractfile(files["manifest.json"]).read()
        key = verify_signature(mbytes, tar.extractfile(files["manifest.sig"]).read(),
                               load_trust_store(settings.trust_store, settings.production))
        try:
            manifest = json.loads(mbytes)
        except ValueError as exc:
            raise BundleRejected("MANIFEST_INVALID", f"manifest.json: {exc}") from None
        created = validate_manifest(manifest, archive.name)
        if (key.not_before and created < key.not_before) or (key.not_after and created > key.not_after):
            raise BundleRejected("KEY_NOT_VALID", f"bundle created {created} outside key {key.key_id!r} validity")
        data = {n for n in files if n not in FIXED}
        if {f["path"] for f in manifest["files"]} != data:
            raise BundleRejected("FILE_LIST_MISMATCH", "archive data files differ from the signed manifest")
        shutil.rmtree(dest, ignore_errors=True)
        dest.mkdir(parents=True)
        for f in manifest["files"] + [{"path": "REPORT.md", "sha256": manifest["report_sha256"],
                                       "size": files["REPORT.md"].size}]:
            info = files[f["path"]]
            if info.size != f["size"]:
                raise BundleRejected("SIZE_MISMATCH", f"{f['path']}: {info.size} bytes, manifest says {f['size']}")
            target = dest / f["path"]
            target.parent.mkdir(parents=True, exist_ok=True)
            h = hashlib.sha256()
            with tar.extractfile(info) as src, target.open("wb") as out:
                for block in iter(lambda: src.read(1 << 20), b""):
                    h.update(block)
                    out.write(block)
            if h.hexdigest() != f["sha256"]:
                raise BundleRejected("CHECKSUM_MISMATCH", f"{f['path']}: SHA-256 differs from the signed manifest")
        (dest / "manifest.json").write_bytes(mbytes)
    return {"manifest": manifest, "manifest_sha256": hashlib.sha256(mbytes).hexdigest(),
            "archive_sha256": archive_sha, "key_id": key.key_id}
