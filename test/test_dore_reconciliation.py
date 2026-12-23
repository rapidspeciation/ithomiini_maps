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
