"""User configuration — where the user points at their library.

A small persisted config: the library folder (your music) and the staging folder
(where new downloads land). Stored as JSON at ~/.dj-agent-test-app/config.json by default.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_CONFIG_PATH = Path.home() / ".dj-agent-test-app" / "config.json"


@dataclass
class Config:
    library_path: str | None = None
    staging_path: str | None = None  # where new downloads land, before the library

    def to_dict(self) -> dict:
        return {
            "library_path": self.library_path,
            "staging_path": self.staging_path,
        }

    @classmethod
    def from_dict(cls, d: dict) -> Config:
        return cls(
            library_path=d.get("library_path"),
            staging_path=d.get("staging_path"),
        )


def load_config(config_path: str | Path = DEFAULT_CONFIG_PATH) -> Config:
    path = Path(config_path)
    if not path.exists():
        return Config()
    return Config.from_dict(json.loads(path.read_text(encoding="utf-8")))


def save_config(config: Config, config_path: str | Path = DEFAULT_CONFIG_PATH) -> None:
    path = Path(config_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(config.to_dict(), indent=2), encoding="utf-8")
    os.replace(tmp, path)  # atomic


def configure(library_path: str | Path, *, config_path: str | Path = DEFAULT_CONFIG_PATH) -> Config:
    """Point the app at a music library folder. Validates it exists."""
    if not Path(library_path).is_dir():
        raise NotADirectoryError(f"not a library folder: {library_path}")
    config = load_config(config_path)
    config.library_path = str(library_path)
    save_config(config, config_path)
    return config


def configure_staging(
    staging_path: str | Path, *, config_path: str | Path = DEFAULT_CONFIG_PATH
) -> Config:
    """Point the app at a staging folder (where downloads land). Validates it."""
    if not Path(staging_path).is_dir():
        raise NotADirectoryError(f"not a staging folder: {staging_path}")
    config = load_config(config_path)
    config.staging_path = str(staging_path)
    save_config(config, config_path)
    return config
