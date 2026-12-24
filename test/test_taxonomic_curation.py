"""Unit tests for Part B taxonomic curation ETL speed & accuracy improvements."""

import json
from pathlib import Path
from unittest.mock import MagicMock, patch

import pandas as pd
import pytest

from scripts import process_data as pipeline
from scripts.curation import apply as curation_apply
from scripts.curation import corrections as curation_corrections
from scripts.curation import curate as curation_curate
from scripts.curation import gbif as curation_gbif


def _empty_tables(**overrides):
    base = {
        "spelling": {},
        "overrides": {},
        "subspecies_remap": {},
        "valid_not_in_gbif": set(),
        "ssp_typos": {},
    }
    base.update(overrides)
    return base


def _empty_cache():
    return {
        "species": {},
        "subspecies": {},
        "synonyms": {},
        "species_by_key": {},
        "children": {},
    }


def _name_entry(sci_name, subspecies=None, ssp_category="absent", ssp_cleaned=None):
    parts = sci_name.split()
    return {
        "genus": parts[0] if parts else "",
        "species_epithet": parts[1] if len(parts) > 1 else "",
        "subspecies": subspecies,
        "scientific_name": sci_name,
        "ssp_category": ssp_category,
        "ssp_cleaned": ssp_cleaned,
        "is_nominotypical": bool(ssp_cleaned and len(parts) > 1 and ssp_cleaned == parts[1].lower()),
    }


# ── Priority 1: Per-run GBIF API memoization & unresolved-parent skip ────────


def test_curate_name_memoizes_species_taxon_and_trinomial_api_calls_and_never_caches_none():
    cache = _empty_cache()
    cache["synonyms"]["hyposcada napirida"] = {
        "key": 100,
        "canonicalName": "Hyposcada napirida",
        "scientificName": "Hyposcada napirida",
        "status": "SYNONYM",
        "acceptedKey": 9999,
        "acceptedName": "Hyposcada illinissa",
        "rank": "SPECIES",
        "genus": "Hyposcada",
    }
    # Add second synonym already in species_by_key to exercise trinomial API memoization
    cache["species_by_key"]["2000"] = {
        "key": 2000,
        "canonicalName": "Mechanitis polymnia",
        "scientificName": "Mechanitis polymnia",
        "status": "ACCEPTED",
        "rank": "SPECIES",
        "genus": "Mechanitis",
    }
    cache["synonyms"]["mechanitis lycidice"] = {
        "key": 201,
        "canonicalName": "Mechanitis lycidice",
        "scientificName": "Mechanitis lycidice",
        "status": "SYNONYM",
        "acceptedKey": 2000,
        "acceptedName": "Mechanitis polymnia",
        "rank": "SPECIES",
        "genus": "Mechanitis",
    }

    match_calls = []
    taxon_calls = []

    def fake_match(name, rank="SPECIES", strict=False):
        match_calls.append((name, rank))
        if name == "Flaky species":
            # First call fails transiently (None), second call succeeds!
            if sum(1 for n, _ in match_calls if n == "Flaky species") == 1:
                return None
            return {"matchType": "EXACT", "usageKey": 555, "canonicalName": "Flaky species", "rank": "SPECIES"}
        if rank == "SPECIES":
            return {"matchType": "EXACT", "usageKey": 111, "canonicalName": name, "rank": "SPECIES"}
        return {"matchType": "EXACT", "usageKey": 222, "canonicalName": name, "rank": "SUBSPECIES"}

    def fake_fetch_taxon(key):
        taxon_calls.append(key)
        return {"key": key, "canonicalName": "Hyposcada illinissa", "status": "ACCEPTED", "rank": "SPECIES"}

    ctx = {"api_call_count": 0}
    with patch.object(curation_curate, "match_species", side_effect=fake_match), \
         patch.object(curation_curate, "fetch_taxon", side_effect=fake_fetch_taxon):
        # 1. Repeated species API lookup (different subspecies of same species) -> 1 species call!
        curation_curate.curate_name(
            _name_entry("Rare species", "alpha", "standard", "alpha"), cache, _empty_tables(), set(), ctx
        )
        curation_curate.curate_name(
            _name_entry("Rare species", "beta", "standard", "beta"), cache, _empty_tables(), set(), ctx
        )
        assert [c for c in match_calls if c == ("Rare species", "SPECIES")] == [("Rare species", "SPECIES")]

        # 2. Repeated taxon fetch for outside-cache synonym -> 1 fetch_taxon call!
        curation_curate.curate_name(
            _name_entry("Hyposcada napirida"), cache, _empty_tables(), set(), ctx
        )
        curation_curate.curate_name(
            _name_entry("Hyposcada napirida"), cache, _empty_tables(), set(), ctx
        )
        assert taxon_calls == [9999]

        # 3. Repeated trinomial API lookup -> 1 trinomial call!
        curation_curate.curate_name(
            _name_entry("Mechanitis lycidice"), cache, _empty_tables(), set(), ctx
        )
        curation_curate.curate_name(
            _name_entry("Mechanitis lycidice"), cache, _empty_tables(), set(), ctx
        )
        assert [c for c in match_calls if c == ("Mechanitis polymnia lycidice", "SUBSPECIES")] == [
            ("Mechanitis polymnia lycidice", "SUBSPECIES")
        ]

        # 4. Transient None error is NEVER cached -> second attempt retries and succeeds!
        r_err = curation_curate.curate_name(
            _name_entry("Flaky species"), cache, _empty_tables(), set(), ctx
        )
        r_ok = curation_curate.curate_name(
            _name_entry("Flaky species"), cache, _empty_tables(), set(), ctx
        )
        assert r_err["status"] == "api_error"
        assert r_ok["status"] == "verified"
        assert [c for c in match_calls if c == ("Flaky species", "SPECIES")] == [
            ("Flaky species", "SPECIES"), ("Flaky species", "SPECIES")
        ]


@pytest.mark.parametrize(
    "api_resp,expected_flag",
    [
        ({"matchType": "NONE"}, "SPECIES_NOT_IN_BACKBONE"),
        ({"matchType": "HIGHERRANK", "rank": "GENUS"}, "MATCHED_HIGHER_RANK"),
        ({"matchType": "FUZZY", "canonicalName": "Other name", "confidence": 85}, "FUZZY_MATCH_REJECTED"),
        (None, "GBIF_API_ERROR"),
    ],
)
def test_subspecies_api_fallback_skipped_when_parent_unresolved(api_resp, expected_flag):
    calls = []

    def fake_match(name, rank="SPECIES", strict=False):
        calls.append((name, rank))
        return api_resp

    ctx = {"api_call_count": 0}
    with patch.object(curation_curate, "match_species", side_effect=fake_match):
        res = curation_curate.curate_name(
            _name_entry("Unknownus bogus", "subsp", "standard", "subsp"),
            _empty_cache(), _empty_tables(), set(), ctx,
        )

    assert expected_flag in res["flags"]
    assert calls == [("Unknownus bogus", "SPECIES")]
    assert ctx["api_call_count"] == 1
    assert any("Subspecies API check skipped (parent species unresolved)" in n for n in res["notes"])


# ── Priority 2: Unified curated_name, narrow spelling+synonym, dual-key typos ─


def _run_apply_in_memory(records, results, tables, reference_species, accepted_subspecies=None):
    captured = {}

    def fake_write_app(curated_records, corrections_log, *args, **kwargs):
        captured["records"] = curated_records
        captured["log"] = corrections_log

    with patch.object(curation_apply, "write_app_outputs", side_effect=fake_write_app):
        curation_apply.apply_corrections(
            records, results, tables, reference_species=reference_species,
            accepted_subspecies=accepted_subspecies,
        )
    return captured["records"], captured["log"]


def test_unified_curated_name_synthesis_fixes_quadranomials_overrides_typos_and_preserves_status():
    records = [
        # 1. Sanger Ref. Taxonomy override (previously produced quadranomial "Mechanitis mazaeus messenoides deceptus")
        {"id": "1", "scientific_name": "Mechanitis messenoides", "genus": "Mechanitis", "species": "messenoides", "subspecies": "deceptus"},
        # 2. verified_literature missing standard subspecies
        {"id": "2", "scientific_name": "Greta andromica", "genus": "Greta", "species": "andromica", "subspecies": "dromica"},
        # 3. Subspecies typo correction stale curated_name
        {"id": "3", "scientific_name": "Ithomia salapia", "genus": "Ithomia", "species": "salapia", "subspecies": "aquina"},
        # 4. 1838901381 contradiction (Thyridia aedesia with melantho subspecies)
        {"id": "1838901381", "scientific_name": "Thyridia aedesia", "genus": "Thyridia", "species": "aedesia", "subspecies": "melantho"},
        # 5. Multiword free text in subspecies -> rejected from curated_name!
        {"id": "5", "scientific_name": "Hypothyris anastasia", "genus": "Hypothyris", "species": "anastasia", "subspecies": "could also be annulata"},
        # 6. Higher-rank unresolved -> curated_name remains None!
        {"id": "6", "scientific_name": "Epityches d'Almeida, 1938", "genus": "Epityches", "species": "d'Almeida,", "subspecies": None},
    ]
    results = [
        {
            "original_scientific_name": "Mechanitis messenoides",
            "input": {"scientific_name": "Mechanitis messenoides", "subspecies": "deceptus"},
            "status": "synonym_resolved",
            "flags": ["SYNONYM"],
            "accepted_name": {"canonicalName": "Mechanitis mazaeus messenoides", "rank": "SUBSPECIES"},
            "curated_name": "Mechanitis mazaeus messenoides deceptus",
            "curation_basis": "GBIF Synonym",
        },
        {
            "original_scientific_name": "Greta andromica",
            "input": {"scientific_name": "Greta andromica", "subspecies": "dromica"},
            "status": "verified_literature",
            "flags": ["SANGER_TAXONOMY_VERIFIED"],
            "curated_name": "Greta andromica",
            "curation_basis": "Ref. Taxonomy",
        },
        {
            "original_scientific_name": "Ithomia salapia",
            "input": {"scientific_name": "Ithomia salapia", "subspecies": "aquina"},
            "status": "subspecies_unresolved",
            "flags": ["SUBSPECIES_NOT_IN_BACKBONE"],
            "curated_name": "Ithomia salapia aquina",
            "curation_basis": "GBIF",
        },
        {
            "original_scientific_name": "Thyridia aedesia",
            "input": {"scientific_name": "Thyridia aedesia", "subspecies": "melantho"},
            "status": "synonym_resolved",
            "flags": ["SYNONYM"],
            "accepted_name": {"canonicalName": "Thyridia psidii aedesia", "rank": "SUBSPECIES"},
            "curated_name": "Thyridia psidii aedesia melantho",
            "curation_basis": "GBIF Synonym",
        },
        {
            "original_scientific_name": "Hypothyris anastasia",
            "input": {"scientific_name": "Hypothyris anastasia", "subspecies": "could also be annulata"},
            "status": "verified",
            "flags": [],
            "curated_name": "Hypothyris anastasia could also be annulata",
            "curation_basis": "GBIF",
        },
        {
            "original_scientific_name": "Epityches d'Almeida, 1938",
            "input": {"scientific_name": "Epityches d'Almeida, 1938", "subspecies": None},
            "status": "higher_rank_only",
            "flags": ["MATCHED_HIGHER_RANK"],
            "curated_name": None,
            "curation_basis": "GBIF API",
        },
    ]
    tables = _empty_tables(ssp_typos={("ithomia salapia", "aquina"): ("aquinia", "manual")})
    curated, _ = _run_apply_in_memory(records, results, tables, reference_species={"mechanitis messenoides"})
    by_id = {r["id"]: r for r in curated}

    # 1. Quadranomial fixed, status preserved
    assert by_id["1"]["scientific_name"] == "Mechanitis messenoides"
    assert by_id["1"]["curated_name"] == "Mechanitis messenoides deceptus"
    assert by_id["1"]["curation_status"] == "synonym_resolved"
    assert by_id["1"]["curation_basis"] == "Ref. Taxonomy"
    # 2. verified_literature gets standard subspecies
    assert by_id["2"]["curated_name"] == "Greta andromica dromica"
    assert by_id["2"]["curation_status"] == "verified_literature"
    # 3. Subspecies typo reflected in curated_name
    assert by_id["3"]["subspecies"] == "aquinia"
    assert by_id["3"]["curated_name"] == "Ithomia salapia aquinia"
    # 4. 1838901381 contradiction resolved cleanly without quadranomial
    assert by_id["1838901381"]["scientific_name"] == "Thyridia psidii"
    assert by_id["1838901381"]["subspecies"] == "melantho"
    assert by_id["1838901381"]["curated_name"] == "Thyridia psidii melantho"
    assert by_id["1838901381"]["scientific_name_original"] == "Thyridia aedesia"
    # 5. Free text rejected from curated_name
    assert by_id["5"]["curated_name"] == "Hypothyris anastasia"
    # 6. higher_rank_only stays None
    assert by_id["6"]["curated_name"] is None


def test_thyridia_aedessa_end_to_end_reconciles_to_dilucida_and_protects_negatives(monkeypatch):
    monkeypatch.setattr(pipeline, "MIMICRY_LOOKUP", {})
    monkeypatch.setattr(pipeline, "MIMICRY_PROVENANCE", {})
    pipeline.build_mimicry_lookup(pd.DataFrame([
        ("Thyridia", "psidii", "aedesia", "Dilucida", "Dilucida"),
        ("Thyridia", "psidii", "melantho", "Excelsa", "Excelsa"),
    ], columns=["Genus", "Species", "Sub.species", "M.mimicry", "F.mimicry"]))

    records = [
        # Positive: Thyridia aedessa -> spelling corrected -> synonym resolved -> Dilucida
        {"id": "899868764", "scientific_name": "Thyridia aedessa", "genus": "Thyridia",
         "species": "aedessa", "subspecies": None, "mimicry_ring": "Unknown"},
        # Negative 1: Thyridia aedessa with conflicting recorded subspecies melantho -> must NOT get Excelsa!
        {"id": "neg_melantho", "scientific_name": "Thyridia aedessa", "genus": "Thyridia",
         "species": "aedessa", "subspecies": "melantho", "mimicry_ring": "Unknown"},
        # Negative 2: GBIF_FUZZY_OVERRIDDEN + SYNONYM -> must NOT overwrite scientific_name!
        {"id": "neg_fuzzy", "scientific_name": "Oleria makrena", "genus": "Oleria",
         "species": "makrena", "subspecies": None, "mimicry_ring": "Unknown"},
        # Negative 3: SUBSPECIES_AS_SPECIES + SYNONYM -> must use subspecies_remap, NOT GBIF synonym!
        {"id": "neg_remap", "scientific_name": "Hypoleria orolina", "genus": "Hypoleria",
         "species": "orolina", "subspecies": None, "mimicry_ring": "Unknown"},
    ]
    results = [
        {
            "original_scientific_name": "Thyridia aedessa",
            "input": {"scientific_name": "Thyridia aedesia", "subspecies": None},
            "status": "corrected_literature",
            "flags": ["SPELLING_CORRECTED", "SYNONYM", "SYNONYM_EPITHET_AS_SUBSPECIES"],
            "accepted_name": {"canonicalName": "Thyridia psidii aedesia", "rank": "SUBSPECIES"},
            "curated_name": "Thyridia psidii aedesia",
            "curation_basis": "GBIF Synonym",
        },
        {
            "original_scientific_name": "Thyridia aedessa",
            "input": {"scientific_name": "Thyridia aedesia", "subspecies": "melantho"},
            "status": "corrected_literature",
            "flags": ["SPELLING_CORRECTED", "SYNONYM", "SYNONYM_EPITHET_AS_SUBSPECIES"],
            "accepted_name": {"canonicalName": "Thyridia psidii aedesia", "rank": "SUBSPECIES"},
            "curated_name": "Thyridia psidii aedesia melantho",
            "curation_basis": "GBIF Synonym",
        },
        {
            "original_scientific_name": "Oleria makrena",
            "input": {"scientific_name": "Oleria makrena", "subspecies": None},
            "status": "verified_literature",
            "flags": ["GBIF_FUZZY_OVERRIDDEN", "SYNONYM"],
            "accepted_name": {"canonicalName": "Wrong species", "rank": "SPECIES"},
            "curated_name": "Oleria makrena",
            "curation_basis": "Literature",
        },
        {
            "original_scientific_name": "Hypoleria orolina",
            "input": {"scientific_name": "Hypoleria lavinia", "subspecies": None},
            "status": "corrected_literature",
            "flags": ["SUBSPECIES_AS_SPECIES", "SYNONYM"],
            "accepted_name": {"canonicalName": "Wrong synonym", "rank": "SPECIES"},
            "curated_name": "Hypoleria lavinia orolina",
            "curation_basis": "Literature",
        },
    ]
    tables = _empty_tables(
        spelling={"Thyridia aedessa": "Thyridia aedesia"},
        subspecies_remap={"hypoleria orolina": ("Hypoleria lavinia", "orolina", "BoA")},
    )
    curated, _ = _run_apply_in_memory(records, results, tables, reference_species=set())
    by_id = {r["id"]: r for r in curated}

    # Positive end-to-end: Thyridia aedessa -> Thyridia psidii aedesia -> Dilucida
    pos = by_id["899868764"]
    assert pos["scientific_name"] == "Thyridia psidii"
    assert pos["subspecies"] == "aedesia"
    assert pos["scientific_name_original"] == "Thyridia aedessa"
    assert pos["curated_name"] == "Thyridia psidii aedesia"
    assert pipeline.reconcile_map_record(pos) is True
    assert pos["mimicry_ring"] == "Dilucida"
    assert pos["mimicry_assignment_level"] == "exact_subspecies_post_curation"

    # Negative 1: melantho conflict stays rejected!
    neg_m = by_id["neg_melantho"]
    assert neg_m["scientific_name"] == "Thyridia psidii"
    assert neg_m["subspecies"] == "melantho"
    assert pipeline.reconcile_map_record(neg_m) is False
    assert neg_m["mimicry_ring"] == "Unknown"

    # Negative 2: GBIF_FUZZY_OVERRIDDEN stays untouched!
    assert by_id["neg_fuzzy"]["scientific_name"] == "Oleria makrena"
    assert by_id["neg_fuzzy"]["curated_name"] == "Oleria makrena"

    # Negative 3: SUBSPECIES_AS_SPECIES uses remap, not GBIF synonym!
    assert by_id["neg_remap"]["scientific_name"] == "Hypoleria lavinia"
    assert by_id["neg_remap"]["subspecies"] == "orolina"
    assert by_id["neg_remap"]["curated_name"] == "Hypoleria lavinia orolina"


def test_dual_key_subspecies_typo_lookup_checks_original_and_resolved_species():
    records = [
        # Typo registered under original species name, after species synonym changed scientific_name
        {"id": "raw_key", "scientific_name": "Oldus alpha", "genus": "Oldus", "species": "alpha", "subspecies": "parayia"},
        # Typo registered under resolved species name, after species synonym changed scientific_name
        {"id": "resolved_key", "scientific_name": "Oldus beta", "genus": "Oldus", "species": "beta", "subspecies": "doryssdes"},
    ]
    results = [
        {
            "original_scientific_name": "Oldus alpha",
            "input": {"scientific_name": "Oldus alpha", "subspecies": "parayia"},
            "status": "synonym_resolved",
            "flags": ["SYNONYM"],
            "accepted_name": {"canonicalName": "Newus alpha", "rank": "SPECIES"},
            "curated_name": "Newus alpha parayia",
        },
        {
            "original_scientific_name": "Oldus beta",
            "input": {"scientific_name": "Oldus beta", "subspecies": "doryssdes"},
            "status": "synonym_resolved",
            "flags": ["SYNONYM"],
            "accepted_name": {"canonicalName": "Newus beta", "rank": "SPECIES"},
            "curated_name": "Newus beta doryssdes",
        },
    ]
    tables = _empty_tables(ssp_typos={
        ("oldus alpha", "parayia"): ("paraiya", "raw-key"),
        ("newus beta", "doryssdes"): ("doryssides", "resolved-key"),
    })
    curated, _ = _run_apply_in_memory(records, results, tables, reference_species=set())
    by_id = {r["id"]: r for r in curated}

    assert by_id["raw_key"]["subspecies"] == "paraiya"
    assert by_id["raw_key"]["curated_name"] == "Newus alpha paraiya"
    assert by_id["resolved_key"]["subspecies"] == "doryssides"
    assert by_id["resolved_key"]["curated_name"] == "Newus beta doryssides"


def test_auto_subspecies_typo_skips_accepted_resolved_subspecies_and_preserves_earlier_basis():
    # Abundant Oldus alpha paraiya (15 rows) vs rare Oldus alpha parayia (1 row) triggers
    # auto-detection of ('oldus alpha', 'parayia') -> 'paraiya', BUT after synonym resolution
    # to Newus alpha, ('newus alpha', 'parayia') IS a GBIF-accepted subspecies and must NOT be rewritten!
    abundant = [
        {"id": f"ab_{i}", "scientific_name": "Oldus alpha", "genus": "Oldus", "species": "alpha", "subspecies": "paraiya"}
        for i in range(15)
    ]
    rare_accepted = {
        "id": "rare_ok", "scientific_name": "Oldus alpha", "genus": "Oldus", "species": "alpha", "subspecies": "parayia",
    }
    # Separate record with a genuine typo on a Ref. Taxonomy / GBIF Backbone record -> preserves earlier basis!
    ref_tax_typo = {
        "id": "ref_typo", "scientific_name": "Mechanitis messenoides", "genus": "Mechanitis",
        "species": "messenoides", "subspecies": "decepts",
    }
    syn_typo = {
        "id": "syn_typo", "scientific_name": "Oldus gamma", "genus": "Oldus",
        "species": "gamma", "subspecies": "decepts",
    }
    records = abundant + [rare_accepted, ref_tax_typo, syn_typo]
    results = [
        {
            "original_scientific_name": "Oldus alpha",
            "input": {"scientific_name": "Oldus alpha", "subspecies": "paraiya"},
            "status": "synonym_resolved",
            "flags": ["SYNONYM"],
            "accepted_name": {"canonicalName": "Newus alpha", "rank": "SPECIES"},
            "curation_basis": "GBIF Synonym",
        },
        {
            "original_scientific_name": "Oldus alpha",
            "input": {"scientific_name": "Oldus alpha", "subspecies": "parayia"},
            "status": "synonym_resolved",
            "flags": ["SYNONYM"],
            "accepted_name": {"canonicalName": "Newus alpha", "rank": "SPECIES"},
            "curation_basis": "GBIF Synonym",
        },
        {
            "original_scientific_name": "Mechanitis messenoides",
            "input": {"scientific_name": "Mechanitis messenoides", "subspecies": "decepts"},
            "status": "synonym_resolved",
            "flags": ["SYNONYM"],
            "accepted_name": {"canonicalName": "Mechanitis mazaeus messenoides", "rank": "SUBSPECIES"},
            "curation_basis": "GBIF Synonym",
        },
        {
            "original_scientific_name": "Oldus gamma",
            "input": {"scientific_name": "Oldus gamma", "subspecies": "decepts"},
            "status": "verified",
            "flags": [],
            "curation_basis": "GBIF Backbone",
        },
    ]
    tables = _empty_tables(ssp_typos={
        ("mechanitis messenoides", "decepts"): ("deceptus", "manual"),
        ("oldus gamma", "decepts"): ("deceptus", "manual"),
    })
    curated, _ = _run_apply_in_memory(
        records, results, tables,
        reference_species={"mechanitis messenoides"},
        accepted_subspecies={("newus alpha", "parayia")},
    )
    by_id = {r["id"]: r for r in curated}

    # Auto-typo skipped because ('newus alpha', 'parayia') is GBIF-accepted!
    assert by_id["rare_ok"]["scientific_name"] == "Newus alpha"
    assert by_id["rare_ok"]["subspecies"] == "parayia"
    assert by_id["rare_ok"]["curated_name"] == "Newus alpha parayia"
    assert "subspecies_original" not in by_id["rare_ok"]

    # Earlier Ref. Taxonomy and GBIF Backbone curation_basis preserved after typo fix!
    assert by_id["ref_typo"]["subspecies"] == "deceptus"
    assert by_id["ref_typo"]["curation_basis"] == "Ref. Taxonomy"
    assert by_id["syn_typo"]["subspecies"] == "deceptus"
    assert by_id["syn_typo"]["curation_basis"] == "GBIF Backbone"


# ── Priority 3: GBIF Cache correctness + schema v2 ──────────────────────────


def test_build_taxonomy_cache_synonyms_out_of_order_children_and_schema_v2():
    # Subspecies returned BEFORE parent species; heterotypic/homotypic/proparte synonyms; doubtful kept.
    taxa_page = {
        "count": 6,
        "endOfRecords": True,
        "results": [
            {"key": 102, "rank": "SUBSPECIES", "canonicalName": "Mechanitis polymnia casabranca", "taxonomicStatus": "ACCEPTED"},
            {"key": 101, "rank": "SPECIES", "canonicalName": "Mechanitis polymnia", "taxonomicStatus": "ACCEPTED"},
            {"key": 103, "rank": "SPECIES", "canonicalName": "Papilio mopsa", "taxonomicStatus": "HETEROTYPIC_SYNONYM", "acceptedKey": 101},
            {"key": 104, "rank": "SPECIES", "canonicalName": "Mechanitis oldus", "taxonomicStatus": "HOMOTYPIC_SYNONYM", "acceptedKey": 101},
            {"key": 105, "rank": "SUBSPECIES", "canonicalName": "Mechanitis polymnia oldssp", "taxonomicStatus": "PROPARTE_SYNONYM", "acceptedKey": 102},
            {"key": 106, "rank": "SPECIES", "canonicalName": "Mechanitis dubia", "taxonomicStatus": "DOUBTFUL"},
        ],
    }
    with patch.object(curation_gbif, "gbif_request", return_value=taxa_page):
        cache = curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    assert cache["cache_schema_version"] == 2
    assert "mechanitis polymnia" in cache["species"]
    assert "mechanitis dubia" in cache["species"]  # DOUBTFUL preserved
    for syn_name in ("papilio mopsa", "mechanitis oldus", "mechanitis polymnia oldssp"):
        assert syn_name in cache["synonyms"]
        assert syn_name not in cache["species"]
        assert syn_name not in cache["subspecies"]
    # Two-pass children population caught out-of-order subspecies!
    assert cache["children"]["101"] == ["Mechanitis polymnia casabranca"]


def test_build_taxonomy_cache_aborts_on_pagination_error():
    with patch.object(curation_gbif, "gbif_request", side_effect=[
        {"count": 2000, "endOfRecords": False, "results": [{"key": 1, "rank": "SPECIES", "canonicalName": "Mechanitis polymnia", "taxonomicStatus": "ACCEPTED"}]},
        None,
    ]):
        with pytest.raises(RuntimeError, match="GBIF pagination failed"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})


def test_build_taxonomy_cache_paginates_by_returned_page_size_and_rejects_truncation():
    seen_offsets = []
    page1_results = [
        {"key": i, "rank": "SPECIES", "canonicalName": f"Mechanitis sp{i}", "taxonomicStatus": "ACCEPTED"}
        for i in range(1, 301)
    ]
    page2_results = [
        {"key": i, "rank": "SPECIES", "canonicalName": f"Mechanitis sp{i}", "taxonomicStatus": "ACCEPTED"}
        for i in range(301, 501)
    ]

    def fake_gbif(url, params, retries=3):
        seen_offsets.append(params["offset"])
        if params["offset"] == 0:
            return {"limit": 300, "count": 500, "endOfRecords": False, "results": page1_results}
        if params["offset"] == 300:
            return {"limit": 300, "count": 500, "endOfRecords": True, "results": page2_results}
        raise AssertionError(f"Unexpected offset {params['offset']}")

    with patch.object(curation_gbif, "gbif_request", side_effect=fake_gbif):
        cache = curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    assert seen_offsets == [0, 300]
    assert len(cache["species"]) == 500
    assert cache["cache_schema_version"] == 2

    # Non-progressing page (empty results with endOfRecords=False) -> RuntimeError!
    with patch.object(curation_gbif, "gbif_request", return_value={
        "limit": 300, "count": 500, "endOfRecords": False, "results": []
    }):
        with pytest.raises(RuntimeError, match="Non-progressing GBIF pagination"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    # Premature endOfRecords=True with fewer results than count -> RuntimeError!
    with patch.object(curation_gbif, "gbif_request", return_value={
        "limit": 300, "count": 500, "endOfRecords": True, "results": page2_results
    }):
        with pytest.raises(RuntimeError, match="Truncated GBIF pagination"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    # Malformed results field (not a list) -> RuntimeError!
    with patch.object(curation_gbif, "gbif_request", return_value={
        "limit": 300, "count": 1, "endOfRecords": True, "results": None
    }):
        with pytest.raises(RuntimeError, match="Malformed GBIF pagination payload"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    # Repeated page returning offset=0 when offset=1 was requested -> RuntimeError!
    single_row = [{"key": 1, "rank": "SPECIES", "canonicalName": "Mechanitis sp1", "taxonomicStatus": "ACCEPTED"}]

    def fake_repeated_offset(url, params, retries=3):
        return {"offset": 0, "limit": 1, "count": 2, "endOfRecords": params["offset"] > 0, "results": single_row}

    with patch.object(curation_gbif, "gbif_request", side_effect=fake_repeated_offset):
        with pytest.raises(RuntimeError, match="Inconsistent GBIF pagination offset"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    # Empty terminal page omitting count after page 1 advertised count=2 -> RuntimeError!
    def fake_missing_count_terminal(url, params, retries=3):
        if params["offset"] == 0:
            return {"offset": 0, "limit": 1, "count": 2, "endOfRecords": False, "results": single_row}
        return {"offset": 1, "limit": 1, "endOfRecords": True, "results": []}

    with patch.object(curation_gbif, "gbif_request", side_effect=fake_missing_count_terminal):
        with pytest.raises(RuntimeError, match="Truncated GBIF pagination"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    # Repeated keys even when server omits offset -> RuntimeError!
    def fake_repeated_keys(url, params, retries=3):
        return {"limit": 1, "count": 2, "endOfRecords": params["offset"] > 0, "results": single_row}

    with patch.object(curation_gbif, "gbif_request", side_effect=fake_repeated_keys):
        with pytest.raises(RuntimeError, match="Repeated or overlapping GBIF pagination keys"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    # Partially overlapping pages ([1, 2] then [2, 3] with count=4) -> RuntimeError!
    row2 = {"key": 2, "rank": "SPECIES", "canonicalName": "Mechanitis sp2", "taxonomicStatus": "ACCEPTED"}
    row3 = {"key": 3, "rank": "SPECIES", "canonicalName": "Mechanitis sp3", "taxonomicStatus": "ACCEPTED"}

    def fake_partial_overlap(url, params, retries=3):
        if params["offset"] == 0:
            return {"offset": 0, "limit": 2, "count": 4, "endOfRecords": False, "results": [single_row[0], row2]}
        return {"offset": 2, "limit": 2, "count": 4, "endOfRecords": True, "results": [row2, row3]}

    with patch.object(curation_gbif, "gbif_request", side_effect=fake_partial_overlap):
        with pytest.raises(RuntimeError, match="Repeated or overlapping GBIF pagination keys"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})

    # Intra-page duplicate key -> RuntimeError!
    with patch.object(curation_gbif, "gbif_request", return_value={
        "offset": 0, "limit": 2, "count": 2, "endOfRecords": True, "results": [single_row[0], single_row[0]]
    }):
        with pytest.raises(RuntimeError, match="Repeated or overlapping GBIF pagination keys"):
            curation_gbif.build_taxonomy_cache({"Mechanitis": 1})


def test_load_or_build_cache_rebuilds_v1_and_reuses_v2(tmp_path):
    cache_file = tmp_path / "gbif_taxonomy_cache.json"
    v1_cache = {"metadata": {}, "species": {}, "subspecies": {}, "synonyms": {}, "species_by_key": {}, "children": {}}
    cache_file.write_text(json.dumps(v1_cache), encoding="utf-8")

    rebuilt = {
        "cache_schema_version": 2,
        "metadata": {"api_built_at": "now"},
        "species": {"mechanitis polymnia": {"key": 1}},
        "subspecies": {}, "synonyms": {}, "species_by_key": {}, "children": {},
    }

    with patch.object(curation_gbif, "TAXONOMY_CACHE_FILE", cache_file), \
         patch.object(curation_gbif, "resolve_genus_keys", return_value={"Mechanitis": 1}) as mock_keys, \
         patch.object(curation_gbif, "build_taxonomy_cache", return_value=rebuilt) as mock_build:
        loaded = curation_gbif.load_or_build_cache([])
        assert mock_keys.call_count == 1
        assert mock_build.call_count == 1
        assert loaded["cache_schema_version"] == 2

        # Second call sees v2 on disk -> reuses without rebuild!
        loaded2 = curation_gbif.load_or_build_cache([])
        assert mock_build.call_count == 1
        assert loaded2["cache_schema_version"] == 2


# ── Priority 5: Accepted-subspecies typo guard ──────────────────────────────


def test_detect_subspecies_typos_skips_accepted_subspecies():
    records = (
        [{"scientific_name": "Greta morgane", "subspecies": "morgane"}] * 20
        + [{"scientific_name": "Greta morgane", "subspecies": "morganea"}] * 2  # rare valid accepted
        + [{"scientific_name": "Greta morgane", "subspecies": "morgne"}] * 2    # genuine rare typo
    )
    accepted = {("Greta morgane", "morganea")}
    typos = curation_corrections.detect_subspecies_typos(records, accepted_subspecies=accepted)
    assert ("greta morgane", "morganea") not in typos
    assert ("greta morgane", "morgne") in typos
    assert typos[("greta morgane", "morgne")][0] == "morgane"


# ── Priority 4 & Part A process_data guards & mimicry parity ────────────────


def test_mimicry_refactor_dataframe_exact_parity(monkeypatch):
    monkeypatch.setattr(pipeline, "MIMICRY_LOOKUP", {})
    monkeypatch.setattr(pipeline, "MIMICRY_PROVENANCE", {})
    dore_df = pd.DataFrame([
        ("Mechanitis", "polymnia", "polymnia", "Tiger", "Tiger"),
        ("Testus", "dimorph", "alpha", "Orange", "Blue"),
        ("Greta", "andromica", "andromica", "Clearwing", "Clearwing"),
    ], columns=["Genus", "Species", "Sub.species", "M.mimicry", "F.mimicry"])
    pipeline.build_mimicry_lookup(dore_df)

    df = pd.DataFrame([
        {"scientific_name": "Mechanitis polymnia", "genus": "Mechanitis", "species": "polymnia", "subspecies": "polymnia", "sex": "male", "taxon_rank": "SUBSPECIES"},
        {"scientific_name": "Testus dimorph", "genus": "Testus", "species": "dimorph", "subspecies": "alpha", "sex": None, "taxon_rank": "SUBSPECIES"},
        {"scientific_name": "Testus dimorph", "genus": "Testus", "species": "dimorph", "subspecies": "alpha", "sex": "female", "taxon_rank": "SUBSPECIES"},
        {"scientific_name": "Greta sp.", "genus": "Greta", "species": "sp.", "subspecies": None, "sex": None, "taxon_rank": "GENUS"},
        {"scientific_name": "Unknown species", "genus": "Unknown", "species": "sp.", "subspecies": None, "sex": None, "taxon_rank": None},
    ])

    old_out = df.apply(lambda row: pd.Series(pipeline.get_mimicry_assignment_for_row(row)), axis=1)
    new_out = pd.DataFrame([pipeline.get_mimicry_assignment_for_row(r) for r in df.to_dict("records")], index=df.index)

    for col in ("mimicry_ring", "mimicry_ring_male", "mimicry_ring_female", "assignment_level", "confidence", "source_taxon"):
        pd.testing.assert_series_equal(
            old_out.get(col).reset_index(drop=True),
            new_out.get(col).reset_index(drop=True),
            check_names=False,
        )


def test_load_sanger_data_uses_local_collection_csv_and_require_nonempty_sources(tmp_path, monkeypatch):
    local_csv = tmp_path / "sanger_collection.csv"
    local_csv.write_text(
        "CAM_ID,SPECIES,Genus,DECIMAL_LATITUDE,DECIMAL_LONGITUDE,Country\n"
        "CAM123,Mechanitis polymnia,Mechanitis,-1.0,-77.0,Ecuador\n",
        encoding="utf-8",
    )
    photo_df = pd.DataFrame(columns=["Name", "URL"])
    seen_sources = []

    real_read_csv = pd.read_csv

    def fake_read_csv(src, *args, **kwargs):
        seen_sources.append(str(src))
        if str(src) == str(local_csv):
            return real_read_csv(src, *args, **kwargs)
        return photo_df

    monkeypatch.setenv("COLLECTION_DATA_CSV", str(local_csv))
    with patch.object(pd, "read_csv", side_effect=fake_read_csv):
        df_sanger = pipeline.load_sanger_data()

    assert len(df_sanger) == 1
    assert seen_sources[0] == str(local_csv)

    # REQUIRE_NONEMPTY_SOURCES=1 fails loudly if Sanger OR GBIF is empty!
    nonempty = pd.DataFrame([{"id": "1"}])
    empty = pd.DataFrame()
    monkeypatch.setenv("REQUIRE_NONEMPTY_SOURCES", "1")
    with pytest.raises(RuntimeError, match="load_sanger_data"):
        pipeline.validate_required_sources(empty, nonempty)
    with pytest.raises(RuntimeError, match="load_gbif_bulk_download"):
        pipeline.validate_required_sources(nonempty, empty)
    # Passes when both non-empty:
    pipeline.validate_required_sources(nonempty, nonempty)
    # Corrupt / missing / empty-array GBIF file returns empty DataFrame -> caught by guard!
    for label, content in [("corrupt", "{bad json"), ("empty_array", "[]")]:
        gbif_file = tmp_path / f"gbif_{label}.json"
        gbif_file.write_text(content, encoding="utf-8")
        with patch.object(pipeline, "GBIF_BULK_FILE", str(gbif_file)):
            df_gbif = pipeline.load_gbif_bulk_download()
        assert df_gbif.empty
        with pytest.raises(RuntimeError, match="load_gbif_bulk_download"):
            pipeline.validate_required_sources(nonempty, df_gbif)


def test_digest_bound_gbif_audit_rejects_equal_count_different_ids(tmp_path):
    """Equal row count with different GBIF record IDs must never inherit stale audit metadata."""
    from scripts.spatial_qc import compute_gbif_ids_sha256
    from scripts.taxonomic_curation import load_matching_gbif_audit

    original_records = [
        {"id": f"gbif_{i}", "source": "iNaturalist" if i % 2 == 0 else "GBIF (Museums & other)"}
        for i in range(50)
    ]
    replacement_records = [
        {"id": f"other_{i}", "source": "iNaturalist" if i % 2 == 0 else "GBIF (Museums & other)"}
        for i in range(50)
    ]
    assert len(original_records) == len(replacement_records) == 50

    orig_sha = compute_gbif_ids_sha256(original_records)
    repl_sha = compute_gbif_ids_sha256(replacement_records)
    assert orig_sha != repl_sha

    audit_payload = {
        "gbif_ids_sha256": orig_sha,
        "raw_dwca_sha256": "deadbeef" * 8,
        "map_points_gbif_count": 50,
        "input_key": {
            "gbif_ids_sha256": orig_sha,
            "raw_dwca_sha256": "deadbeef" * 8,
            "gbif_after_verified_dedup": 50,
        },
        "gbif_replay_path": "Path A (pinned DOI 10.15468/dl.kmaz7q)",
        "spatial_qc": {"gbif_retained_final": 50},
        "duplicate_audit_c082": {"verified_inat_duplicates_dropped_count": 8},
    }
    audit_path = tmp_path / "gbif_qc_audit.json"
    audit_path.write_text(json.dumps(audit_payload), encoding="utf-8")

    # 1. taxonomic_curation.load_matching_gbif_audit: accepts exact digest, rejects equal-count different IDs
    matched = load_matching_gbif_audit(original_records, audit_path=audit_path)
    assert matched is not None
    assert matched["gbif_ids_sha256"] == orig_sha
    assert load_matching_gbif_audit(replacement_records, audit_path=audit_path) is None

    # Audit lacking gbif_ids_sha256 (count-only legacy file) must also be rejected
    count_only_path = tmp_path / "count_only_audit.json"
    count_only_payload = {k: v for k, v in audit_payload.items() if k != "gbif_ids_sha256"}
    count_only_path.write_text(json.dumps(count_only_payload), encoding="utf-8")
    assert load_matching_gbif_audit(original_records, audit_path=count_only_path) is None

    # 2. process_data.match_download_audit: accepts exact digest, rejects equal-count different IDs or raw file digest
    assert pipeline.match_download_audit(audit_payload, orig_sha, 50, raw_dwca_sha256="deadbeef" * 8)
    assert pipeline.match_download_audit(audit_payload, repl_sha, 50, raw_dwca_sha256="deadbeef" * 8) == {}
    assert pipeline.match_download_audit(audit_payload, orig_sha, 50, raw_dwca_sha256="cafebabe" * 8) == {}
