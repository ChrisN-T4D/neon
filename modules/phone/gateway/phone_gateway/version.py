"""The gateway's version: Neon's one shared version, which tools/version.mjs writes into pyproject.toml (the image carries that file)."""
import tomllib
from functools import cache
from pathlib import Path


@cache
def gateway_version() -> str | None:
    try:
        with open(Path(__file__).resolve().parent.parent / "pyproject.toml", "rb") as f:
            return str(tomllib.load(f)["project"]["version"])
    except Exception:
        return None
