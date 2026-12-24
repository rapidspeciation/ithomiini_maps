"""Unit tests for the self-contained Wings Atlas taxonomy backbone and resolver (Wave 1)."""
from __future__ import annotations

import csv
import json
import shutil
from collections import Counter
from pathlib import Path

import pytest

from scripts.taxonomy.build_backbone import (
    EXPECTED_BOA_SHA256,
    EXPECTED_BOA_UPSTREAM_HTML_SHA256,
    build_backbone,
    load_boa_json,
    sha256_file,
)
from scripts.taxonomy.resolver import TaxonomyResolver
from scripts.taxonomy.verify_backbone_and_atlas import (
    EXPECTED_CASE_C_UNRESOLVED,
    EXPECTED_DORE_26,
    EXPECTED_TRINOMIAL_OVERRIDES,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
TAXONOMY_DIR = REPO_ROOT / "data" / "taxonomy"
BOA_JSON = Path(
    "/home/manuel/agent-work/WingsClassificator/reports/taxonomy_v07sep26_proposal/inputs/boa_taxa.json"
)


@pytest.fixture(scope="module")
def resolver() -> TaxonomyResolver:
    return TaxonomyResolver(TAXONOMY_DIR)


@pytest.fixture(scope="module")
def backbone_rows() -> list[dict[str, str]]:
    with (TAXONOMY_DIR / "backbone_taxa.csv").open(encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


@pytest.fixture(scope="module")
def synonym_rows() -> list[dict[str, str]]:
    with (TAXONOMY_DIR / "synonym_map.csv").open(encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


@pytest.fixture(scope="module")
def provisional_rows() -> list[dict[str, str]]:
    with (TAXONOMY_DIR / "provisional_taxa.csv").open(encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def test_boa_archive_checksums():
    if not BOA_JSON.exists():
        pytest.skip("Archived boa_taxa.json not present in this environment")
    assert sha256_file(BOA_JSON) == EXPECTED_BOA_SHA256
    boa = load_boa_json(BOA_JSON)
    assert boa["metadata"]["source_sha256"] == EXPECTED_BOA_UPSTREAM_HTML_SHA256
    assert len(boa["accepted_taxa"]) == 17518


def test_build_backbone_deterministic(tmp_path: Path):
    if not BOA_JSON.exists():
        pytest.skip("Archived boa_taxa.json not present in this environment")
    out_dir = tmp_path / "taxonomy"
    shutil.copytree(TAXONOMY_DIR / "sources", out_dir / "sources")
    build_backbone(BOA_JSON, out_dir)
    for fn in ("backbone_taxa.csv", "synonym_map.csv", "provisional_taxa.csv"):
        assert (out_dir / fn).read_bytes() == (TAXONOMY_DIR / fn).read_bytes(), f"Non-deterministic output in {fn}"


def test_backbone_invariants(backbone_rows):
    names = [r["scientific_name"] for r in backbone_rows]
    assert len(names) == len(set(names)), "Duplicate scientific_name in backbone_taxa.csv"
    assert len(names) >= 17517
    assert all(r["citation"].strip() for r in backbone_rows), "Empty citation in backbone_taxa.csv"

    name_set = set(names)
    # Required specialist taxa present
    for expected in [
        "Melinaea mothone",
        "Melinaea mothone mothone",
        "Melinaea mothone messenina",
        "Heliconius aoede",
        "Heliconius godmani",
        "Heliconius metharme",
        "Heliconius metis",
        "Heliconius doris",
        "Cithaerias aurora",
        "Cithaerias aurora aurora",
        "Cithaerias esmeralda",
        "Pierella keithbrowni",
        "Pierella kesselringi",
        "Pierella nice",
        "Dione vanillae incarnata",
        "Dryas iulia alcionea",
        "Agyrtidia uranophila",
        "Necyria bellona",
    ]:
        assert expected in name_set, f"Missing expected specialist taxon: {expected}"


def test_synonym_map_invariants_and_boa_citations(backbone_rows, synonym_rows):
    backbone_set = {r["scientific_name"] for r in backbone_rows}
    inputs = [r["input_name"] for r in synonym_rows]
    assert len(inputs) == len(set(inputs)), "Duplicate input_name in synonym_map.csv"

    input_set = set(inputs)
    target_set = {r["canonical_name"] for r in synonym_rows}
    assert input_set.isdisjoint(target_set), f"Cycles/chains found: {input_set & target_set}"
    assert target_set.issubset(backbone_set), f"Targets absent from backbone: {target_set - backbone_set}"

    for r in synonym_rows:
        assert r["target_backbone_citation"].strip(), f"Empty target_backbone_citation for {r['input_name']}"
        assert r["mapping_authority_citation"].strip(), f"Empty mapping_authority_citation for {r['input_name']}"

    if BOA_JSON.exists():
        boa = load_boa_json(BOA_JSON)
        boa_names = {t["name"].strip() for t in boa["accepted_taxa"]}
        for r in synonym_rows:
            if "BoA 9-III-2024" in r["target_backbone_citation"]:
                assert r["canonical_name"] in boa_names, (
                    f"False BoA 9-III-2024 citation for {r['input_name']} -> {r['canonical_name']}"
                )


def test_all_143_legacy_display_rules_covered(resolver: TaxonomyResolver):
    legacy_path = REPO_ROOT / "public" / "data" / "taxonomy_name_corrections.json"
    if not legacy_path.exists():
        pytest.skip("Legacy taxonomy_name_corrections.json already retired")
    legacy = json.loads(legacy_path.read_text(encoding="utf-8"))
    for entry in legacy["corrections"]:
        old_name = entry["old_name"]
        assert old_name in resolver.synonyms, f"Legacy display rule missing from synonym_map.csv: {old_name}"


def test_retained_color_forms_split():
    with (TAXONOMY_DIR / "retained_color_forms.csv").open(encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    counts = Counter(r["form_group"] for r in rows)
    assert counts["non_checklist_form"] == 32
    assert counts["rank_disputed_boa_subspecies"] == 8
    assert len(rows) == 40


@pytest.mark.parametrize(
    ("in_sp", "in_ssp", "exp_sp", "exp_ssp"),
    [(sp, ssp, tgt_sp, tgt_ssp) for (sp, ssp), (tgt_sp, tgt_ssp) in EXPECTED_TRINOMIAL_OVERRIDES.items()],
)
def test_11_trinomial_overrides(resolver: TaxonomyResolver, in_sp, in_ssp, exp_sp, exp_ssp):
    res = resolver.resolve(in_sp, in_ssp)
    assert res.scientific_name == exp_sp
    assert res.subspecies == exp_ssp
    assert res.taxon_status == "accepted"
    assert res.changed is True


def test_wave1_15_primary_adjudicated_taxa(resolver: TaxonomyResolver):
    expected = {
        ("Callithomia callipero", ""): ("Callithomia lenea", "agrippina"),
        ("Episcada carcinia", ""): ("Episcada sylvo", ""),
        ("Episcada helena", ""): ("Episcada salvinia", "apia"),
        ("Forbestra huallaga", ""): ("Forbestra olivencia", ""),
        ("Hypoleria mirza", ""): ("Hypoleria lavinia", ""),
        ("Hypoleria mirza", "riffarthi"): ("Hypoleria lavinia", "riffarthi"),
        ("Oleria placidina", ""): ("Oleria ilerdina", ""),
        ("Pteronymia aselliata", ""): ("Pteronymia andreas", ""),
        ("Pteronymia bueya", ""): ("Pteronymia tamina", ""),
        ("Pteronymia nepiscada", ""): ("Episcada hymenaea", "hymenaea"),
        ("Pteronymia olyrilla", ""): ("Pteronymia picta", "notilla"),
        ("Pteronymia splendida", ""): ("Pteronymia picta", "picta"),
        ("Pierella dracontis", ""): ("Pierella hyalinus", ""),
        ("Podotricha euchroia", ""): ("Podotricha judith", ""),
        ("Elzunia humboldtii", "bonplandii"): ("Elzunia bomplandii", ""),
        ("Pseudoscada timnaCOSTARICA", ""): ("Pseudoscada pusio", ""),
    }
    for (sp, ssp), (exp_sp, exp_ssp) in expected.items():
        res = resolver.resolve(sp, ssp)
        assert (res.scientific_name, res.subspecies) == (exp_sp, exp_ssp), (
            f"Mismatch for {sp} {ssp}: got {(res.scientific_name, res.subspecies)}"
        )
        assert res.taxon_status == "accepted"


def test_case_a_nominotypical_spelling_corrections(resolver: TaxonomyResolver):
    r1 = resolver.resolve("Elzunia humboldtii", "humboldtii")
    assert r1.scientific_name == "Elzunia humboldt"
    assert r1.subspecies == "humboldt"
    assert r1.subspecies_original == "humboldtii"
    assert r1.taxon_status == "accepted"

    r2 = resolver.resolve("Hyalenna perasippe", "perasippe")
    assert r2.scientific_name == "Hyalenna perasippa"
    assert r2.subspecies == "perasippa"
    assert r2.subspecies_original == "perasippe"
    assert r2.taxon_status == "accepted"


def test_case_b_repeated_epithet_drop_and_preserve(resolver: TaxonomyResolver):
    # Unsupported nominotypical epithet dropped cleanly (Podotricha judith euchroia does not exist in BoA)
    r_drop = resolver.resolve("Podotricha euchroia", "euchroia")
    assert r_drop.scientific_name == "Podotricha judith"
    assert r_drop.subspecies == ""
    assert r_drop.subspecies_original == "euchroia"
    assert r_drop.taxon_status == "accepted"
    assert r_drop.name_correction_payload()["recorded_as"] == "Podotricha euchroia euchroia"

    # Supported nominotypical epithet preserved when present in backbone
    r_keep = resolver.resolve("Laparus doris", "doris")
    assert r_keep.scientific_name == "Heliconius doris"
    assert r_keep.subspecies == "doris"
    assert r_keep.taxon_status == "accepted"

    # Valid non-nominotypical subspecies on Podotricha euchroia preserved cleanly
    r_valid_ssp = resolver.resolve("Podotricha euchroia", "caucana")
    assert r_valid_ssp.scientific_name == "Podotricha judith"
    assert r_valid_ssp.subspecies == "caucana"
    assert r_valid_ssp.taxon_status == "accepted"


@pytest.mark.parametrize(("in_sp", "in_ssp", "exp_sp", "exp_ssp"), EXPECTED_CASE_C_UNRESOLVED)
def test_case_c_8_subspecies_unresolved_combinations(resolver: TaxonomyResolver, in_sp, in_ssp, exp_sp, exp_ssp):
    res = resolver.resolve(in_sp, in_ssp)
    assert res.scientific_name == exp_sp
    assert res.subspecies == exp_ssp
    assert res.curation_status == "subspecies_unresolved"
    assert res.taxon_status == "accepted_species_subspecies_unresolved"
    assert res.changed is True


@pytest.mark.parametrize(("label", "expected"), list(EXPECTED_DORE_26.items()))
def test_all_26_dore_excluded_labels(resolver: TaxonomyResolver, label: str, expected: tuple[str, str]):
    exp_status, exp_name = expected
    res = resolver.resolve(label)
    assert res.taxon_status == exp_status
    assert res.scientific_name == exp_name


def test_all_388_dore_decisions_resolve_cleanly(resolver: TaxonomyResolver):
    dore_dec_path = REPO_ROOT / "scripts" / "dore_curation_decisions.json"
    decisions = json.loads(dore_dec_path.read_text(encoding="utf-8"))["decisions"]
    unresolved = [name for name in decisions if resolver.resolve(name).taxon_status == "unresolved"]
    assert unresolved == [], f"Unresolved Doré raw names: {unresolved}"


def test_provisional_hybrid_and_geographic_outliers(resolver: TaxonomyResolver):
    h = resolver.resolve("Heliconius hippola")
    assert h.taxon_status == "hybrid"
    assert h.curation_status == "provisional"

    o1 = resolver.resolve("Argynnis paphia")
    assert o1.taxon_status == "geographic_outlier"

    o2 = resolver.resolve("Issoria hanningtoni")
    assert o2.taxon_status == "geographic_outlier"


def test_color_form_retention(resolver: TaxonomyResolver):
    r1 = resolver.resolve("Mechanitis messenoides", "intermedia")
    assert r1.curation_status == "retained_color_form"
    assert r1.scientific_name == "Mechanitis messenoides"
    assert r1.subspecies == "intermedia"

    r2 = resolver.resolve("Heliconius doris", "f. azul")
    assert r2.curation_status == "retained_color_form"
    assert r2.subspecies == "f. azul"
