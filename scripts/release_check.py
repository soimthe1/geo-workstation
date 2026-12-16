#!/usr/bin/env python3
"""Is this tree safe to publish? Exit 0 and "Ready", or exit 1 with every reason.

Scans every file git would commit (`git ls-files -co --exclude-standard`), text and binary alike,
for:
  - private paths (folders that must never leave this machine, even if .gitignore is edited)
  - e-mail addresses, IPv4 addresses, private-key headers, token formats, passwords in URLs
  - every regex in config/local/release-words.txt (git-ignored, one per line, # comments)
  - any file byte-identical to one in branding/brand.local (the private logo, under any name)

The word list is local on purpose: the check itself must not spell out what it protects.
A missing word list is a failure, not a pass - a clean scan against no words proves nothing.

    python scripts/release_check.py            # the tree
    python scripts/release_check.py --staged   # only what is staged (used by the publish routine)
"""
from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORDS = ROOT / "config" / "local" / "release-words.txt"

PRIVATE_PATHS = re.compile(
    r"^(config/local/|docs/local/|branding/brand\.local/|scripts/datahost/|_to_delete/|data/bundled/|data/geodata/|data/settings/"
    r"|\.claude/)|(^|/)(\.env(\.[^/]*)?|CLAUDE\.md|AGENTS\.md|config/geodata-trust-store\.json)$"
)
ALLOWED_PRIVATE = re.compile(r"\.example$")

GENERIC = {
    "e-mail address": re.compile(rb"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"),
    "IPv4 address": re.compile(rb"(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])"),
    "private key": re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    "token": re.compile(rb"\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|gh[ousr]_[A-Za-z0-9]{30,}"
                        rb"|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{32,}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})"),
    # A backspace byte is what "\b" becomes when a Windows path is written through an escaping
    # string: it corrupted data\bundled more than once and the paths then silently never matched.
    "backspace byte (mangled \\b path)": re.compile(rb"\x08"),
    "password in URL": re.compile(rb"[a-z][a-z0-9+.-]*://[^/\s:@'\"]+:[^/\s@'\"{}$<]+@"),
}
# Addresses and e-mails that identify nobody.
ALLOWED_IPS = {"0.0.0.0", "127.0.0.1", "255.255.255.255", "255.255.255.0"}
# RFC 5737 documentation ranges: reserved for examples, routed nowhere.
DOC_NETS = re.compile(rb"^(192\.0\.2|198\.51\.100|203\.0\.113)\.")
ALLOWED_EMAIL = re.compile(rb"@(example\.(org|com|net)|users\.noreply\.github\.com)$|^noreply@anthropic\.com$|^git@github\.com$", re.I)
# Vendored or generated files whose dotted numbers are versions, not hosts.
VERSION_FILES = re.compile(r"(^|/)(package-lock\.json|.*\.lock\.json)$")
# Binary formats whose bytes can hold a matching sequence by chance; names are still checked.
COMPRESSED = re.compile(r"\.(png|jpe?g|gif|ico|glb|webp|woff2?|ttf|zip|gz|mbtiles|terrain|pbf)$", re.I)


def committable(staged: bool) -> list[str]:
    cmd = ["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR"] if staged \
        else ["git", "ls-files", "-co", "--exclude-standard"]
    out = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, check=True).stdout
    return [line for line in out.splitlines() if line]


def words() -> list[re.Pattern]:
    if not WORDS.is_file():
        return []
    lines = [l.strip() for l in WORDS.read_text(encoding="utf-8").splitlines()]
    return [re.compile(l.encode("utf-8"), re.I) for l in lines if l and not l.startswith("#")]


def scan(path: str, data: bytes, forbidden: list[re.Pattern]) -> list[str]:
    problems = []
    name = path.encode("utf-8")
    for word in forbidden:
        if word.search(name):
            problems.append(f"{path}: file name matches a forbidden word ({word.pattern.decode('utf-8')})")
    compressed = bool(COMPRESSED.search(path))
    if compressed:
        # Metadata in these formats is plain text (PNG tEXt, EXIF, glTF JSON chunk): still worth a look.
        data = b" ".join(re.findall(rb"[\x20-\x7e]{6,}", data))
    lines = data.split(b"\n")
    for number, line in enumerate(lines, 1):
        for word in forbidden:
            hit = word.search(line)
            if hit:
                problems.append(f"{path}:{number}: forbidden word ({word.pattern.decode('utf-8')})")
        if compressed:
            continue
        for label, pattern in GENERIC.items():
            for hit in pattern.finditer(line):
                text = hit.group(0)
                if label == "IPv4 address":
                    if text.decode() in ALLOWED_IPS or DOC_NETS.match(text) or VERSION_FILES.search(path):
                        continue
                    if any(int(part) > 255 for part in hit.groups()):
                        continue
                if label == "e-mail address" and ALLOWED_EMAIL.search(text):
                    continue
                problems.append(f"{path}:{number}: {label}")
    return problems


def private_digests() -> set[str]:
    """Fingerprints of the private brand's files. A logo copied into the public tree carries no
    forbidden word - the local logo was once published as the example brand exactly that way."""
    folder = ROOT / "branding" / "brand.local"
    files = [f for f in folder.rglob("*") if f.is_file() and f.suffix.lower() != ".json"] if folder.is_dir() else []
    return {hashlib.sha256(f.read_bytes()).hexdigest() for f in files}


def main() -> int:
    staged = "--staged" in sys.argv
    private = private_digests()
    forbidden = words()
    problems = [] if forbidden else [f"{WORDS.relative_to(ROOT)} is missing or empty: nothing to check names against"]
    files = committable(staged)
    for path in files:
        if PRIVATE_PATHS.search(path) and not ALLOWED_PRIVATE.search(path):
            problems.append(f"{path}: private path would be published")
            continue
        file = ROOT / path
        if file.is_file():
            data = file.read_bytes()
            if hashlib.sha256(data).hexdigest() in private:
                problems.append(f"{path}: identical to a file of the private brand (branding/brand.local)")
            problems += scan(path, data, forbidden)
    for problem in problems:
        print(problem)
    print(f"{len(files)} files, {len(forbidden)} forbidden words: "
          + ("Ready" if not problems else f"NOT READY ({len(problems)} problems)"))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
