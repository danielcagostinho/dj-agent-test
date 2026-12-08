"""Tests for the config module — where the user points at their library."""

import pytest

from dj_agent.config import Config, configure, load_config


def test_load_config_missing_file_returns_default(tmp_path):
    config = load_config(tmp_path / "config.json")
    assert config == Config()
    assert config.library_path is None


def test_configure_validates_and_persists_the_library_folder(tmp_path):
    music = tmp_path / "Music"
    music.mkdir()
    config_path = tmp_path / "config.json"

    config = configure(str(music), config_path=config_path)

    assert config.library_path == str(music)
    assert load_config(config_path).library_path == str(music)


def test_configure_rejects_a_nonexistent_folder(tmp_path):
    with pytest.raises(NotADirectoryError):
        configure(str(tmp_path / "nope"), config_path=tmp_path / "config.json")


def test_config_round_trips_with_staging():
    from dj_agent.config import Config

    c = Config(library_path="/lib", staging_path="/stage")
    assert Config.from_dict(c.to_dict()) == c


def test_configure_staging_validates_and_persists(tmp_path):
    from dj_agent.config import configure_staging

    staging = tmp_path / "Staging"
    staging.mkdir()
    config_path = tmp_path / "config.json"

    configure_staging(str(staging), config_path=config_path)

    assert load_config(config_path).staging_path == str(staging)


def test_configure_staging_rejects_a_nonexistent_folder(tmp_path):
    import pytest

    from dj_agent.config import configure_staging

    with pytest.raises(NotADirectoryError):
        configure_staging(str(tmp_path / "nope"), config_path=tmp_path / "config.json")
