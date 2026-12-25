"""Heliconiini mimicry rings from Pérochon et al. (2025), Zenodo 17236958."""
import hashlib
import io
import json
import zipfile

import pandas as pd
import pytest

from scripts import apply_perochon_mimicry as apply_script
from scripts import fetch_perochon_public_zenodo as fetcher
from scripts import process_data as pipeline
from scripts.curation import output

SHARED_RINGS = {
    "Dercyllidas", "Eurimedia", "Excelsa", "Hermias", "Humboldt", "Lysimnia",
    "Maelus", "Mamercus", "Mothone", "Orestes", "Pavonii",
}
HELICONIINI_ONLY_RINGS = {
    "Amalfreda", "Charithonia", "Chestertonii", "Chioneus", "Cordula", "Cretacea", "Cydnides",
    "Cyrbia", "Dido", "Hermathena", "Heurippa", "Hydara", "Iulia", "Leuce", "Longarena", "Lybia",
    "Notabilis", "Pachinus", "Pavana", "Phyllis", "Ricini", "Salvinii", "Telesiphe", "Thelxiope",
    "Vanillae", "Wallacei", "Xenoclea",
}


@pytest.fixture(scope="module")
def perochon_df():
    return pipeline.load_perochon_classification_df()


@pytest.fixture(scope="module")
def dore_df():
    return pipeline.load_mimicry_classification_df()


@pytest.fixture
def merged(dore_df, perochon_df):
    """Doré + Pérochon lookup; returns copies of the Doré-only tables."""
    pipeline.build_mimicry_lookup(dore_df)
    before = (dict(pipeline.MIMICRY_LOOKUP), dict(pipeline.MIMICRY_PROVENANCE),
              {key: dict(value) for key, value in pipeline.GENUS_SUBSPECIES_RINGS.items()})
    pipeline.merge_perochon_mimicry_lookup(perochon_df)
    yield before
    pipeline.build_mimicry_lookup(dore_df)


def ring(name, subspecies=None, sex=None):
    return pipeline.lookup_mimicry_assignment(name, subspecies, sex)["mimicry_ring"]


def record(name, subspecies=None, tribe="Heliconiini", **extra):
    genus, species = name.split()
    return {"id": "1", "tribe": tribe, "source": "iNaturalist", "scientific_name": name,
            "genus": genus, "species": species, "subspecies": subspecies, "taxon_rank": "SPECIES",
            "sex": None, "lat": -1.0, "lng": -77.0, **apply_script.UNASSIGNED, **extra}


# ── Fetcher ──────────────────────────────────────────────────────────────────

@pytest.fixture
def fake_archive(monkeypatch):
    """Pin a small archive and serve it through `requests.get`."""
    workbook = b"workbook bytes"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("book.xlsx", workbook)
    payload = buffer.getvalue()
    spec = {**fetcher.ZENODO_SOURCES["heliconiini_classification"],
            "zip_name": "book.zip", "xlsx_member": "book.xlsx", "expected_bytes": len(payload),
            "expected_md5": hashlib.md5(payload).hexdigest(),
            "expected_sha256": hashlib.sha256(payload).hexdigest(),
            "expected_xlsx_bytes": len(workbook),
            "expected_xlsx_sha256": hashlib.sha256(workbook).hexdigest()}
    monkeypatch.setattr(fetcher, "ZENODO_SOURCES", {"heliconiini_classification": spec})
    served = {"payload": payload, "calls": 0}

    class Response:
        status_code = 200

        def raise_for_status(self):
            pass

        @property
        def content(self):
            return served["payload"]

    def get(url, timeout):
        assert url == spec["url"]
        served["calls"] += 1
        return Response()

    monkeypatch.setattr(fetcher.zenodo.requests, "get", get)
    return served, spec


def test_fetch_verifies_and_reuses_the_cache(fake_archive, tmp_path):
    served, _ = fake_archive
    path = fetcher.ensure_perochon_public_data(tmp_path)
    assert path.read_bytes() == b"workbook bytes"
    fetcher.ensure_perochon_public_data(tmp_path)
    assert served["calls"] == 1


def test_fetch_rejects_wrong_bytes_and_leaves_no_file(fake_archive, tmp_path):
    served, _ = fake_archive
    served["payload"] = served["payload"] + b"x"
    with pytest.raises(ValueError, match="size mismatch"):
        fetcher.fetch_and_extract(tmp_path)
    assert not [p for p in tmp_path.rglob("*") if p.is_file()]


@pytest.mark.parametrize("field,message", [
    ("expected_md5", "MD5 mismatch"),
    ("expected_sha256", "SHA-256 mismatch"),
    ("expected_xlsx_bytes", "size mismatch"),
    ("expected_xlsx_sha256", "SHA-256 mismatch"),
])
def test_fetch_rejects_every_pinned_digest(fake_archive, tmp_path, field, message):
    _, spec = fake_archive
    spec[field] = 1 if field.endswith("bytes") else "0" * 64
    with pytest.raises(ValueError, match=message):
        fetcher.fetch_and_extract(tmp_path)
    assert not list(tmp_path.rglob("*.xlsx")) and not list(tmp_path.rglob("*.tmp"))


def test_corrupt_cache_heals_once_but_never_under_verify_only(fake_archive, tmp_path):
    served, _ = fake_archive
    fetcher.fetch_and_extract(tmp_path)
    cached = tmp_path / "book.zip"
    cached.write_bytes(b"corrupt")
    with pytest.raises(ValueError):
        fetcher.fetch_and_extract(tmp_path, verify_only=True)
    assert cached.read_bytes() == b"corrupt" and served["calls"] == 1
    fetcher.fetch_and_extract(tmp_path)
    assert cached.read_bytes() == served["payload"] and served["calls"] == 2


def test_verify_only_needs_an_existing_archive(fake_archive, tmp_path):
    with pytest.raises(FileNotFoundError):
        fetcher.fetch_and_extract(tmp_path, verify_only=True)
    assert fake_archive[0]["calls"] == 0


def test_cache_dir_override(monkeypatch, tmp_path):
    monkeypatch.setenv("PEROCHON_PUBLIC_CACHE_DIR", str(tmp_path / "env"))
    assert fetcher.resolve_cache_dir() == tmp_path / "env"
    assert fetcher.resolve_cache_dir(tmp_path) == tmp_path
    monkeypatch.delenv("PEROCHON_PUBLIC_CACHE_DIR")
    assert fetcher.resolve_cache_dir() == fetcher.DEFAULT_CACHE_DIR


# ── Workbook parsing ─────────────────────────────────────────────────────────

def test_all_rows_parse_into_38_rings(perochon_df):
    assert len(perochon_df) == fetcher.EXPECTED_PEROCHON_TAXA == 441
    decisions = pipeline.load_perochon_decisions()
    lookup, provenance = pipeline.build_heliconiini_mimicry_lookup(perochon_df, decisions)
    assert lookup.keys() == provenance.keys()
    rings = {r for pair in lookup.values() for r in pair} - {"Unknown"}
    assert rings == SHARED_RINGS | HELICONIINI_ONLY_RINGS
    sources = {entry["source_taxon"] for entry in provenance.values()}
    trinomials = {" ".join(t.split()) for t in perochon_df["Taxon_name"] if len(t.split()) > 2}
    assert trinomials <= sources


def test_workbook_quirks(merged, perochon_df):
    assert "Dione\xa0juno\xa0suffumata" in set(perochon_df["Taxon_name"])
    assert ring("Dione juno", "suffumata") == "Vanillae"
    assert "Podotrica" in set(perochon_df["Genus"])
    assert ring("Podotricha judith", "mellosa") == "Dercyllidas"
    # A record under the workbook's misspelled genus name has no entry of its own.
    assert not any(key[0].startswith(("podotrica ", "agraulis ")) for key in pipeline.MIMICRY_LOOKUP)
    vanillae = pipeline.lookup_mimicry_assignment("Dione vanillae", "maculosa")
    assert vanillae["mimicry_ring"] == "Vanillae"
    assert vanillae["assignment_level"] == "exact_subspecies_crosswalk"
    assert vanillae["source_taxon"] == "Agraulis vanillae maculosa"


def test_unexpected_genus_duplicate_or_overlap_raises(perochon_df, merged):
    def table(*rows):
        return pd.DataFrame(rows, columns=["Taxon_name", "PHENOTYPIC_GROUP"])

    empty = {"genus_crosswalk": {}, "sex_rules": [], "crosswalk": []}
    with pytest.raises(ValueError, match="Unexpected"):
        pipeline.build_heliconiini_mimicry_lookup(table(("Euptoieta hegesia hegesia", "IULIA")), empty)
    row = ("Dryas iulia iulia", "IULIA")
    with pytest.raises(ValueError, match="Duplicate"):
        pipeline.build_heliconiini_mimicry_lookup(table(row, row), empty)
    with pytest.raises(ValueError, match="already in the lookup"):
        pipeline.merge_perochon_mimicry_lookup(perochon_df)


# ── Merge with Doré ──────────────────────────────────────────────────────────

def test_dore_entries_are_untouched(merged):
    lookup, provenance, genus_index = merged
    assert {k: pipeline.MIMICRY_LOOKUP[k] for k in lookup} == lookup
    assert {k: pipeline.MIMICRY_PROVENANCE[k] for k in provenance} == provenance
    assert {k: pipeline.GENUS_SUBSPECIES_RINGS[k] for k in genus_index} == genus_index
    added = pipeline.MIMICRY_LOOKUP.keys() - lookup.keys()
    assert {name.split()[0].capitalize() for name, _ in added} == pipeline.HELICONIINI_SS_GENERA


def test_ring_tribes_71(merged):
    tribes = pipeline.ring_tribes()
    assert {r for r, t in tribes.items() if t == ["Heliconiini", "Ithomiini"]} == SHARED_RINGS
    assert {r for r, t in tribes.items() if t == ["Heliconiini"]} == HELICONIINI_ONLY_RINGS
    assert apply_script.ring_tribe_counts(tribes) == {
        "total": 71, "Heliconiini": 27, "Heliconiini+Ithomiini": 11, "Ithomiini": 33,
    }


# ── Reviewed decisions ───────────────────────────────────────────────────────

def test_crosswalk_entries_resolve(merged):
    entries = pipeline.load_perochon_decisions()["crosswalk"]
    assert len({entry["atlas_name"] for entry in entries}) == len(entries)
    for entry in entries:
        assert entry["justification"] and entry["reference"] and entry["basis"]
        genus, species, *rest = entry["atlas_name"].split()
        got = pipeline.lookup_mimicry_assignment(f"{genus} {species}", " ".join(rest) or None)
        assert (got["mimicry_ring"], got["source_taxon"]) == (entry["ring"], entry["perochon_taxon"])


def test_stage0_crosswalks(merged):
    assert ring("Heliconius erato", "petiverana") == "Phyllis"
    assert ring("Dione juno", "huascama") == ring("Dione juno", "huascuma") == "Vanillae"
    assert ring("Heliconius sapho", "hewitsoni") == ring("Heliconius hewitsoni") == "Pachinus"
    assert ring("Heliconius cydno", "pachinus") == ring("Heliconius pachinus") == "Pachinus"
    assert ring("Eueides olympia") == ring("Eueides lybia", "olympia") == "Lybia"


def test_reviewed_unassigned_names_stay_unknown(merged):
    for entry in pipeline.load_perochon_decisions()["reviewed_unassigned"]:
        genus, species, *rest = entry["atlas_name"].split()
        assert ring(f"{genus} {species}", " ".join(rest) or None) == "Unknown", entry["atlas_name"]


def test_wrong_crosswalk_ring_raises(perochon_df):
    decisions = pipeline.load_perochon_decisions()
    decisions["crosswalk"][0]["ring"] = "Hydara"
    with pytest.raises(ValueError, match="disagrees with the workbook"):
        pipeline.build_heliconiini_mimicry_lookup(perochon_df, decisions)


@pytest.mark.parametrize("name", [
    "Heliconius erato", "Heliconius melpomene", "Heliconius numata", "Heliconius sara",
    "Heliconius doris", "Dione juno", "Eueides isabella",
])
def test_polymorphic_species_without_subspecies_stays_unknown(merged, name):
    assert ring(name) == "Unknown"
    assert ring(name, "notasubspecies") == "Unknown"


@pytest.mark.parametrize("name,expected", [
    ("Dione vanillae", "Vanillae"), ("Dryas iulia", "Iulia"), ("Dryadula phaetusa", "Iulia"),
    ("Heliconius charithonia", "Charithonia"), ("Philaethria dido", "Dido"),
])
def test_single_ring_species_resolve_without_subspecies(merged, name, expected):
    rec = record(name)
    assert pipeline.assign_post_curation_mimicry(rec) is True
    assert rec["mimicry_ring"] == expected


def test_unlisted_epithet_of_another_ring_is_not_propagated(merged):
    # H. peruvianus (Pavonii) is a species of its own in the workbook.
    assert ring("Heliconius charithonia", "peruvianus") == "Unknown"


def test_nattereri_sexes(merged):
    male, female, unsexed = (record("Heliconius nattereri", sex=s) for s in ("male", "female", None))
    assert pipeline.assign_post_curation_mimicry(male) is True
    assert male["mimicry_ring"] == "Eurimedia" and "mimicry_ring_male" not in male
    assert pipeline.assign_post_curation_mimicry(female) is False
    assert female["mimicry_ring"] == "Unknown"
    assert pipeline.assign_post_curation_mimicry(unsexed) is True
    assert unsexed["mimicry_ring"] == "Sex-dependent"
    assert (unsexed["mimicry_ring_male"], unsexed["mimicry_ring_female"]) == ("Eurimedia", "Unknown")


# ── Record scope ─────────────────────────────────────────────────────────────

@pytest.mark.parametrize("name,tribe", [
    ("Euptoieta hegesia", "Heliconiini"), ("Yramea cytheris", "Heliconiini"),
    ("Speyeria nokomis", "Heliconiini"), ("Argynnis paphia", "Heliconiini"),
    ("Issoria lathonia", "Heliconiini"), ("Brenthis ino", "Heliconiini"),
    ("Cithaerias pireta", "Haeterini"), ("Pierella luna", "Haeterini"),
])
def test_argynnina_and_haeterini_stay_unknown(merged, name, tribe):
    # Even an original name that has a ring must not leak through the pre-rename fallback.
    rec = record(name, tribe=tribe, scientific_name_original="Dryas iulia")
    before = dict(rec)
    assert pipeline.assign_post_curation_mimicry(rec) is False
    assert pipeline.apply_display_rule_mimicry(rec, {name: "Dryas iulia"}) is False
    assert pipeline.get_mimicry_for_row(rec) == "Unknown"
    assert rec == before


def test_excluded_recorded_name_stays_unknown(merged):
    # synonym_map.csv curates H. peruana to H. numata aristiona, but its records show H. peruvianus.
    curated = record("Heliconius numata", "aristiona")
    wrong = record("Heliconius numata", "aristiona", scientific_name_original="Heliconius peruana",
                   mimicry_ring="Mothone", mimicry_assignment_level="exact_subspecies",
                   mimicry_assignment_confidence="exact",
                   mimicry_source_taxon="Heliconius numata aristiona")
    assert pipeline.assign_post_curation_mimicry(curated) is True
    assert curated["mimicry_ring"] == "Mothone"
    assert pipeline.assign_post_curation_mimicry(dict(wrong)) is False
    assert pipeline.get_mimicry_for_row(wrong) == "Unknown"
    rules = {"Heliconius numata aristiona": "Heliconius numata aristiona"}
    assert pipeline.apply_display_rule_mimicry(dict(wrong), rules) is False
    apply_script.assign_rings([wrong])
    assert wrong == record("Heliconius numata", "aristiona",
                           scientific_name_original="Heliconius peruana", **apply_script.UNASSIGNED)


def test_ring_counts_cover_every_ring_and_all_sources(merged):
    rows = {"iNaturalist": [record("Dryas iulia", mimicry_ring="Iulia"), record("Dryas iulia")],
            "Doré": [record("Mechanitis polymnia", tribe="Ithomiini", mimicry_ring="Hermias")]}
    counts = output.ring_record_counts(rows, pipeline.ring_tribes())
    assert len(counts) == 72 and list(counts) == sorted(counts)  # 71 rings and Sex-dependent
    assert {ring: n for ring, n in counts.items() if n} == {"Hermias": 1, "Iulia": 1}


def test_genus_level_heliconiini_stay_unknown(merged):
    rec = record("Dryas sp.", taxon_rank="GENUS")
    assert pipeline.assign_post_curation_mimicry(rec) is False


def test_display_rule_and_row_lookup_cover_heliconiini(merged):
    rec = record("Heliconius sapho", "hewitsoni")
    rules = {"Heliconius sapho hewitsoni": "Heliconius hewitsoni"}
    assert pipeline.apply_display_rule_mimicry(rec, rules) is True
    assert rec["mimicry_ring"] == "Pachinus" and rec["scientific_name"] == "Heliconius sapho"
    assert pipeline.get_mimicry_for_row(record("Dryas iulia")) == "Iulia"


def test_dore_only_lookup_leaves_heliconiini_unknown(dore_df):
    pipeline.build_mimicry_lookup(dore_df)
    assert pipeline.get_mimicry_for_row(record("Dryas iulia")) == "Unknown"
    assert set(map(tuple, pipeline.ring_tribes().values())) == {("Ithomiini",)}


def test_apply_changes_only_mimicry_fields_and_is_idempotent(merged):
    rows = [record("Heliconius erato", "petiverana"), record("Heliconius erato"),
            record("Euptoieta hegesia"), record("Mechanitis polymnia", tribe="Ithomiini")]
    before = json.loads(json.dumps(rows))
    apply_script.assign_rings(rows)
    once = json.loads(json.dumps(rows))
    apply_script.assign_rings(rows)
    assert rows == once
    assert [row["mimicry_ring"] for row in rows] == ["Phyllis", "Unknown", "Unknown", "Unknown"]
    for old, new in zip(before, rows):
        assert {k: v for k, v in old.items() if not k.startswith("mimicry_")} == \
            {k: v for k, v in new.items() if not k.startswith("mimicry_")}


def test_apply_clears_a_ring_that_no_longer_resolves(merged):
    rec = record("Heliconius erato", mimicry_ring="Sex-dependent",
                 mimicry_ring_male="Phyllis", mimicry_ring_female="Unknown")
    apply_script.assign_rings([rec])
    assert rec == record("Heliconius erato")


def test_published_manifest_ring_tribes_match_the_tables(merged):
    manifest = json.loads(output.MANIFEST_FILE.read_text(encoding="utf-8"))
    assert manifest["ring_tribes"] == pipeline.ring_tribes()


def test_image_supplement_keeps_a_photo_per_tribe_of_a_shared_ring(tmp_path, monkeypatch):
    monkeypatch.setattr(output, "IMAGE_SUPPLEMENT_FILE", tmp_path / "images.json")
    photo = {"image_url": "https://example.org/a.jpg"}
    heliconius = record("Heliconius hecale", "felix", mimicry_ring="Hermias", **photo)
    tithorea = record("Tithorea harmonia", "hermias", tribe="Ithomiini", mimicry_ring="Hermias",
                      **photo)
    sanger = record("Heliconius ismenius", "ismenius", mimicry_ring="Hermias", **photo)
    sanger["source"] = "Sanger Institute"
    rows = [heliconius, tithorea, sanger]
    output._write_image_supplement(rows, {"Sanger Institute": [sanger], "iNaturalist": rows[:2]})
    kept = json.loads((tmp_path / "images.json").read_text(encoding="utf-8"))
    assert [row["scientific_name"] for row in kept] == ["Tithorea harmonia"]
