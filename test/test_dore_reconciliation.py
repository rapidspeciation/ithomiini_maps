"""Checks for the Maps-only Doré aliases and post-curation joins."""

from pathlib import Path

import pandas as pd
import pytest

from scripts import process_data as pipeline
from scripts.curation.corrections import detect_subspecies_typos

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(autouse=True)
def lookup(monkeypatch):
    monkeypatch.setattr(pipeline, "MIMICRY_LOOKUP", {})
    monkeypatch.setattr(pipeline, "MIMICRY_PROVENANCE", {})


def build(*rows):
    pipeline.build_mimicry_lookup(pd.DataFrame(
        rows, columns=["Genus", "Species", "Sub.species", "M.mimicry", "F.mimicry"]
    ))


def test_workbook_crosswalk_is_exact_and_preserves_source():
    pipeline.build_mimicry_lookup(pipeline.load_mimicry_classification_df())
    for species, epithets in {
        "annette": ["annette", "championi", "moschion"],
        "andromica": ["andromica", "andania", "lyra", "dromica"],
    }.items():
        for ssp in epithets:
            result = pipeline.lookup_mimicry_assignment(f"Greta {species}", ssp)
            assert result["mimicry_ring"] == "Agnosia"
            assert result["assignment_level"] == "exact_subspecies_crosswalk"
            assert result["source_taxon"] == f"Genus2 {species} {ssp}"
    for ssp in [None, "dania", "n. ssp. [1]", "trifenestra", "championi"]:
        assert pipeline.lookup_mimicry("Greta andromica", ssp) == ("Unknown", "Unknown")
    # C5: TICIDAM normalized to Ticida-M across Zenodo 5777463 lookup
    assert pipeline.lookup_mimicry_assignment("Episcada ticidella", "ticidella")["mimicry_ring"] == "Ticida-M"
    # Monotypic species resolve directly while polymorphic species with a NaN subspecies row stay Unknown
    assert pipeline.lookup_mimicry_assignment("Epityches eupompe", None)["mimicry_ring"] == "Eurimedia"
    assert pipeline.lookup_mimicry_assignment("Epityches eupompe", None)["assignment_level"] == "species_direct"
    assert pipeline.lookup_mimicry("Mechanitis menapis", None) == ("Unknown", "Unknown")
    # Ithomia cleora has unanimous male Mantineus and polymorphic female (Hermias/Mantineus -> Unknown)
    assert pipeline.lookup_mimicry("Ithomia cleora", None) == ("Mantineus", "Unknown")
    assert pipeline.lookup_mimicry_assignment("Ithomia cleora", None, "male")["mimicry_ring"] == "Mantineus"
    assert pipeline.lookup_mimicry_assignment("Ithomia cleora", None, None)["mimicry_ring"] == "Sex-dependent"


def test_conflicting_aliases_are_skipped_and_direct_matches_win():
    build(
        ("Genus2", "annette", "annette", "Red", "Red"),
        ("Genus2", "annette", "annette", "Blue", "Blue"),
        ("Genus2", "annette", "moschion", "Red", "Blue"),
        ("Genus2", "andromica", "lyra", "Red", "Red"),
        ("Greta", "andromica", "lyra", "Green", "Green"),
        ("Genus2", "other", "lyra", "Red", "Red"),
    )
    assert pipeline.lookup_mimicry("Greta annette", "annette") == ("Unknown", "Unknown")
    assert pipeline.lookup_mimicry("Greta annette", "moschion") == ("Unknown", "Unknown")
    assert pipeline.lookup_mimicry("Greta other", "lyra") == ("Unknown", "Unknown")
    assert pipeline.lookup_mimicry("Greta andromica", "lyra") == ("Green", "Green")


def test_valid_rare_dromica_is_preserved_and_restored():
    build(("Genus2", "andromica", "dromica", "Agnosia", "Agnosia"))
    original = dict(scientific_name="Greta andromica", subspecies="dromica")
    abundant = dict(original, subspecies="andromica")
    assert not detect_subspecies_typos([original] + [abundant] * 10)

    row = dict(abundant, subspecies_original="dromica", curation_basis="Typo Detection",
               mimicry_ring="Unknown")
    assert pipeline.reconcile_map_record(row)
    assert row["subspecies"] == "dromica"
    assert row["subspecies_before_reconciliation"] == "andromica"
    assert row["mimicry_source_taxon"] == "Genus2 andromica dromica"
    assert not pipeline.reconcile_map_record(row)


def test_post_curation_repair_requires_exact_consistent_source():
    build(("Thyridia", "psidii", "melantho", "Excelsa", "Excelsa"))
    row = dict(scientific_name="Thyridia psidii", genus="Thyridia", species="psidii",
               subspecies="melantho", curation_status="synonym_resolved",
               scientific_name_original="Thyridia melantho", mimicry_ring="Unknown")
    for change in [dict(scientific_name_original="Thyridia aedesia"),
                   dict(curation_status="unresolved"), dict(taxon_rank="GENUS"),
                   dict(subspecies=None), dict(mimicry_ring="Other")]:
        assert not pipeline.reconcile_map_record({**row, **change})
    assert pipeline.reconcile_map_record(row)
    assert row["mimicry_ring"] == "Excelsa"
    assert row["mimicry_source_taxon"] == "Thyridia psidii melantho"
    assert row["mimicry_assignment_level"] == "exact_subspecies_post_curation"


def test_post_curation_spelling_keeps_original():
    build(("Ithomia", "salapia", "aquinia", "Eurimedia", "Eurimedia"))
    row = dict(scientific_name="Ithomia salapia", subspecies="aquinia",
               subspecies_original="aquina", curation_basis="Typo Detection",
               curated_name="Ithomia salapia aquina", mimicry_ring="Unknown")
    assert pipeline.reconcile_map_record(row)
    assert row["mimicry_ring"] == "Eurimedia"
    assert row["curated_name"] == "Ithomia salapia aquinia"
    assert row["subspecies_original"] == "aquina"


def test_legacy_genus_author_is_not_an_epithet():
    row = dict(scientific_name="Epityches d'Almeida, 1938", genus="Epityches",
               species="d'Almeida,", curation_status="higher_rank_only")
    assert pipeline.reconcile_map_record(row)
    assert row["scientific_name_original"] == "Epityches d'Almeida, 1938"
    assert row["scientific_name"] == "Epityches sp."
    assert row["taxon_rank"] == "GENUS"
    assert not pipeline.is_species_level_row(row)
    assert not pipeline.reconcile_map_record(row)


def test_c1_display_rule_mimicry_recovers_unknown_and_fixes_pre_rename_fallback():
    pipeline.build_mimicry_lookup(pipeline.load_mimicry_classification_df())
    rules = pipeline.load_display_name_rules(ROOT / "public" / "data" / "taxonomy_name_corrections.json")

    rec_fix = {
        "tribe": "Ithomiini", "source": "GBIF (Other Institutions)",
        "scientific_name": "Ithomia lagusa", "genus": "Ithomia", "species": "lagusa",
        "subspecies": "hymettia", "taxon_rank": "SUBSPECIES", "sex": None,
        "mimicry_ring": "Dilucida", "mimicry_assignment_level": "species_unambiguous_subspecies",
    }
    assert pipeline.apply_display_rule_mimicry(rec_fix, rules) is True
    assert rec_fix["mimicry_ring"] == "Banjana-M"
    assert rec_fix["mimicry_assignment_level"] == "exact_subspecies"
    # Stored source name stays untouched
    assert rec_fix["scientific_name"] == "Ithomia lagusa"

    rec_fix2 = {
        "tribe": "Ithomiini", "source": "iNaturalist",
        "scientific_name": "Napeogenes stella", "genus": "Napeogenes", "species": "stella",
        "subspecies": "duessa", "taxon_rank": "SUBSPECIES", "sex": None,
        "mimicry_ring": "Hermias", "mimicry_assignment_level": "species_unambiguous_subspecies",
    }
    assert pipeline.apply_display_rule_mimicry(rec_fix2, rules) is True
    assert rec_fix2["mimicry_ring"] == "Duessa"
    assert rec_fix2["mimicry_assignment_level"] == "exact_subspecies"


def test_zenodo_fetcher_fails_closed_on_tampered_archive(tmp_path):
    from scripts import fetch_dore_public_zenodo as fetcher

    bad_zip = tmp_path / "Ithomiini_grid_cell_records.zip"
    bad_zip.write_bytes(b"corrupted")
    with pytest.raises(ValueError, match="size mismatch"):
        fetcher.verify_zip(bad_zip, fetcher.ZENODO_SOURCES["grid_cell_records"])


def test_unlisted_subspecies_congener_conflict_returns_unknown_and_nonconflict_is_propagated():
    pipeline.build_mimicry_lookup(pipeline.load_mimicry_classification_df())
    for sci, ssp in [
        ("Pteronymia teresita", "thabena"),
        ("Melinaea ethra", "parallelis"),
        ("Melinaea ethra", "kayei"),
        ("Melinaea ethra", "mnemopsis"),
        ("Napeogenes aethra", "otaxes"),
        ("Napeogenes aethra", "deucalion"),
        ("Godyris nepos", "hewitsoni"),
    ]:
        res = pipeline.lookup_mimicry_assignment(sci, ssp)
        assert res["mimicry_ring"] == "Unknown", (sci, ssp, res)
        assert res["assignment_level"] == "unassigned"

    # Non-conflicting unlisted subspecies uses propagated confidence (never exact),
    # while species-only lookup on a monotypic species retains exact confidence.
    direct = pipeline.lookup_mimicry_assignment("Ithomia patilla", None)
    assert direct["mimicry_ring"] == "Lerida"
    assert direct["assignment_level"] == "species_direct"
    assert direct["confidence"] == "exact"

    unlisted = pipeline.lookup_mimicry_assignment("Ithomia patilla", "patilla")
    assert unlisted["mimicry_ring"] == "Lerida"
    assert unlisted["confidence"] == "propagated_unambiguous"


def test_c1_retains_prior_synonym_ring_when_display_target_absent():
    pipeline.build_mimicry_lookup(pipeline.load_mimicry_classification_df())
    rules = pipeline.load_display_name_rules(ROOT / "public" / "data" / "taxonomy_name_corrections.json")
    assert rules.get("Placidina euryanassa") == "Pagyris euryanassa"

    rec = {
        "tribe": "Ithomiini", "source": "iNaturalist",
        "scientific_name": "Placidina euryanassa", "genus": "Placidina", "species": "euryanassa",
        "subspecies": None, "taxon_rank": "SPECIES", "sex": None,
        "mimicry_ring": "Lysimnia", "mimicry_assignment_level": "species_direct",
        "mimicry_assignment_confidence": "exact", "mimicry_source_taxon": "Placidina euryanassa",
    }
    assert pipeline.apply_display_rule_mimicry(rec, rules) is False
    assert rec["mimicry_ring"] == "Lysimnia"


def test_zenodo_fetcher_tampered_xlsx_corrupt_zip_self_heal_and_retries(tmp_path, monkeypatch):
    import shutil
    from scripts import fetch_dore_public_zenodo as fetcher

    real_cache = ROOT / ".cache" / "dore_public"
    for spec in fetcher.ZENODO_SOURCES.values():
        shutil.copy2(real_cache / spec["zip_name"], tmp_path / spec["zip_name"])

    # Normal extraction succeeds and verifies extracted XLSX digests
    receipt = fetcher.fetch_and_extract(tmp_path, verify_only=False)
    assert all(r["xlsx_verified"] for r in receipt.values())

    # Tampered extracted workbook fails closed under --verify-only
    grid_xlsx = Path(receipt["grid_cell_records"]["xlsx_path"])
    grid_xlsx.write_bytes(b"tampered workbook bytes")
    with pytest.raises(ValueError, match="size mismatch"):
        fetcher.fetch_and_extract(tmp_path, verify_only=True)

    # Normal run atomically re-extracts from the verified ZIP to repair the tampered workbook
    repaired = fetcher.fetch_and_extract(tmp_path, verify_only=False)
    assert repaired["grid_cell_records"]["xlsx_verified"] is True

    # Corrupt cached ZIP fails closed under --verify-only
    grid_zip = tmp_path / fetcher.ZENODO_SOURCES["grid_cell_records"]["zip_name"]
    valid_zip_bytes = (real_cache / fetcher.ZENODO_SOURCES["grid_cell_records"]["zip_name"]).read_bytes()
    grid_zip.write_bytes(b"corrupt zip")
    with pytest.raises(ValueError, match="size mismatch"):
        fetcher.fetch_and_extract(tmp_path, verify_only=True)

    # Normal run self-heals a corrupt cached ZIP once (and retries transient 503 before succeeding)
    attempts = []

    class FakeResp:
        def __init__(self, status_code, content=b""):
            self.status_code = status_code
            self.content = content

        def raise_for_status(self):
            if self.status_code >= 400:
                raise fetcher.requests.HTTPError(f"HTTP {self.status_code}")

    def fake_get(url, timeout=60):
        attempts.append(url)
        if len(attempts) == 1:
            return FakeResp(503)
        return FakeResp(200, valid_zip_bytes)

    monkeypatch.setattr(fetcher.requests, "get", fake_get)
    monkeypatch.setattr(fetcher.time, "sleep", lambda _: None)
    healed = fetcher.fetch_and_extract(tmp_path, verify_only=False)
    assert len(attempts) == 2
    assert healed["grid_cell_records"]["zip_verified"] is True


def test_build_dore_public_layer_parity_and_fail_loud(tmp_path):
    import json

    # Fail-loud on missing, malformed, or incomplete curation decisions table
    with pytest.raises(FileNotFoundError):
        pipeline.build_dore_public_layer(
            output_path=tmp_path / "dore.json",
            decisions_path=tmp_path / "missing.json",
        )
    bad_json = tmp_path / "bad.json"
    bad_json.write_text("{not json", encoding="utf-8")
    with pytest.raises(ValueError, match="Malformed JSON"):
        pipeline.build_dore_public_layer(output_path=tmp_path / "dore.json", decisions_path=bad_json)
    incomplete = tmp_path / "incomplete.json"
    incomplete.write_text(json.dumps({"decisions": {"Aeria elara": {}}}), encoding="utf-8")
    with pytest.raises(ValueError, match="Unreviewed Doré taxa"):
        pipeline.build_dore_public_layer(output_path=tmp_path / "dore.json", decisions_path=incomplete)

    # Parity check against published public/data/map_points_dore.json
    built_path = pipeline.build_dore_public_layer(output_path=tmp_path / "built_dore.json")
    built = json.loads(built_path.read_text(encoding="utf-8"))
    published = json.loads((ROOT / "public" / "data" / "map_points_dore.json").read_text(encoding="utf-8"))
    assert len(built) == len(published) == pipeline.EXPECTED_DORE_RECORDS
    fields = (
        "id", "scientific_name", "scientific_name_original", "curation_status",
        "curation_basis", "curated_name", "country", "mimicry_ring",
        "mimicry_ring_male", "mimicry_ring_female", "spatial_check",
    )
    for b_row, p_row in zip(built, published):
        assert tuple(b_row.get(k) for k in fields) == tuple(p_row.get(k) for k in fields)
        assert b_row["spatial_check"] == pipeline.DORE_SPATIAL_CHECK
