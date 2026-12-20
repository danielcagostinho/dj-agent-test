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
