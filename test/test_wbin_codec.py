"""The compact record format, the build that writes it and the release check that reads it back."""
import json
import os
import re
import shutil
from pathlib import Path

import pytest

from scripts import build_compact_data, check_release, wbin_codec
from scripts.host_plants import build_hostplant_offline_pack as offline_pack
from scripts.topojson_codec import build_topology, topology_features
from scripts.wbin_codec import (
    WbinError, decode_wbin, decode_wbin_gz, encode_rows, encode_wbin_gz, gunzip_if_needed, gzip_bytes)

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "public" / "data"
GBIF, INAT = "GBIF (Museums & other)", "iNaturalist"
SANGER, DORE = "Sanger Institute", "Dore et al. (2022)"


def same(decoded, rows):
    """Equal values, value types, float bits, key order and row order."""
    return len(decoded) == len(rows) and all(repr(a) == repr(b) for a, b in zip(decoded, rows))


@pytest.fixture(scope="module")
def sanger():
    return json.loads((DATA / "map_points_sanger.json").read_bytes())


def record(i, **fields):
    return {"id": str(1000 + i), "scientific_name": f"Mechanitis sp{i % 7}", "lat": -1.5 + i / 1000, "lng": -78.25, **fields}


EDGE_ROWS = [
    record(0, country="Ecuador", note=None),
    record(1, country=None),
    record(2),
    {"note": "ä — 蝶 🦋", **record(3, country="Perú")},
    record(4, lat=-1.11556667, lng=-77.123456789),
    record(5, lat=-0.0, lng=0.1 + 0.2),
    record(6, observation_date="2020-02-29"),
    record(7, observation_date="2020-02-30"),
    record(8, observation_date="7-Apr-22"),
    record(9, observation_date="1899-12-31T23:59"),
    record(10, observation_date="2020-01-01\n"),
    record(11, observation_date="2020-01-01T24:00"),
    record(12, observation_date=""),
    record(13, id="007", observation_url="https://www.gbif.org/occurrence/007"),
    record(14, id="DORE_12", observation_url="https://www.inaturalist.org/observations/98765"),
    record(15, id="9007199254740993"),
    record(16, id="4294967296", image_url="https://inaturalist-open-data.s3.amazonaws.com/photos/123/medium.jpeg"),
    record(17, id="CAM042412", image_url="https://wsrv.nl/?url=https://drive.google.com/uc?id=aB-c&w=400&output=webp"),
    record(18, observation_url="http://www.snib.mx/snibgeoportal/Ejemplar.php?id=" + "0a" * 16, image_url=None),
    record(19, name_correction={"to": "b", "from": "a", "steps": [1, 2.5, None]}, coordinate_uncertainty=30.0),
    record(20, coordinate_uncertainty=7, flag=True),
    {},
]


@pytest.mark.parametrize("order", ["original", "taxon_morton"])
def test_every_kind_of_value_survives(order):
    # Repeats make common values, so that both the sparse and the dense encodings are used.
    for rows in ([], EDGE_ROWS[:1], EDGE_ROWS, EDGE_ROWS + [record(i, country="Peru", note=None) for i in range(21, 900)]):
        rows = [row for row in rows if row or order == "original"]
        assert same(decode_wbin(encode_rows(rows, order=order)), rows)
        assert same(decode_wbin_gz(encode_wbin_gz(rows, order=order)), rows)


def test_absent_keys_are_not_turned_into_nulls():
    decoded = decode_wbin(encode_rows([record(0, note=None), record(1), record(2, note="x")]))
    assert decoded[0]["note"] is None and "note" not in decoded[1] and decoded[2]["note"] == "x"


def test_missing_coordinates_are_kept():
    rows = [record(0, lat=None), record(1), {"id": "x", "scientific_name": "A b"}, record(3, lat=5)]
    assert same(decode_wbin(encode_rows(rows)), rows)


def test_more_values_than_one_byte_and_two_bytes_can_number():
    for count in (253, 254, 255, 300):
        rows = [{"id": str(i), "name": f"n{i % count}"} for i in range(count * 4)]
        assert same(decode_wbin(encode_rows(rows)), rows)


def test_sanger_records_are_bit_identical_and_in_their_original_order(sanger):
    decoded = decode_wbin_gz(encode_wbin_gz(sanger))
    assert same(decoded, sanger)
    fine = next(row for row in decoded if row["id"] == "CAM042412")
    assert fine["lat"] == -1.11556667 and fine["lat"] != round(fine["lat"] * 1e6) / 1e6
    assert any("ventral_image_url" not in row for row in decoded)
    assert [row["id"] for row in decoded] == [row["id"] for row in sanger]


def test_sorted_storage_gives_back_the_original_order():
    rows = json.loads((DATA / "occurrences" / "haeterini_gbif_other_001.json").read_bytes())
    packed = encode_rows(rows, order="taxon_morton")
    assert same(decode_wbin(packed), rows)
    assert len(gzip_bytes(packed)) < len(gzip_bytes(encode_rows(rows)))


def test_equal_input_gives_equal_bytes(sanger):
    assert encode_wbin_gz(sanger[:500]) == encode_wbin_gz(json.loads(json.dumps(sanger[:500])))


def test_gunzip_accepts_data_a_browser_already_unpacked(sanger):
    raw = encode_rows(sanger[:50])
    assert gunzip_if_needed(gzip_bytes(raw)) == raw == gunzip_if_needed(raw)


def test_damaged_files_are_refused(sanger):
    raw = encode_rows(sanger[:200])
    packed = gzip_bytes(raw)
    flipped = bytearray(raw)
    flipped[-20] ^= 1
    for data in (b"", b"[]", raw[:-4], bytes(flipped), raw[:4] + b"\x02\0" + raw[6:], packed[:-9]):
        with pytest.raises(WbinError):
            decode_wbin_gz(data)


def test_reserved_column_names_are_refused():
    with pytest.raises(ValueError, match="_keys"):
        encode_rows([{"_keys": 1}])


def test_species_level_rule_matches_the_data_pipeline(sanger):
    from scripts.process_data import is_species_level_row
    rows = sanger + EDGE_ROWS + [
        {"scientific_name": name, **extra} for name in ("Aeria sp.", "Aeria elara", "Unknown", "Unknown species", "", None)
        for extra in ({}, {"genus": "NOT_FOUND", "species": "elara"}, {"taxon_rank": "genus"}, {"taxon_rank": "unknown"},
                      {"curation_status": "higher_rank_only"}, {"genus": None}, {"species": "sp."})]
    assert [build_compact_data.is_species_level(row) for row in rows] == [is_species_level_row(row) for row in rows]


def test_field_summary_lists_the_rings_behind_sex_dependent():
    def rows(name, *rings):
        return [record(i, scientific_name=name, mimicry_ring=ring, **(
            {"mimicry_ring_male": sexes[0], "mimicry_ring_female": sexes[1]} if sexes else {}))
            for i, (ring, *sexes) in enumerate(rings)]

    sex = "Sex-dependent"
    first = rows("A male-only", (sex, "Eurimedia", "Unknown")) + rows("B both", (sex, "Libethris", "Agnosia")) + rows(
        "C overlap", ("Mantineus",), (sex, "Mantineus", "Hermias")) + rows(
        "D covered", ("Excelsa",), ("Mamercus",), (sex, "Excelsa", "Mamercus")) + rows(
        "E swapped", (sex, "Ozia", "Doto"), (sex, "Doto", "Ozia")) + rows("F unknown", ("Unknown",), (sex, "Unknown", "NA"))
    # A second file: its sexes, and a primary ring that another file only knows from one sex, are merged.
    second = rows("A male-only", (sex, "Eurimedia", "Hermias")) + rows("B both", ("Agnosia",))
    tally = build_compact_data._tally

    def rings(*files):
        merged = build_compact_data._merge_tallies(tally(file, GBIF) for file in files)
        summary = build_compact_data._summary(merged, "2026-12-25T00:00:00Z")["species"]
        return {row["scientific_name"][0]: (row["mimicry_rings"], row.get("mimicry_rings_by_sex")) for row in summary}

    alone = rings(first)
    assert alone == {
        "A": (["Eurimedia"], {"male": ["Eurimedia"]}),
        "B": (["Agnosia", "Libethris"], {"male": ["Libethris"], "female": ["Agnosia"]}),
        "C": (["Hermias", "Mantineus"], {"female": ["Hermias"]}),
        "D": (["Excelsa", "Mamercus"], None),
        "E": (["Doto", "Ozia"], None),
        "F": ([], None)}
    assert rings(first, second) == {
        **alone,
        "A": (["Eurimedia", "Hermias"], {"male": ["Eurimedia"], "female": ["Hermias"]}),
        "B": (["Agnosia", "Libethris"], {"male": ["Libethris"]})}


def test_topology_shares_borders_and_restores_shapes():
    def square(x):
        return {"properties": {"x": x}, "geometry": {
            "type": "Polygon", "coordinates": [[[x, 0], [x + 1, 0], [x + 1, 0.5], [x + 1, 1], [x, 1], [x, 0.5], [x, 0]]]}}

    topology = build_topology({"squares": [square(0), square(1)]}, scale=0.001)
    assert len(topology["arcs"]) == 3
    for x, feature in enumerate(topology_features(topology, "squares")):
        assert feature["properties"] == {"x": x}
        ring = feature["geometry"]["coordinates"][0]
        assert ring[0] == ring[-1] and {tuple(p) for p in square(x)["geometry"]["coordinates"][0]} <= {tuple(p) for p in ring}


# --- the build, on a small copy of public/ ------------------------------------------------------------------------------

def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def write_small_host_plants(data):
    """The published files of the host plants, cut down to one plant with its three records and its photo."""
    slug = "species_datura_stramonium"
    table, manifest = (load(DATA / "host_plants" / f"host_plant_{name}.json") for name in ("associations", "layers_manifest"))
    rows = [row for row in table["associations"] if row["host_taxon_slug"] == slug]
    write(data / "host_plants" / "host_plant_associations.json", {**table, "associations": rows})
    write(data / "host_plants" / "host_plant_layers_manifest.json", {
        **manifest, "taxa": [taxon for taxon in manifest["taxa"] if taxon["slug"] == slug]})
    write(data / "taxonomy_search_aliases.json", {"aliases": [
        {"old_name": "Mechanitis menapis", "canonical_species": "Mechanitis polymnia"},
        {"old_name": "Mechanitis lysimnia", "canonical_species": "Mechanitis polymnia"}]})
    write(data / "taxonomy_synonyms.json", {"synonyms": [{"accepted": "Mechanitis polymnia", "synonym": "Papilio polymnia"}]})
    write(data / "sdm" / "sdm_metadata.json", {"species": [{"species": "Mechanitis polymnia", "region": "Andes"}]})
    offline, small = DATA / "hostplants_offline", data / "hostplants_offline"
    elevation, thumbs = load(offline / "hostplant_elevation.json"), load(offline / "hostplant_thumbs_manifest.json")
    write(small / "hostplant_elevation.json", elevation)
    write(small / "hostplant_thumbs_manifest.json", {
        **thumbs, "thumbnails": [thumb for thumb in thumbs["thumbnails"] if thumb["slug"] == slug]})
    (small / "thumbs").mkdir()
    shutil.copy(offline / "thumbs" / f"{slug}.webp", small / "thumbs")


SMALL = {"dore_records": 9, "host_records": 3, "plant_photos": 1}


@pytest.fixture(scope="module")
def small_public(tmp_path_factory):
    public = tmp_path_factory.mktemp("site") / "public"
    data = public / "data"
    countries = ("Ecuador", "Peru", "Brazil")
    chunks = []
    for source, stem in ((GBIF, "gbif_other"), (INAT, "inaturalist")):
        for tribe in ("Ithomiini", "Heliconiini", "Haeterini"):
            name = f"{tribe.lower()}_{stem}_001"
            rows = [record(i, id=f"{stem}{tribe}{i}", tribe=tribe, source=source, country=countries[i % 3],
                           genus="Mechanitis", species=f"sp{i % 7}") for i in range(12)]
            write(data / "occurrences" / f"{name}.json", rows)
            chunks.append({"id": name, "tribe": tribe, "source": source, "path": f"occurrences/{name}.json", "count": 12})
    for source, file, tribe in ((SANGER, "map_points_sanger.json", "Danaini"), (DORE, "map_points_dore.json", "Ithomiini")):
        write(data / file, [record(i, id=f"{file}{i}", tribe=tribe, source=source, country=countries[i % 3]) for i in range(9)])
    write(data / "data_manifest.json", {
        "version": 2, "tribes": ["Ithomiini", "Heliconiini", "Haeterini"], "taxa": {}, "generated_at": "2026-12-24T00:00:00Z",
        "image_supplement": "map_points_images.json", "chunks": chunks, "sources": {
            SANGER: {"records": 9, "default": True, "file": "map_points_sanger.json"},
            DORE: {"records": 9, "default": False, "file": "map_points_dore.json"},
            GBIF: {"records": 36, "chunks": [c["id"] for c in chunks if c["source"] == GBIF]},
            INAT: {"records": 36, "chunks": [c["id"] for c in chunks if c["source"] == INAT]}}})
    for name in build_compact_data.LITE_FILES:
        write(public / name, {"name": name})
    write_small_host_plants(data)
    shutil.copy(DATA / "country_boundaries.json", data / "country_boundaries.json")
    (public / "geo").mkdir()
    shutil.copy(ROOT / "public" / "geo" / "countries.json", public / "geo" / "countries.json")
    cells = {"S01_W079": 1, "S06_W080": 1, "N02_W078": 1, "S20_W065": 1, "S30_W050": 1}
    write(data / "host_plants" / "area_cells" / "index.json", {"cells": cells})
    for name in cells:
        write(data / "host_plants" / "area_cells" / f"{name}.json", {"taxa": [name], "rows": []})
    return public


@pytest.fixture(scope="module")
def compact(small_public):
    out = small_public.parent / "compact"
    assert build_compact_data.build(small_public, out, workers=2)
    return out


def load(path):
    return json.loads(path.read_bytes())


def site(public, compact, target):
    """A build folder: public/ without the raw chunks, with the compact files on top."""
    shutil.copytree(public, target, ignore=shutil.ignore_patterns("*_001.json"))
    shutil.copytree(compact, target, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".*"))
    return target


def test_manifest_keeps_what_the_lab_app_reads(small_public, compact):
    before, after = load(small_public / "data" / "data_manifest.json"), load(compact / "data" / "data_manifest.json")
    for key in ("version", "tribes", "taxa", "generated_at", "image_supplement"):
        assert after[key] == before[key]
    assert after["sources"][SANGER]["file"] == "map_points_sanger.json"
    assert after["sources"][DORE]["file"] == "map_points_dore.json"
    assert {chunk["id"] for chunk in after["chunks"]} == check_release.COMPACT_CHUNKS
    assert after["sources"][INAT]["chunks"] == ["ithomiini_inaturalist", "heliconiini_inaturalist", "haeterini_inaturalist"]


def test_regional_packs_leave_out_sanger_records(small_public, compact):
    packs = {pack["id"]: pack for pack in load(compact / "data" / "offline_packs.json")["packs"]}
    for pack_id, countries, count in (("region-ecuador", {"Ecuador"}, 27), ("region-tropical-andes", {"Ecuador", "Peru"}, 54)):
        file = next(file for file in packs[pack_id]["files"] if file["kind"] == "regional-occurrences")
        rows = decode_wbin_gz((compact / file["url"]).read_bytes())
        assert len(rows) == count == file["record_count"] == sum(part["count"] for part in file["record_counts"])
        assert {row["source"] for row in rows} == {GBIF, INAT, DORE}
        assert {row["country"] for row in rows} == countries


def test_regional_plant_cells_cover_the_region(compact):
    def names(region):
        path, = (compact / "data" / "packs").glob(f"area_cells_{region}.*.json.gz")
        cells = json.loads(gunzip_if_needed(path.read_bytes()))
        assert all(cell["taxa"] == [name] for name, cell in cells.items())
        return set(cells)

    # S06 spans 6°S to 5°S, so its northern half is inside; N02 starts where Ecuador's box ends.
    assert names("ecuador") == {"S01_W079", "S06_W080"}
    assert names("tropical_andes") == {"S01_W079", "S06_W080", "N02_W078", "S20_W065"}


def test_basemaps_carry_names_labels_and_grid(compact):
    path, = (compact / "geo").glob("neotropics_relief.*.topojson.gz")
    topology = json.loads(gunzip_if_needed(path.read_bytes()))
    assert set(topology["objects"]) == {"countries", "country_labels", "regions", "graticule"}
    countries = {f["properties"]["name"]: f["properties"] for f in topology_features(topology, "countries")}
    assert countries["Ecuador"]["iso_a2"] == "EC" and countries["Ecuador"]["group"] == "Tropical Andean countries"
    labels = {f["properties"]["name"]: f["geometry"]["coordinates"] for f in topology_features(topology, "country_labels")}
    assert labels["Ecuador"] == pytest.approx([-78.4, -1.4], abs=0.5)
    andes = next(f for f in topology_features(topology, "regions") if f["properties"]["name"] == "Andes")
    assert andes["properties"]["approximate"] is True

    # The world outline is part of the app's own offline files, so the basemap pack does not hold it again.
    packs = {pack["id"]: [file["id"] for file in pack["files"]] for pack in load(compact / "data" / "offline_packs.json")["packs"]}
    assert packs["basemap-neotropics"] == ["neotropics_relief"]
    assert {"americas_offline", "world_offline"} <= set(packs["lite-field"])


def test_unchanged_input_is_not_rebuilt_and_changed_input_leaves_no_old_file(small_public, compact, tmp_path):
    public, out = tmp_path / "public", tmp_path / "out"
    shutil.copytree(small_public, public)
    assert build_compact_data.build(public, out, workers=2)
    names = {path.name for path in out.rglob("*")}
    assert names == {path.name for path in compact.rglob("*")}, "the build is not deterministic"
    assert not build_compact_data.build(public, out)
    os.utime(public / "data" / "map_points_sanger.json")
    assert not build_compact_data.build(public, out), "a new time with the same content is not a change"

    rows = load(public / "data" / "map_points_sanger.json")
    write(public / "data" / "map_points_sanger.json", [{**rows[0], "country": "Chile"}, *rows[1:]])
    assert build_compact_data.build(public, out, workers=2)
    gone = names - {path.name for path in out.rglob("*")}
    assert {name.split(".")[0] for name in gone} == {"sanger", "lite_field_summary"}
    assert sorted(path.name for path in tmp_path.iterdir()) == ["out", "public"]


def test_the_host_plant_guide_is_a_pack_of_its_own(small_public, compact):
    manifest, catalog = load(compact / "data" / "data_manifest.json"), load(compact / "data" / "offline_packs.json")
    pack = next(pack for pack in catalog["packs"] if pack["id"] == "host-plants-guide")
    assert pack["tier"] == "hostplants" and [file["kind"] for file in pack["files"]] == ["hostplant-core", "hostplant-thumbs"]
    guide = manifest["host_plant_guide_pack"]
    assert [f"data/{guide[part]['path']}" for part in ("core", "thumbs")] == [file["url"] for file in pack["files"]]
    assert re.search(r"/hostplant_thumbs\.[0-9a-f]{12}\.himg$", pack["files"][1]["url"])

    core = json.loads(gunzip_if_needed((compact / pack["files"][0]["url"]).read_bytes()))
    rows = load(small_public / "data" / "host_plants" / "host_plant_associations.json")["associations"]
    for row, entry in zip(rows, core["associations"], strict=True):
        for field, value in offline_pack.expand_association(core, entry).items():
            assert (value or None) == (row[field] or None), field
    aliases = {butterfly["name"]: butterfly["aliases"] for butterfly in core["butterflies"]}
    # A name that is itself a butterfly of the guide is not an alias of another one.
    assert aliases["Mechanitis polymnia"] == ["Mechanitis menapis", "Papilio polymnia"]
    [plant] = core["plants"]
    assert plant["photos"] == core["gallery_photo_counts"][plant["slug"]] and plant["elev"]["bands"]

    header, images = offline_pack.read_thumbs((compact / pack["files"][1]["url"]).read_bytes())
    assert images == {plant["slug"]: (small_public / "data/hostplants_offline/thumbs" / f"{plant['slug']}.webp").read_bytes()}
    assert offline_pack.thumb_errors(header["entries"]) == []


def test_a_damaged_or_unlicensed_plant_photo_is_refused(small_public):
    raw = offline_pack.pack_thumbs(small_public)
    for damaged in (b"", b"HIMX" + raw[4:], raw[:-1], raw + b"x"):
        with pytest.raises(ValueError):
            offline_pack.read_thumbs(damaged)
    entries = offline_pack.read_thumbs(raw)[0]["entries"]
    for change in ({"license_code": "CC BY-SA 4.0"}, {"license_url": ""}, {"commercial_safe": None}, {"creator": "unknown"},
                   {"creator": "CAM012345"}, {"source_name": "a@b.test"}):
        assert offline_pack.thumb_errors({slug: {**entry, **change} for slug, entry in entries.items()}), change


def test_every_published_plant_photo_is_licensed_and_in_its_gallery():
    raw = offline_pack.pack_thumbs(ROOT / "public")
    entries = offline_pack.read_thumbs(raw)[0]["entries"]
    assert len(entries) == check_release.PLANT_PHOTOS and offline_pack.thumb_errors(entries) == []
    for slug, entry in entries.items():
        pages = (DATA / "host_plants" / "gallery_taxa" / slug).glob("page_*.json")
        item = next(item for page in pages for item in load(page)["items"] if item["image_url"] == entry["image_url"])
        assert (item["media_license"], item["media_creator"]) == (entry["license_code"], entry["creator"]), slug


def test_a_folder_the_build_did_not_make_is_left_alone(small_public, tmp_path):
    (tmp_path / "mine.txt").write_text("keep")
    with pytest.raises(SystemExit):
        build_compact_data.build(small_public, tmp_path)
    assert (tmp_path / "mine.txt").read_text() == "keep"


def test_without_the_dore_file_only_that_layer_is_missing(small_public, tmp_path):
    shutil.copytree(small_public, tmp_path / "public")
    (tmp_path / "public" / "data" / "map_points_dore.json").unlink()
    build_compact_data.build(tmp_path / "public", tmp_path / "out", workers=2)
    manifest = load(tmp_path / "out" / "data" / "data_manifest.json")
    assert "compact_path" not in manifest["sources"][DORE] and "compact_path" in manifest["sources"][SANGER]


def test_release_check_accepts_a_good_build_and_finds_faults(small_public, compact, tmp_path):
    good = site(small_public, compact, tmp_path / "good")
    manifest = load(good / "data" / "data_manifest.json")
    check_release.validate_compact(good, manifest, **SMALL)
    with pytest.raises(AssertionError):
        check_release.validate_compact(good, manifest)

    def broken(name, change):
        root = site(small_public, compact, tmp_path / name)
        change(root)
        with pytest.raises((AssertionError, FileNotFoundError, WbinError)):
            check_release.validate_compact(root, load(root / "data" / "data_manifest.json"), **SMALL)

    def swap_content(root):
        path, = (root / "data" / "occurrences").glob("haeterini_inaturalist.*")
        path.write_bytes(encode_wbin_gz(decode_wbin_gz(path.read_bytes())[:-1]))

    def change_json(root, name, change):
        content = load(root / "data" / name)
        change(content)
        write(root / "data" / name, content)

    associations = "host_plants/host_plant_associations.json"
    broken("guide_table", lambda root: change_json(
        root, associations, lambda table: table["associations"][0].update(evidence_tier="needs_verification")))
    broken("guide_counts", lambda root: change_json(
        root, "host_plants/host_plant_layers_manifest.json", lambda doc: doc["taxa"][0].update(eligible_photo_count=1)))
    broken("guide_no_core", lambda root: next((root / "data" / "packs").glob("hostplant_guide_core.*")).unlink())
    broken("guide_no_photos", lambda root: next((root / "data" / "packs").glob("hostplant_thumbs.*")).unlink())
    broken("guide_photo", lambda root: next((root / "data" / "hostplants_offline" / "thumbs").iterdir()).write_bytes(b"x"))
    broken("guide_stale", lambda root: (root / "data" / "packs" / "hostplant_thumbs.000000000000.himg").write_bytes(b"HIMG"))
    broken("raw", lambda root: write(root / "data" / "occurrences" / "left_over.json", []))
    broken("content", swap_content)
    broken("missing", lambda root: next((root / "data" / "packs").glob("region_ecuador.*")).unlink())
    broken("stale", lambda root: (root / "data" / "occurrences" / "sanger.000000000000.wbin.gz").write_bytes(b""))
    broken("lab_app", lambda root: (root / "data" / "map_points_dore.json").unlink())


def test_release_check_covers_the_installable_app(tmp_path):
    """The app files a build needs to be installed and to start offline, each fault on its own."""
    data = {"sources": {SANGER: {"default": True, "compact_path": "occurrences/s.wbin.gz"}},
            "lite_field_summary": {"path": "packs/lite.json.gz"},
            "host_plant_guide_pack": {"core": {"path": "packs/guide.json.gz"}},
            "basemaps": {name: {"path": f"geo/{name}.gz"} for name in ("americas_offline", "world_offline")}}
    kept = ["index.html", "manifest.webmanifest", "assets/app.js", *(f"icons/{name}" for name in sorted(check_release.ICONS)),
            "data/data_manifest.json", "data/offline_packs.json", "data/occurrences/s.wbin.gz", "data/packs/lite.json.gz",
            "data/packs/guide.json.gz", "images/mimicry/plate.webp", "geo/americas_offline.gz", "geo/world_offline.gz"]

    def worker(build="0123456789ab", files=kept):
        listed = json.dumps(["./", *(f"./{file}" for file in files)], indent=2)
        return f"const SHELL_CACHE = `${{SHELL_PREFIX}}{build}`\nconst CRITICAL_SHELL_ASSETS = {listed}\nconst BATCH = 8\n"

    def app(name):
        root = tmp_path / name
        for file in kept:
            (root / file).parent.mkdir(parents=True, exist_ok=True)
            (root / file).write_bytes(b"x")
        shutil.copy(ROOT / "public" / "manifest.webmanifest", root)
        shutil.copytree(ROOT / "public" / "icons", root / "icons", dirs_exist_ok=True)
        shutil.copy(ROOT / "index.html", root)
        write(root / "data" / "data_manifest.json", data)
        write(root / "data" / "mimicry_representatives.json", {"rings": {"Phyllis": [
            {"image_url": "images/mimicry/plate.webp"}, {"image_url": "https://example.org/photo.jpg"}]}})
        write(root / "version.json", {"build": "0123456789ab"})
        (root / "sw.js").write_text(worker())
        return root

    check_release.validate_app(app("good"))

    def absolute_start(root):
        manifest = load(root / "manifest.webmanifest")
        write(root / "manifest.webmanifest", {**manifest, "start_url": "/"})

    faults = {
        "no_manifest": lambda root: (root / "manifest.webmanifest").unlink(),
        "absolute_start": absolute_start,
        "no_icon": lambda root: (root / "icons" / "apple-touch-icon.png").unlink(),
        "empty_icon": lambda root: (root / "icons" / "icon-192.png").write_bytes(b""),
        "no_worker": lambda root: (root / "sw.js").unlink(),
        "placeholder": lambda root: (root / "sw.js").write_text(worker("__BUILD_HASH__")),
        "other_build": lambda root: (root / "sw.js").write_text(worker("ba9876543210")),
        "no_version": lambda root: (root / "version.json").unlink(),
        "listed_but_missing": lambda root: (root / "sw.js").write_text(worker(files=[*kept, "assets/gone.js"])),
        "not_listed": lambda root: (root / "sw.js").write_text(worker(files=kept[:-1])),
        "photo_not_listed": lambda root: (root / "sw.js").write_text(worker(files=[f for f in kept if "mimicry/" not in f])),
    }
    for name, change in faults.items():
        root = app(name)
        change(root)
        with pytest.raises((AssertionError, FileNotFoundError)):
            check_release.validate_app(root)
            pytest.fail(f"{name} passed")


def test_the_built_site_passes_the_release_check():
    dist = ROOT / "dist"
    manifest = dist / "data" / "data_manifest.json"
    if not manifest.exists() or "compact_format" not in load(manifest):
        pytest.skip("dist/ is not built")
    check_release.validate(dist)


def test_header_is_the_documented_one():
    raw = encode_rows([record(0)])
    assert raw[:4] == b"WBIN" and wbin_codec.HEADER.size == 32 and int.from_bytes(raw[8:12], "little") == 1
