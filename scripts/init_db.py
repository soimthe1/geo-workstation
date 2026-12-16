"""Prepares an existing PostgreSQL server for the workstation.

Creates the application role, the application database, and the PostGIS extension inside it —
all idempotently, so re-running is safe. This exists so the project can point at a PostgreSQL
instance you already operate rather than provisioning one of its own.

The target role, database, host and port are read from `database:` in config/config.yaml, and the
role's password from POSTGRES_PASSWORD in the repository's .env.
Administrative credentials come from the environment, because they belong to the server operator
and not to the application:

    ADMIN_USER      superuser or a role with CREATEROLE + CREATEDB (default: postgres)
    ADMIN_PASSWORD  its password
    ADMIN_DB        database to connect to for the bootstrap (default: postgres)

Run from the repository root with the backend virtual environment's interpreter.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "backend"))


def fail(message: str) -> int:
    print(f"ERROR {message}")
    return 1


def main() -> int:
    try:
        from app.core.config import get_settings
    except Exception as exc:
        return fail(f"Could not load application settings: {exc}")

    try:
        import psycopg
        from psycopg import sql
    except Exception as exc:
        return fail(f"psycopg is not installed in this environment: {exc}")

    # SQLAlchemy URLs carry a driver suffix that urlparse does not understand; strip it.
    raw = get_settings().database_url
    parsed = urlparse(raw.replace("postgresql+psycopg://", "postgresql://", 1))

    target_db = (parsed.path or "/geoworkstation").lstrip("/")
    target_user = unquote(parsed.username or "geoworkstation")
    target_password = unquote(parsed.password or "")
    if not target_password:
        # Creating a role with a guessable password is worse than stopping here.
        return fail("POSTGRES_PASSWORD is empty: set it in .env (or POSTGRES_PASSWORD_FILE) first")
    host = parsed.hostname or "localhost"
    port = parsed.port or 5432

    admin_user = os.environ.get("ADMIN_USER") or "postgres"
    admin_password = os.environ.get("ADMIN_PASSWORD") or ""
    admin_db = os.environ.get("ADMIN_DB") or "postgres"

    print(f"Server        {host}:{port}")
    print(f"Admin login   {admin_user} -> {admin_db}")
    print(f"Will ensure   role '{target_user}', database '{target_db}', extension postgis")
    print("")

    try:
        # CREATE DATABASE cannot run inside a transaction block.
        admin = psycopg.connect(
            host=host, port=port, user=admin_user, password=admin_password,
            dbname=admin_db, connect_timeout=10, autocommit=True,
        )
    except Exception as exc:
        return fail(f"Cannot connect as '{admin_user}': {str(exc).strip().splitlines()[0]}")

    with admin:
        with admin.cursor() as cur:
            cur.execute("SHOW server_version")
            server_version = cur.fetchone()[0]
            major = server_version.split(".")[0]
            print(f"  server is PostgreSQL {server_version} (major {major})")

            cur.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (target_user,))
            if cur.fetchone():
                print(f"  role '{target_user}' already exists")
            else:
                cur.execute(
                    sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
                        sql.Identifier(target_user), sql.Literal(target_password)
                    )
                )
                print(f"  created role '{target_user}'")

            cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", (target_db,))
            if cur.fetchone():
                print(f"  database '{target_db}' already exists")
            else:
                cur.execute(
                    sql.SQL("CREATE DATABASE {} OWNER {}").format(
                        sql.Identifier(target_db), sql.Identifier(target_user)
                    )
                )
                print(f"  created database '{target_db}' owned by '{target_user}'")

    try:
        target = psycopg.connect(
            host=host, port=port, user=admin_user, password=admin_password,
            dbname=target_db, connect_timeout=10, autocommit=True,
        )
    except Exception as exc:
        return fail(f"Cannot connect to '{target_db}': {str(exc).strip().splitlines()[0]}")

    with target:
        with target.cursor() as cur:
            cur.execute("SELECT default_version FROM pg_available_extensions WHERE name = 'postgis'")
            available = cur.fetchone()
            if not available:
                print("")
                print("PostGIS is not installed on this PostgreSQL server.")
                print("")
                print("  PostGIS is an extension, so it is added to the server you already run;")
                print("  no second database instance is needed. Install it, then re-run db-init.")
                print("")
                print(f"  This server is PostgreSQL {server_version}. Install the PostGIS build for major {major}:")
                print("")
                print("    Option A - Stack Builder (if PostgreSQL came from the EDB installer)")
                print("      Start Menu -> 'Application Stack Builder' -> select this server ->")
                print("      Spatial Extensions -> PostGIS -> install -> re-run db-init")
                print("")
                print("    Option B - standalone bundle")
                print(f"      https://download.osgeo.org/postgis/windows/pg{major}/")
                print("")
                print("  The role and database created above are already correct and will be reused.")
                return 2

            cur.execute("CREATE EXTENSION IF NOT EXISTS postgis")
            cur.execute("SELECT extversion FROM pg_extension WHERE extname = 'postgis'")
            version = cur.fetchone()[0]
            print(f"  postgis {version} enabled in '{target_db}'")

            # The application creates its own tables on startup; it needs ownership of the schema.
            cur.execute(
                sql.SQL("GRANT ALL ON SCHEMA public TO {}").format(sql.Identifier(target_user))
            )
            cur.execute(
                sql.SQL("GRANT ALL ON DATABASE {} TO {}").format(
                    sql.Identifier(target_db), sql.Identifier(target_user)
                )
            )
            print(f"  granted schema and database privileges to '{target_user}'")

    print("")
    print("Done. The backend will create its tables on first start.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
