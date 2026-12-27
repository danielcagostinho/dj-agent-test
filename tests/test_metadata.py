"""Tests for library metadata lookup (dj_agent.metadata): picking the Spotify
match for a library file, the review store, and the resumable full scan."""

from __future__ import annotations

from dj_agent.catalogue import RateLimited
from dj_agent.metadata import MetadataStore, best_match, scan

T0 = 1_700_000_000.0


def _sp(title, version="", artists=("Bicep",), uri=None):
    uri = uri or f"spotify:track:{title}-{version}".replace(" ", "")
    return {
        "uri": uri,
        "artists": list(artists),
        "artist": ", ".join(artists),
        "title": title,
        "version": version,
        "album": "Bicep",
        "release_date": "2017-09-01",
        "isrc": "X",
        "image": None,
        "url": "https://open.spotify.com/track/1",
    }


def _row(title, version="", artist="Bicep", path=None):
    return {
        "path": path or f"{artist} - {title}.mp3",
        "artist": artist,
        "title": title,
        "version": version,
    }


# ---- best_match ------------------------------------------------------------------


def test_the_same_cut_is_an_exact_match():
    cands = [_sp("Glue", "Radio Edit"), _sp("Glue", "Extended Mix")]
    match, kind = best_match(_row("Glue", "Extended Mix"), cands)
    assert (match["version"], kind) == ("Extended Mix", "exact")


def test_a_remix_with_no_exact_match_falls_back_to_the_original():
    cands = [_sp("Glue"), _sp("Glue", "Radio Edit")]
    match, kind = best_match(_row("Glue", "Some Bootleg"), cands)
    assert (match["version"], kind) == ("", "original")


def test_an_original_mix_file_matches_the_plain_release_exactly():
    _match, kind = best_match(_row("Glue", "Original Mix"), [_sp("Glue")])
    assert kind == "exact"


def test_an_original_with_only_other_cuts_available_is_not_matched():
    # Never pass a remix off as the track the user has.
    match, kind = best_match(_row("Glue"), [_sp("Glue", "Four Tet Remix")])
    assert (match, kind) == (None, None)


def test_a_different_artist_is_not_a_match():
    cands = [_sp("Glue", artists=("Someone Else",))]
    assert best_match(_row("Glue"), cands) == (None, None)


def test_case_and_punctuation_do_not_matter():
    _match, kind = best_match(_row("glue!"), [_sp("Glue")])
    assert kind == "exact"


# ---- store -------------------------------------------------------------------------


def test_the_store_round_trips(tmp_path):
    store = MetadataStore(tmp_path / "metadata.json")
    store.put("a.mp3", {"status": "suggested"})

    assert MetadataStore(tmp_path / "metadata.json").get("a.mp3") == {"status": "suggested"}


def test_confirming_picks_a_candidate_and_rejecting_clears_it(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put(
        "a.mp3",
        {
            "status": "suggested",
            "spotify": _sp("Glue"),
            "candidates": [_sp("Glue"), _sp("Glue", "Dub", uri="u2")],
        },
    )

    store.confirm("a.mp3", "u2")
    assert store.get("a.mp3")["status"] == "confirmed"
    assert store.get("a.mp3")["spotify"]["uri"] == "u2"

    store.reject("a.mp3")
    assert store.get("a.mp3")["status"] == "rejected"
    assert store.get("a.mp3")["spotify"] is None


def test_a_corrupt_store_starts_empty(tmp_path):
    (tmp_path / "m.json").write_text("{nope")
    assert MetadataStore(tmp_path / "m.json").all() == {}


# ---- scan --------------------------------------------------------------------------


class FakeSearch:
    def __init__(self, results):
        self.results = results  # query substring -> list of tracks
        self.queries = []

    def __call__(self, q):
        self.queries.append(q)
        for key, tracks in self.results.items():
            if key in q:
                return tracks
        return []


def _scan(rows, search, store, **kw):
    return scan(rows, search, store, sleep=lambda s: None, now=lambda: T0, **kw)


def test_scan_records_exact_original_and_not_found(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    search = FakeSearch(
        {
            "Extended Mix": [_sp("Glue", "Extended Mix")],
            "Bicep Glue": [_sp("Glue")],
        }
    )
    rows = [
        _row("Glue", "Extended Mix", path="1.mp3"),
        _row("Glue", "Some Bootleg", path="2.mp3"),
        _row("Nowhere", path="3.mp3"),
    ]

    _scan(rows, search, store)

    assert store.get("1.mp3")["match"] == "exact"
    assert store.get("2.mp3")["match"] == "original"
    assert store.get("3.mp3")["status"] == "not_found"
    assert all(store.get(p)["checked_at"] == T0 for p in ("1.mp3", "2.mp3", "3.mp3"))


def test_scan_keeps_candidates_for_review(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    search = FakeSearch({"Glue": [_sp("Glue"), _sp("Glue", "Radio Edit"), _sp("Glue", "Dub")]})

    _scan([_row("Glue", path="1.mp3")], search, store)

    entry = store.get("1.mp3")
    assert entry["status"] == "suggested"
    assert len(entry["candidates"]) == 3


def test_scan_skips_reviewed_tracks_unless_rescanning_everything(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put("1.mp3", {"status": "confirmed"})
    store.put("2.mp3", {"status": "rejected"})
    store.put("3.mp3", {"status": "suggested"})
    search = FakeSearch({})
    rows = [_row("A", path="1.mp3"), _row("B", path="2.mp3"), _row("C", path="3.mp3")]

    _scan(rows, search, store)
    assert search.queries == []  # all already looked at

    _scan(rows, search, store, mode="all")
    assert store.get("1.mp3")["status"] == "confirmed"  # never overwrite a confirmed match
    assert store.get("2.mp3")["status"] == "not_found"
    assert store.get("3.mp3")["status"] == "not_found"


def test_scan_stops_when_asked_and_resumes_later(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    search = FakeSearch({})
    rows = [_row(t, path=f"{t}.mp3") for t in "ABCD"]
    seen = []

    _scan(
        rows,
        search,
        store,
        should_stop=lambda: len(seen) >= 2,
        on_progress=lambda p: seen.append(p),
    )
    assert store.get("C.mp3") is None

    _scan(rows, search, store)
    assert all(store.get(f"{t}.mp3") for t in "ABCD")


def test_scan_waits_out_a_rate_limit_and_retries(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    calls = {"n": 0}
    waits = []

    def search(q):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RateLimited(5)
        return [_sp("Glue")]

    scan([_row("Glue", path="1.mp3")], search, store, sleep=waits.append, now=lambda: T0)

    assert 5 in waits
    assert store.get("1.mp3")["match"] == "exact"


def test_scan_reports_progress(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    progress = []

    _scan(
        [_row("A", path="a"), _row("B", path="b")],
        FakeSearch({}),
        store,
        on_progress=progress.append,
    )

    assert progress[-1] == {"done": 2, "total": 2, "status": "not_found", "genres": False}


def test_a_match_gets_its_label_from_the_album(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    labels = []

    def album_label(album_id):
        labels.append(album_id)
        return "Ninja Tune"

    track = {**_sp("Glue"), "album_id": "alb1"}
    rows = [_row("Glue", path="1.mp3"), _row("Glue", path="2.mp3", artist="Bicep")]
    _scan(rows, FakeSearch({"Glue": [track]}), store, album_label=album_label)

    assert store.get("1.mp3")["spotify"]["label"] == "Ninja Tune"
    assert labels == ["alb1"]  # looked up once per album


def test_a_failed_label_lookup_does_not_fail_the_track(tmp_path):
    store = MetadataStore(tmp_path / "m.json")

    def album_label(album_id):
        raise RuntimeError("boom")

    track = {**_sp("Glue"), "album_id": "alb1"}
    _scan(
        [_row("Glue", path="1.mp3")], FakeSearch({"Glue": [track]}), store, album_label=album_label
    )

    assert store.get("1.mp3")["match"] == "exact"
    assert store.get("1.mp3")["spotify"].get("label") is None


def test_accepting_all_exact_matches_leaves_original_fallbacks_for_review(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put("exact.mp3", {"status": "suggested", "match": "exact", "spotify": _sp("Glue")})
    store.put("orig.mp3", {"status": "suggested", "match": "original", "spotify": _sp("Glue")})
    store.put("gone.mp3", {"status": "not_found", "match": None, "spotify": None})

    assert store.confirm_exact() == 1

    assert store.get("exact.mp3")["status"] == "confirmed"
    assert store.get("orig.mp3")["status"] == "suggested"
    assert store.get("gone.mp3")["status"] == "not_found"


def test_manual_edits_are_kept_beside_the_spotify_match(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put("1.mp3", {"status": "confirmed", "spotify": _sp("Glue")})

    store.edit("1.mp3", {"genre": "Breaks", "label": "Ninja Tune", "album": ""})

    entry = store.get("1.mp3")
    assert entry["edits"] == {"genre": "Breaks", "label": "Ninja Tune"}  # blanks clear a field
    assert entry["spotify"]["title"] == "Glue"
    assert entry["status"] == "confirmed"


def test_only_known_fields_can_be_edited(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put("1.mp3", {"status": "not_found"})

    store.edit("1.mp3", {"genre": "Techno", "status": "confirmed", "path": "/etc"})

    assert store.get("1.mp3")["edits"] == {"genre": "Techno"}
    assert store.get("1.mp3")["status"] == "not_found"


def test_edits_survive_a_rescan(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put("1.mp3", {"status": "not_found"})
    store.edit("1.mp3", {"genre": "Techno"})

    _scan([_row("Glue", path="1.mp3")], FakeSearch({"Glue": [_sp("Glue")]}), store, mode="all")

    assert store.get("1.mp3")["edits"] == {"genre": "Techno"}
    assert store.get("1.mp3")["status"] == "suggested"


# ---- genres ------------------------------------------------------------------------


def _isrc_track(isrc="GB1"):
    return {**_sp("Glue"), "isrc": isrc}


def test_a_match_gets_genres_from_its_isrc(tmp_path):
    store = MetadataStore(tmp_path / "m.json")

    _scan(
        [_row("Glue", path="1.mp3")],
        FakeSearch({"Glue": [_isrc_track("GB1")]}),
        store,
        genres=lambda isrc: ["Breaks", "House"] if isrc == "GB1" else [],
    )

    assert store.get("1.mp3")["genres"] == {"isrc": "GB1", "names": ["Breaks", "House"]}


def test_existing_matches_without_genres_get_them_without_a_new_spotify_search(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put("1.mp3", {"status": "confirmed", "spotify": _isrc_track("GB1")})
    search = FakeSearch({})

    _scan([_row("Glue", path="1.mp3")], search, store, genres=lambda isrc: ["Techno"])

    assert search.queries == []
    assert store.get("1.mp3")["genres"]["names"] == ["Techno"]
    assert store.get("1.mp3")["status"] == "confirmed"


def test_switching_to_another_match_looks_genres_up_again(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put(
        "1.mp3",
        {
            "status": "confirmed",
            "spotify": _isrc_track("NEW"),
            "genres": {"isrc": "OLD", "names": ["Pop"]},
        },
    )

    _scan([_row("Glue", path="1.mp3")], FakeSearch({}), store, genres=lambda isrc: ["Techno"])

    assert store.get("1.mp3")["genres"] == {"isrc": "NEW", "names": ["Techno"]}


def test_a_genre_lookup_failure_is_retried_next_scan_not_fatal(tmp_path):
    store = MetadataStore(tmp_path / "m.json")

    def broken(isrc):
        raise RuntimeError("busy")

    _scan([_row("Glue", path="1.mp3")], FakeSearch({"Glue": [_isrc_track()]}), store, genres=broken)

    assert store.get("1.mp3")["match"] == "exact"
    assert "genres" not in store.get("1.mp3")

    _scan([_row("Glue", path="1.mp3")], FakeSearch({}), store, genres=lambda isrc: ["House"])
    assert store.get("1.mp3")["genres"]["names"] == ["House"]


def test_tracks_with_genres_already_are_left_alone(tmp_path):
    store = MetadataStore(tmp_path / "m.json")
    store.put(
        "1.mp3",
        {
            "status": "confirmed",
            "spotify": _isrc_track("GB1"),
            "genres": {"isrc": "GB1", "names": []},
        },
    )
    asked = []

    _scan(
        [_row("Glue", path="1.mp3")], FakeSearch({}), store, genres=lambda i: asked.append(i) or []
    )

    assert asked == []  # even "MusicBrainz had none" is a known answer
