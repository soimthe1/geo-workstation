#!/usr/bin/env python3
"""The one way to publish: tests, release check, commit, and (only with --push) push.

    python scripts/publish.py "commit message"          # everything up to and including the commit
    python scripts/publish.py "commit message" --push   # ... and push to origin main

Stops at the first failure and says which step. Nothing is pushed without --push, and the
pre-push hook runs the release check once more on the way out.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PY = sys.executable
NPX = shutil.which("npx") or "npx"


def step(name: str, cmd: list[str], cwd: Path = ROOT) -> None:
    print(f"\n== {name}", flush=True)
    if subprocess.run(cmd, cwd=cwd).returncode != 0:
        sys.exit(f"publish: '{name}' failed - nothing was committed or pushed")


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        sys.exit(__doc__)
    message = args[0]
    processor_py = ROOT / "processor" / ".venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    step("backend tests", [PY, "-m", "pytest", "-q"], ROOT / "backend")
    step("processor tests", [str(processor_py) if processor_py.exists() else PY, "-m", "pytest", "-q"], ROOT / "processor")
    step("frontend unit tests", [NPX, "vitest", "--run"], ROOT / "frontend")
    step("frontend type check", [NPX, "tsc", "-p", "tsconfig.app.json", "--noEmit"], ROOT / "frontend")
    step("frontend build", [NPX, "vite", "build"], ROOT / "frontend")
    step("release check (tree)", [PY, "scripts/release_check.py"])
    step("stage", ["git", "add", "-A"])
    step("release check (staged)", [PY, "scripts/release_check.py", "--staged"])
    email = subprocess.run(["git", "config", "user.email"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    if not email.endswith("@users.noreply.github.com"):
        sys.exit("publish: git user.email is not a GitHub noreply address - set the public identity first")
    if subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=ROOT).returncode == 0:
        print("\nNothing to commit.")
    else:
        step("commit", ["git", "commit", "-m", message])
    if "--push" in sys.argv:
        step("push", ["git", "push", "origin", "HEAD:main"])
    else:
        print("\nCommitted locally. Not pushed (add --push when it is confirmed).")


if __name__ == "__main__":
    main()
