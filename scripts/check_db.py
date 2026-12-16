"""Reports whether the configured database is actually usable by the backend.

An open TCP port is not the same thing as a working database: the server may be a different
PostgreSQL instance, the role or database may not exist, or PostGIS may not be installed.
This prints one `key=value` line per fact so the PowerShell caller can parse it without
needing a database driver of its own.

Run from the repository root with the backend virtual environment's interpreter.
"""
from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "backend"))


def emit(key: str, value: object) -> None:
    print(f"{key}={value}")


def main() -> int:
    try:
        from app.core.config import get_settings
    except Exception as exc:  # pragma: no cover - surfaced to the user directly
        emit("status", "import-failed")
        emit("detail", exc)
        return 1

    url = get_settings().database_url

    # Host, port, database and user come from config/config.yaml; the password from .env.
    emit("source", f"{REPO_ROOT / 'config' / 'config.yaml'} (database:) + .env (POSTGRES_PASSWORD)")

    # Never print the password back to the terminal.
    safe = url
    if "@" in safe and "//" in safe:
        scheme, _, rest = safe.partition("//")
        credentials, _, host = rest.rpartition("@")
        user = credentials.split(":", 1)[0] if credentials else ""
        safe = f"{scheme}//{user}:***@{host}" if credentials else f"{scheme}//{host}"
    emit("url", safe)

    try:
        from sqlalchemy import create_engine, text
    except Exception as exc:
        emit("status", "sqlalchemy-missing")
        emit("detail", exc)
        return 1

    try:
        engine = create_engine(url, pool_pre_ping=True, connect_args={"connect_timeout": 5})
        with engine.connect() as conn:
            emit("status", "connected")
            emit("server", conn.execute(text("SHOW server_version")).scalar())
            emit("database", conn.execute(text("SELECT current_database()")).scalar())
            emit("user", conn.execute(text("SELECT current_user")).scalar())

            installed = conn.execute(
                text("SELECT extversion FROM pg_extension WHERE extname = 'postgis'")
            ).scalar()
            if installed:
                emit("postgis", installed)
                return 0

            available = conn.execute(
                text("SELECT default_version FROM pg_available_extensions WHERE name = 'postgis'")
            ).scalar()
            if available:
                # Not yet created, but the backend runs CREATE EXTENSION on startup.
                emit("postgis", f"available-{available}")
                return 0

            emit("postgis", "missing")
            return 2
    except Exception as exc:
        emit("status", "failed")
        emit("detail", str(exc).strip().splitlines()[0] if str(exc).strip() else type(exc).__name__)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
