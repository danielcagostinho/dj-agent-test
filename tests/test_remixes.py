from dj_agent.remixes import cut, find_remixes


def test_cut_names_the_remix_not_its_length():
    assert cut("") == ""
    assert cut("Original Mix") == ""
    assert cut("Extended Mix") == ""
    assert cut("Radio Edit") == ""
    assert cut("Fisher Remix") == "fisher"
    assert cut("Fisher Extended Remix") == "fisher"
    assert cut("Fisher Remix - Radio Edit") == "fisher"
    assert cut("Remix") == "remix"
    assert cut("Dub") == "dub"
    assert cut("VIP") == "vip"
    assert cut("Chris Lake Edit") == "chris lake"


def _t(title, version, artist="Mau P", uri=None):
    return {
        "title": title,
        "version": version,
        "artist": artist,
        "uri": uri or f"{title}|{version}|{artist}",
    }


def test_finds_other_versions_once_each_leaving_out_the_original_and_what_you_have():
    page = [
        _t("Drugs From Amsterdam", ""),  # the original
        _t("Drugs From Amsterdam", "Extended Mix"),  # the original, longer
        _t("Drugs From Amsterdam", "Fisher Remix"),  # what the user has
        _t("Drugs From Amsterdam", "Chris Lake Remix"),
        _t("Drugs From Amsterdam", "Chris Lake Extended Remix"),  # same remix
        _t("Drugs From Amsterdam", "Dub"),
        _t("Drugs From Amsterdam", "VIP", artist="Someone Else"),  # another song
        _t("Gimme That Bounce", "Remix"),  # another title
    ]
    queries = []

    def search(q, offset):
        queries.append((q, offset))
        return page if offset == 0 else []

    found = find_remixes("Mau P", "Drugs From Amsterdam", "Fisher Extended Remix", search)
    assert [t["version"] for t in found] == ["Chris Lake Remix", "Dub"]
    assert queries == [
        ("Mau P Drugs From Amsterdam remix", 0),
        ("Drugs From Amsterdam remix", 0),  # then the title alone
    ]


def test_pages_each_query_until_a_short_page_up_to_two():
    calls = []

    def full(q, offset):
        calls.append(offset)
        return [_t("X", "Remix")] * 10

    find_remixes("Mau P", "X", "", full)
    assert calls == [0, 10, 0, 10]


def test_an_extended_cut_supersedes_the_shorter_cuts_of_the_same_remix():
    from dj_agent.remixes import shorter_cuts

    rows = [
        {"artist": "Mau P", "title": "Neck", "version": "", "path": "/l/a.aiff"},
        {"artist": "Mau P", "title": "Neck", "version": "Radio Edit", "path": "/l/b.aiff"},
        {"artist": "Mau P", "title": "Neck", "version": "Fisher Remix", "path": "/l/c.aiff"},
        {"artist": "Mau P", "title": "Neck", "version": "Extended Mix", "path": "/l/d.aiff"},
        {"artist": "Someone", "title": "Neck", "version": "", "path": "/l/e.aiff"},
    ]
    assert [r["path"] for r in shorter_cuts("Mau P", "Neck", "Extended Mix", rows)] == [
        "/l/a.aiff",
        "/l/b.aiff",
    ]
    assert [r["path"] for r in shorter_cuts("Mau P", "Neck", "Fisher Extended Remix", rows)] == [
        "/l/c.aiff"
    ]
    # Not an extended cut: it replaces nothing.
    assert shorter_cuts("Mau P", "Neck", "Radio Edit", rows) == []


def test_the_api_lists_the_library_files_an_extended_cut_replaces(monkeypatch):
    from fastapi.testclient import TestClient

    from api import server, shared

    rows = [
        {"artist": "Mau P", "title": "Neck", "version": "", "path": "/music/Mau P - Neck.aiff"},
        {"artist": "Mau P", "title": "Pulse", "version": "", "path": "/music/Mau P - Pulse.aiff"},
    ]
    monkeypatch.setattr(shared, "library_rows", lambda *a: rows)
    client = TestClient(server.api, base_url="http://127.0.0.1:4567")

    res = client.get(
        "/api/library/shorter-cuts",
        params={"artist": "Mau P", "title": "Neck", "version": "Extended Mix"},
    )

    assert res.json() == {
        "files": [{"path": "/music/Mau P - Neck.aiff", "name": "Mau P - Neck.aiff", "version": ""}]
    }
