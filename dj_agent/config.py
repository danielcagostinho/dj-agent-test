"""User configuration — where the user points at their library.

A small persisted config: the library folder (your music), the staging folder
(where new downloads land), and whether to keep the local history (opt-in). Stored as JSON at ~/.dj-agent-test-app/config.json by default.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_CONFIG_PATH = Path.home() / ".dj-agent-test-app" / "config.json"

# The onboarding steps that existed before progress was recorded (v0.1.x).
LEGACY_ONBOARDING_STEPS = ("welcome", "library", "staging")


# Formats a download can be preferred in: any lossless, one of them, or MP3 320.
DOWNLOAD_FORMATS = ("lossless", "flac", "wav", "aiff", "mp3")


@dataclass
class Config:
    library_path: str | None = None
    staging_path: str | None = None  # where new downloads land, before the library
    history_enabled: bool = False  # local play/add history; off until the user opts in
    # Onboarding step ids the user has been through, so an upgrade shows only new ones.
    onboarding_completed: list[str] = field(default_factory=list)
    # Spotify playlist ids the user hid from the app (e.g. a Christmas playlist).
    # Only the app's own view: nothing changes on Spotify.
    hidden_playlists: list[str] = field(default_factory=list)
    # Feature flags for unfinished or optional features (e.g. "soulseek"):
    # off unless turned on in Settings → Experimental.
    features: dict[str, bool] = field(default_factory=dict)
    # What Find on Soulseek recommends and lists first: a format
    # (`DOWNLOAD_FORMATS`), and Extended Mixes of a track before other cuts.
    preferred_format: str = "lossless"
    prefer_extended: bool = False
    # Rekordbox's exported collection XML (File → Export Collection in xml
    # format), to show which library tracks it doesn't have. Read-only.
    rekordbox_xml: str | None = None
    # Saved sets sent to Rekordbox: each a playlist (its owned tracks) in the
    # app's import file, with "Not in Rekordbox".
    rekordbox_sets: list[str] = field(default_factory=list)
    # Sent sets keep the tracks the user doesn't have yet, as placeholders
    # pointing at no file (Rekordbox marks them missing).
    rekordbox_missing: bool = False
    # Which cue points go on tracks new to Rekordbox, and their colours
    # (dj_agent.cues.clean_prefs reads it; empty means the defaults).
    rekordbox_cues: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "library_path": self.library_path,
            "staging_path": self.staging_path,
            "history_enabled": self.history_enabled,
            "onboarding_completed": list(self.onboarding_completed),
            "hidden_playlists": list(self.hidden_playlists),
            "features": dict(self.features),
            "preferred_format": self.preferred_format,
            "prefer_extended": self.prefer_extended,
            "rekordbox_xml": self.rekordbox_xml,
            "rekordbox_sets": list(self.rekordbox_sets),
            "rekordbox_missing": self.rekordbox_missing,
            "rekordbox_cues": dict(self.rekordbox_cues),
        }

    @classmethod
    def from_dict(cls, d: dict) -> Config:
        completed = d.get("onboarding_completed")
        if completed is None:
            # Written before onboarding was tracked: a saved library means the
            # user went through the original steps (welcome, library, staging).
            completed = list(LEGACY_ONBOARDING_STEPS) if d.get("library_path") else []
        return cls(
            library_path=d.get("library_path"),
            staging_path=d.get("staging_path"),
            history_enabled=bool(d.get("history_enabled", False)),
            onboarding_completed=[str(s) for s in completed],
            hidden_playlists=[str(p) for p in d.get("hidden_playlists") or []],
            features={str(k): bool(v) for k, v in (d.get("features") or {}).items()},
            preferred_format=(
                d["preferred_format"]
                if d.get("preferred_format") in DOWNLOAD_FORMATS
                else "lossless"
            ),
            prefer_extended=bool(d.get("prefer_extended", False)),
            rekordbox_xml=d.get("rekordbox_xml") or None,
            rekordbox_sets=[str(s) for s in d.get("rekordbox_sets") or []],
            rekordbox_missing=bool(d.get("rekordbox_missing", False)),
            rekordbox_cues=d["rekordbox_cues"] if isinstance(d.get("rekordbox_cues"), dict) else {},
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


def set_history(enabled: bool, *, config_path: str | Path = DEFAULT_CONFIG_PATH) -> Config:
    """Turn the local history on or off. Off stops recording; it doesn't delete
    what's already recorded."""
    config = load_config(config_path)
    config.history_enabled = bool(enabled)
    save_config(config, config_path)
    return config


def complete_onboarding_steps(
    steps: list[str], *, config_path: str | Path = DEFAULT_CONFIG_PATH
) -> Config:
    """Record onboarding steps as done (kept in order, no duplicates), so later
    versions show only steps the user hasn't seen."""
    config = load_config(config_path)
    for step in steps:
        if step not in config.onboarding_completed:
            config.onboarding_completed.append(step)
    save_config(config, config_path)
    return config


def set_playlist_hidden(
    playlist_id: str, hidden: bool, *, config_path: str | Path = DEFAULT_CONFIG_PATH
) -> Config:
    """Hide a Spotify playlist from the app, or show it again."""
    config = load_config(config_path)
    ids = [p for p in config.hidden_playlists if p != playlist_id]
    if hidden:
        ids.append(playlist_id)
    config.hidden_playlists = ids
    save_config(config, config_path)
    return config


FEATURES = {"search", "soulseek", "spotify", "stores"}  # the flags that exist (all off by default)


def set_rekordbox_xml(path: str | None, *, config_path: str | Path = DEFAULT_CONFIG_PATH) -> Config:
    """Where Rekordbox's exported collection is (None: forget it)."""
    config = load_config(config_path)
    config.rekordbox_xml = path or None
    save_config(config, config_path)
    return config


def set_rekordbox_set(
    set_id: str, on: bool, *, config_path: str | Path = DEFAULT_CONFIG_PATH
) -> Config:
    """Send a saved set to Rekordbox as a playlist, or stop."""
    config = load_config(config_path)
    sets = [s for s in config.rekordbox_sets if s != set_id]
    config.rekordbox_sets = [*sets, set_id] if on else sets
    save_config(config, config_path)
    return config


def set_rekordbox_missing(on: bool, *, config_path: str | Path = DEFAULT_CONFIG_PATH) -> Config:
    """Sent sets keep the tracks the user doesn't have yet, or leave them out."""
    config = load_config(config_path)
    config.rekordbox_missing = on
    save_config(config, config_path)
    return config


def set_rekordbox_cues(prefs: dict, *, config_path: str | Path = DEFAULT_CONFIG_PATH) -> Config:
    """The cue points chosen for tracks new to Rekordbox."""
    config = load_config(config_path)
    config.rekordbox_cues = dict(prefs)
    save_config(config, config_path)
    return config


def set_download_prefs(
    *,
    format: str | None = None,
    extended: bool | None = None,
    config_path: str | Path = DEFAULT_CONFIG_PATH,
) -> Config:
    """The format searches put first, and whether Extended Mixes come first."""
    if format is not None and format not in DOWNLOAD_FORMATS:
        raise ValueError(f"not a format: {format}")
    config = load_config(config_path)
    if format is not None:
        config.preferred_format = format
    if extended is not None:
        config.prefer_extended = bool(extended)
    save_config(config, config_path)
    return config


def set_feature(name: str, on: bool, *, config_path: str | Path = DEFAULT_CONFIG_PATH) -> Config:
    """Turn a feature flag on or off."""
    if name not in FEATURES:
        raise ValueError(f"no such feature: {name}")
    config = load_config(config_path)
    config.features[name] = bool(on)
    save_config(config, config_path)
    return config
