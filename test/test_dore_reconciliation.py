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
        ("Pteronymia oneida", "asopo"),
        ("Melinaea ethra", "parallelis"),
        ("Melinaea ethra", "kayei"),
        ("Melinaea ethra", "mnemopsis"),
        ("Melinaea ethra", "scylax"),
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
    rules = {"Placidina euryanassa": "Nonexistentus absentus"}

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


def test_dore_decisions_schema_validation_fails_closed(tmp_path):
    import json

    with pytest.raises(FileNotFoundError):
        pipeline.load_dore_curation_decisions(tmp_path / "missing.json")

    bad_json = tmp_path / "bad.json"
    bad_json.write_text("{not json", encoding="utf-8")
    with pytest.raises(ValueError, match="Malformed JSON"):
        pipeline.load_dore_curation_decisions(bad_json)

    # Valid JSON, malformed entry: curation_status=None / missing curation_basis / unrecognized enum
    base_meta = {
        "source_doi": "10.5281/zenodo.5777452",
        "species_count": 1,
        "spatial_check": pipeline.DORE_SPATIAL_CHECK,
    }
    valid_entry = {
        "scientific_name": "Aeria elara",
        "genus": "Aeria",
        "species": "elara",
        "subspecies": None,
        "curation_status": "verified",
        "curated_name": "Aeria elara",
        "curation_basis": "GBIF",
        "literature_action": None,
    }
    no_ssp_entry = {k: v for k, v in valid_entry.items() if k != "subspecies"}
    bad_payloads = [
        ({**base_meta, "source_doi": "wrong"}, "unexpected source_doi"),
        ({**base_meta, "spatial_check": "OK"}, "unexpected spatial_check"),
        ({**base_meta, "decisions": {"Aeria elara": valid_entry}, "species_count": 99}, "species_count"),
        ({**base_meta, "decisions": {"Aeria elara": {**valid_entry, "curation_status": None}}}, "unrecognized curation_status"),
        ({**base_meta, "decisions": {"Aeria elara": {**valid_entry, "curation_status": "bogus"}}}, "unrecognized curation_status"),
        ({**base_meta, "decisions": {"Aeria elara": {**valid_entry, "curation_status": "api_error"}}}, "unrecognized curation_status"),
        ({**base_meta, "decisions": {"Aeria elara": no_ssp_entry}}, "missing required 'subspecies' key"),
        ({**base_meta, "decisions": {"Aeria elara": {**valid_entry, "curation_basis": None}}}, "curation_basis"),
        ({**base_meta, "decisions": {"Aeria elara": {**valid_entry, "genus": ""}}}, "genus"),
        ({**base_meta, "decisions": {"Aeria elara": {**valid_entry, "subspecies": ""}}}, "subspecies"),
    ]
    for idx, (payload, pattern) in enumerate(bad_payloads):
        p = tmp_path / f"bad_schema_{idx}.json"
        p.write_text(json.dumps(payload), encoding="utf-8")
        with pytest.raises(ValueError, match=pattern):
            pipeline.load_dore_curation_decisions(p)

    # Valid schema for 1 species, but incomplete relative to 19,271 Zenodo 5777452 rows -> fails loud
    incomplete = tmp_path / "incomplete.json"
    incomplete.write_text(json.dumps({**base_meta, "decisions": {"Aeria elara": valid_entry}}), encoding="utf-8")
    with pytest.raises(ValueError, match="Unreviewed Doré taxa"):
        pipeline.build_dore_public_layer(output_path=tmp_path / "dore.json", decisions_path=incomplete)


def test_real_curation_apply_to_deploy_parity_with_synonym_to_subspecies(tmp_path, monkeypatch):
    import copy
    import json
    from scripts.curation import apply as cur_apply
    from scripts.curation import output as cur_out

    raw_df = pd.DataFrame([
        {
            "id": "DORE_1", "scientific_name": "Mechanitis macrinus", "genus": "Mechanitis",
            "species": "macrinus", "subspecies": None, "taxon_rank": None,
            "family": "Nymphalidae", "tribe": "Ithomiini", "lat": 5.125, "lng": -75.625,
            "mimicry_ring": "Mamercus", "mimicry_ring_male": None, "mimicry_ring_female": None,
            "mimicry_assignment_level": "dore_record", "mimicry_assignment_confidence": "source",
            "mimicry_source_taxon": "Mechanitis macrinus", "sequencing_status": "Published",
            "source": "Dore et al. (2022)", "image_url": None, "country": "Trinidad & Tobago",
            "collection_location": None, "observation_date": None, "sex": None,
            "coordinate_uncertainty": None,
        },
        {
            "id": "DORE_2", "scientific_name": "Aeria elara", "genus": "Aeria",
            "species": "elara", "subspecies": None, "taxon_rank": None,
            "family": "Nymphalidae", "tribe": "Ithomiini", "lat": 10.125, "lng": -68.125,
            "mimicry_ring": "Eurimedia", "mimicry_ring_male": None, "mimicry_ring_female": None,
            "mimicry_assignment_level": "dore_record", "mimicry_assignment_confidence": "source",
            "mimicry_source_taxon": "Aeria elara", "sequencing_status": "Published",
            "source": "Dore et al. (2022)", "image_url": None, "country": "Venezuela",
            "collection_location": None, "observation_date": None, "sex": None,
            "coordinate_uncertainty": None,
        },
        {
            "id": "DORE_3", "scientific_name": "Genus2 andromica", "genus": "Genus2",
            "species": "andromica", "subspecies": None, "taxon_rank": None,
            "family": "Nymphalidae", "tribe": "Ithomiini", "lat": -1.125, "lng": -77.625,
            "mimicry_ring": "Agnosia", "mimicry_ring_male": None, "mimicry_ring_female": None,
            "mimicry_assignment_level": "dore_record", "mimicry_assignment_confidence": "source",
            "mimicry_source_taxon": "Genus2 andromica", "sequencing_status": "Published",
            "source": "Dore et al. (2022)", "image_url": None, "country": "Ecuador",
            "collection_location": None, "observation_date": None, "sex": None,
            "coordinate_uncertainty": None,
        },
    ])
    raw_records = pipeline.serialize_records_for_json(pipeline.finalize_merged_dataframe(raw_df))
    results = [
        {
            "original_scientific_name": "Mechanitis macrinus",
            "input": {"scientific_name": "Mechanitis macrinus", "subspecies": None},
            "status": "synonym_resolved",
            "flags": ["SYNONYM"],
            "accepted_name": {"canonicalName": "Mechanitis lysimnia macrinus", "rank": "SUBSPECIES"},
            "curated_name": "Mechanitis lysimnia macrinus",
            "curation_basis": "GBIF Synonym",
            "literature_action": None,
        },
        {
            "original_scientific_name": "Aeria elara",
            "input": {"scientific_name": "Aeria elara", "subspecies": None},
            "status": "verified",
            "flags": [],
            "accepted_name": {"canonicalName": "Aeria elara", "rank": "SPECIES"},
            "curated_name": "Aeria elara",
            "curation_basis": "GBIF",
            "literature_action": None,
        },
    ]
    empty_tables = {
        "spelling": {}, "overrides": {}, "subspecies_remap": {},
        "valid_not_in_gbif": set(), "ssp_typos": {},
    }

    # Run the REAL curate_records_backbone() -> write_app_outputs() writer in an isolated tree
    out_dir = tmp_path / "public_data"
    out_dir.mkdir()
    decisions_file = tmp_path / "dore_curation_decisions.json"
    monkeypatch.setattr(cur_out, "OUTPUT_DIR", out_dir)
    monkeypatch.setattr(cur_out, "IMAGE_SUPPLEMENT_FILE", out_dir / "map_points_images.json")
    monkeypatch.setattr(cur_out, "CORRECTIONS_LOG_FILE", out_dir / "taxonomic_corrections_applied.json")
    monkeypatch.setattr(cur_out, "MANIFEST_FILE", out_dir / "data_manifest.json")
    monkeypatch.setattr(pipeline, "DORE_CURATION_DECISIONS_PATH", decisions_file)
    monkeypatch.setattr(pipeline, "EXPECTED_DORE_RECORDS", len(raw_df))

    cur_apply.curate_records_backbone(raw_records, taxonomy_dir=ROOT / "data" / "taxonomy", write_outputs=True)
    curated = json.loads((out_dir / "map_points_dore.json").read_text(encoding="utf-8"))

    monkeypatch.setattr(pipeline, "load_local_data", lambda cache_dir=None, expected_rows=None: raw_df.copy())
    built_path = pipeline.build_dore_public_layer(
        output_path=tmp_path / "rebuilt_dore.json",
        decisions_path=decisions_file,
    )
    rebuilt = json.loads(built_path.read_text(encoding="utf-8"))

    assert len(rebuilt) == len(curated) == len(raw_df)
    assert rebuilt[0]["scientific_name"] == "Mechanitis lysimnia"
    assert rebuilt[0]["subspecies"] == "macrinus"
    assert rebuilt[0]["scientific_name_original"] == "Mechanitis macrinus"
    assert rebuilt[0]["curated_name"] == "Mechanitis lysimnia macrinus"
    assert rebuilt[0]["name_correction"]["recorded_as"] == "Mechanitis macrinus"
    assert rebuilt[2]["scientific_name"] == "Greta andromica"
    assert rebuilt[2]["scientific_name_original"] == "Genus2 andromica"
    # Full-record equality: every key, key presence, and value must match
    assert rebuilt == curated
    for c_row, r_row in zip(curated, rebuilt):
        assert set(r_row.keys()) == set(c_row.keys())

    # Negative check: mutating a previously omitted field (outside the 15-field subset) breaks full parity
    mutated = copy.deepcopy(rebuilt)
    mutated[0]["mimicry_source_taxon"] = "tampered_taxon"
    assert mutated != curated
    mutated_missing_key = copy.deepcopy(rebuilt)
    mutated_missing_key[0].pop("sequencing_tolid")
    assert mutated_missing_key != curated


def test_pagyris_euryanassa_crosswalk_and_post_curation_mimicry():
    pipeline.build_mimicry_lookup(pipeline.load_mimicry_classification_df())
    res = pipeline.lookup_mimicry_assignment("Pagyris euryanassa", None)
    assert res["mimicry_ring"] == "Lysimnia"
    assert res["assignment_level"] == "species_synonym_crosswalk"

    rec = {
        "tribe": "Ithomiini", "source": "iNaturalist",
        "scientific_name": "Pagyris euryanassa", "genus": "Pagyris", "species": "euryanassa",
        "subspecies": None, "scientific_name_original": "Placidula euryanassa",
        "taxon_rank": "SPECIES", "sex": None, "mimicry_ring": "Unknown",
    }
    assert pipeline.assign_post_curation_mimicry(rec) is True
    assert rec["mimicry_ring"] == "Lysimnia"


def test_app_output_fails_closed_when_taxonomy_backbone_missing(tmp_path):
    from scripts.curation import output as cur_out

    with pytest.raises(RuntimeError, match="taxonomy backbone"):
        cur_out.write_app_outputs([], [], [], {}, {}, taxonomy_dir=tmp_path)
