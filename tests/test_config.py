"""Tests for the config module — where the user points at their library."""

import pytest

from dj_agent.config import (
    Config,
    complete_onboarding_steps,
    configure,
    load_config,
    set_history,
    set_playlist_hidden,
)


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


def test_history_is_off_until_the_user_opts_in(tmp_path):
    assert load_config(tmp_path / "config.json").history_enabled is False


def test_set_history_persists_the_choice(tmp_path):
    cfg = tmp_path / "config.json"

    set_history(True, config_path=cfg)
    assert load_config(cfg).history_enabled is True

    set_history(False, config_path=cfg)
    assert load_config(cfg).history_enabled is False


def test_a_new_install_has_completed_no_onboarding_steps(tmp_path):
    assert load_config(tmp_path / "config.json").onboarding_completed == []


def test_an_older_config_with_a_library_counts_the_original_steps_as_done():
    # Configs from before onboarding was tracked: the user already went through
    # welcome + folders, so an upgrade should only show steps added since.
    cfg = Config.from_dict({"library_path": "/lib", "staging_path": None})

    assert cfg.onboarding_completed == ["welcome", "library", "staging"]


def test_complete_onboarding_steps_adds_without_duplicates(tmp_path):
    cfg = tmp_path / "config.json"

    complete_onboarding_steps(["welcome", "library"], config_path=cfg)
    complete_onboarding_steps(["library", "privacy"], config_path=cfg)

    assert load_config(cfg).onboarding_completed == ["welcome", "library", "privacy"]


def test_onboarding_progress_survives_other_settings_changes(tmp_path):
    cfg = tmp_path / "config.json"
    complete_onboarding_steps(["welcome"], config_path=cfg)

    set_history(True, config_path=cfg)

    assert load_config(cfg).onboarding_completed == ["welcome"]


def test_no_playlists_are_hidden_by_default(tmp_path):
    assert load_config(tmp_path / "config.json").hidden_playlists == []


def test_hiding_and_showing_a_playlist_persists(tmp_path):
    path = tmp_path / "config.json"
    set_playlist_hidden("xmas", True, config_path=path)
    set_playlist_hidden("xmas", True, config_path=path)  # no duplicates
    set_playlist_hidden("gym", True, config_path=path)
    assert load_config(path).hidden_playlists == ["xmas", "gym"]

    set_playlist_hidden("xmas", False, config_path=path)
    assert load_config(path).hidden_playlists == ["gym"]


def test_older_configs_have_no_hidden_playlists():
    assert Config.from_dict({"library_path": "/m"}).hidden_playlists == []


def test_download_preferences_are_kept(tmp_path):
    from dj_agent.config import load_config, set_download_prefs

    path = tmp_path / "config.json"
    assert (load_config(path).preferred_format, load_config(path).prefer_extended) == (
        "lossless",
        False,
    )
    set_download_prefs(format="flac", config_path=path)
    set_download_prefs(extended=True, config_path=path)
    cfg = load_config(path)
    assert (cfg.preferred_format, cfg.prefer_extended) == ("flac", True)
    with pytest.raises(ValueError):
        set_download_prefs(format="ogg", config_path=path)


def test_the_api_saves_download_preferences(monkeypatch):
    from fastapi.testclient import TestClient

    from api import server

    calls = []
    monkeypatch.setattr(server, "set_download_prefs", lambda **kw: calls.append(kw))
    monkeypatch.setattr(server.dj, "settings_status", lambda: {"preferred_format": "wav"})
    client = TestClient(server.api, base_url="http://127.0.0.1")

    res = client.put("/api/settings/downloads", json={"format": "wav", "extended": True})
    assert res.json() == {"preferred_format": "wav"}
    assert calls == [{"format": "wav", "extended": True}]
    assert client.put("/api/settings/downloads", json={"format": "ogg"}).status_code == 422


def test_search_page_is_behind_a_flag_off_by_default(tmp_path):
    from dj_agent.config import load_config, set_feature

    path = tmp_path / "config.json"
    assert not load_config(path).features.get("search")
    assert set_feature("search", True, config_path=path).features["search"] is True


def test_buy_buttons_are_behind_a_flag_off_by_default(tmp_path):
    import pytest

    from dj_agent.config import load_config, set_feature

    path = tmp_path / "config.json"
    assert not load_config(path).features.get("stores")
    assert set_feature("stores", True, config_path=path).features["stores"] is True
    with pytest.raises(ValueError):
        set_feature("nope", True, config_path=path)


def test_sets_sent_to_rekordbox_are_kept_in_order(tmp_path):
    from dj_agent.config import load_config, set_rekordbox_set

    path = tmp_path / "config.json"
    set_rekordbox_set("a", True, config_path=path)
    set_rekordbox_set("b", True, config_path=path)
    set_rekordbox_set("a", True, config_path=path)
    assert load_config(path).rekordbox_sets == ["b", "a"]
    set_rekordbox_set("b", False, config_path=path)
    assert load_config(path).rekordbox_sets == ["a"]


def test_keeping_missing_tracks_in_sent_sets_is_off_until_turned_on(tmp_path):
    from dj_agent.config import load_config, set_rekordbox_missing

    path = tmp_path / "config.json"
    assert load_config(path).rekordbox_missing is False
    set_rekordbox_missing(True, config_path=path)
    assert load_config(path).rekordbox_missing is True


def test_rekordbox_cue_choices_are_kept(tmp_path):
    from dj_agent.config import load_config, set_rekordbox_cues

    path = tmp_path / "config.json"
    assert load_config(path).rekordbox_cues == {}
    set_rekordbox_cues({"on": True, "buildup_bars": 16}, config_path=path)
    assert load_config(path).rekordbox_cues == {"on": True, "buildup_bars": 16}
