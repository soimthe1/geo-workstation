from app.db.base import Base
from app.db.session import engine, ensure_postgis
from app.models import entities  # noqa: F401


def init_db() -> None:
    ensure_postgis()
    Base.metadata.create_all(bind=engine)
