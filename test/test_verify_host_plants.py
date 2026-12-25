"""Negative controls for the host-plant verifier: each known kind of bad record must be caught."""

import copy
import hashlib
import json
import random
import subprocess
import sys
from pathlib import Path

import pytest

from scripts.host_plants import verify_host_plants as v
from scripts.host_plants.host_plant_pipeline import build_association_outputs, preserve_map_metadata

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts" / "host_plants"
LIVE = ROOT / "public" / "data" / "host_plants"
ARCHIVE = v.default_archive()
needs_archive = pytest.mark.skipif(ARCHIVE is None, reason="the source papers are not on this machine")


@pytest.fixture(scope="module")
def real():
    """The committed ledger, and the build made from it."""
    ctx = v.Context.load(archive_dir=ARCHIVE, archive_optional=ARCHIVE is None)
    if ARCHIVE is None:
        # The verifier always needs the two data tables, so without them only the other sources can be tested.
        ctx.ledger = {i: r for i, r in ctx.ledger.items() if r["source_id"] not in (v.BOREALIS, v.NHM_HOSTS)}
    else:
        # Read the large tables once here; tests that change a file or the archive drop the copy.
        for source_id in (v.BOREALIS, v.NHM_HOSTS):
            ctx.source_table(source_id)
    tombstones = json.loads((SCRIPTS / "tombstones.json").read_text(encoding="utf-8"))["tombstones"]
    rows, taxa = build_association_outputs(list(ctx.ledger.values()), ctx.sources, tombstones)
    old = json.loads((LIVE / "host_plant_layers_manifest.json").read_text(encoding="utf-8"))
    metadata = preserve_map_metadata(taxa, old)
    return ctx, rows, {"metadata": metadata, "taxa": taxa}


@pytest.fixture
def build(real):
    """A private copy that a test may damage. edit() changes the ledger and the published row together."""
    ctx, rows, manifest = real
    ctx = copy.copy(ctx)
    ctx.ledger, ctx.sources = copy.deepcopy(ctx.ledger), copy.deepcopy(ctx.sources)
    ctx._texts, ctx._tables = {}, dict(ctx._tables)
    rows = copy.deepcopy(rows)
    by_id = {row["id"]: row for row in rows}

    def edit(record_id, **changes):
        ctx.ledger[record_id].update(changes)
        by_id[record_id].update({key: value for key, value in changes.items() if key in by_id[record_id]})
        return by_id[record_id]

    def add(copied_from, record_id, **changes):
        ctx.ledger[record_id] = {**copy.deepcopy(ctx.ledger[copied_from]), "record_id": record_id}
        row = {**copy.deepcopy(by_id[copied_from]), "id": record_id, "merged_record_ids": []}
        rows.append(row)
        by_id[record_id] = row
        return edit(record_id, **changes)

    def failures():
        return {name: count for name, count in v.verify(rows, manifest, ctx)["guardrails"].items() if count}

    build = type("Build", (), {})()
    build.ctx, build.rows, build.by_id, build.manifest = ctx, rows, by_id, copy.deepcopy(manifest)
    build.edit, build.add, build.failures = edit, add, failures
    return build


def test_the_committed_ledger_passes_every_guardrail(real):
    ctx, rows, manifest = real
    receipt = v.verify(rows, manifest, ctx)
    assert receipt["examples"] == {}
    assert receipt["passed"]


def test_the_live_file_from_before_the_rebuild_fails(real):
    ctx, _rows, _manifest = real
    live = json.loads((LIVE / "host_plant_associations.json").read_text(encoding="utf-8"))
    if "source_ledger" in live["metadata"]:
        pytest.skip("the live file has been rebuilt from the ledger")
    manifest = json.loads((LIVE / "host_plant_layers_manifest.json").read_text(encoding="utf-8"))
    receipt = v.verify(live["associations"], manifest, ctx)
    assert receipt["guardrails"]["evidence_confidence_contradiction_count"] == 300
    assert receipt["guardrails"]["tombstone_violation_count"] == 1
    assert receipt["guardrails"]["orphan_butterfly_count"] == 10
    assert receipt["verified_3tribe_coverage_score"] == 0


# --- Joins, tombstones and names -------------------------------------------------------------------


def test_tombstoned_record_cannot_return(build):
    build.ctx.ledger["assoc_0190"].update(evidence_level="literature", confidence="medium")
    build.rows.append({**build.by_id["assoc_0845"], "id": "assoc_0190", "host_taxon_name": "Solanum anceps",
                       "host_plant_species": "Solanum anceps", "evidence_level": "literature", "confidence": "medium"})
    assert build.failures()["tombstone_violation_count"] == 1


def test_tombstoned_pair_cannot_return_under_a_new_id_and_source(build):
    build.add("assoc_0846", "assoc_9001", host_taxon_name="Solanum anceps", source_id="muriel_2011")
    failures = build.failures()
    assert failures["tombstone_violation_count"] == 1
    assert "known_case_failure_count" in failures


def test_rows_scrambled_by_position_are_caught(build):
    order = [row["id"] for row in build.rows]
    shifted = order[1:] + order[:1]
    for row, other in zip(build.rows, shifted):
        row["id"] = other
    assert build.failures()["positional_join_count"] > len(build.rows) / 2


def test_row_order_does_not_change_the_result(real):
    ctx, rows, manifest = real
    shuffled = list(rows)
    random.Random(3).shuffle(shuffled)
    first, second = v.verify(rows, manifest, ctx), v.verify(shuffled, manifest, ctx)
    assert first["guardrails"] == second["guardrails"]
    assert first["clades"] == second["clades"]


def test_butterfly_name_the_app_does_not_display_is_caught(build):
    build.edit("assoc_0710", butterfly_taxon="Placidina euryanassa")
    assert build.failures()["orphan_butterfly_count"] == 1


def test_unexplained_butterfly_rename_is_caught(build):
    build.edit("assoc_0710", butterfly_taxon="Pagyris cymothoe")
    assert build.failures()["orphan_butterfly_count"] == 1


# --- Sources ---------------------------------------------------------------------------------------


def test_valid_doi_of_another_paper_is_caught(build):
    build.by_id["assoc_0589"]["doi_or_url"] = build.ctx.sources["carvalho_2021"]["url"]
    failures = build.failures()
    assert failures["citation_url_mismatch_count"] == 1
    assert "unregistered_doi_count" not in failures


@needs_archive
def test_consistent_but_wrong_source_for_an_observed_pair_is_caught(build):
    """Citation, link and hash all agree, but the paper is about another butterfly and plant."""
    paper = build.ctx.sources["tavares_2014"]
    build.edit("assoc_0845", source_id="tavares_2014", original_source_id=["tavares_2014"],
               source_file_sha256=paper["archive"]["sha256"],
               verbatim_quote=build.ctx.ledger["assoc_0589"]["verbatim_quote"])
    build.by_id["assoc_0845"].update(citation_for_ui=paper["short_citation"], source_citation=paper["full_citation"],
                                     doi_or_url=paper["url"])
    assert build.failures() == {"unbacked_observed_count": 1}


def test_unregistered_and_banned_dois_are_caught(build):
    build.edit("assoc_0002", notes_for_web_app="See 10.1234/unknown.paper for details.")
    build.edit("assoc_0004", notes_for_web_app="See 10.5555/20093181648 for details.")
    assert build.failures()["unregistered_doi_count"] == 2


def test_beccaloni_has_an_isbn_and_no_doi():
    source = json.loads((SCRIPTS / "source_registry.json").read_text(encoding="utf-8"))["sources"]["beccaloni_2008"]
    assert source["isbn"] == "978-84-935872-2-2"
    assert source["doi"] is None


def test_wikipedia_is_not_accepted(build):
    build.ctx.sources["muriel_2011"]["url"] = "https://en.wikipedia.org/wiki/Mechanitis"
    assert build.failures()["citation_url_mismatch_count"] == 10


# --- Evidence --------------------------------------------------------------------------------------


@needs_archive
def test_invented_quotation_is_caught(build):
    build.edit("assoc_0840", verbatim_quote="Mechanitis menapis larvae were abundant on Solanum hirtum at every site we visited")
    assert build.failures() == {"unbacked_observed_count": 1}


@needs_archive
def test_altered_archive_file_is_caught(build):
    build.ctx.sources["melo_freitas_2023"]["archive"]["text_sha256"] = "0" * 64
    assert build.failures() == {"unbacked_observed_count": 1}


def test_observed_from_an_abstract_is_caught(build):
    build.edit("assoc_0600", evidence_level="direct", confidence="high")
    for name in ("confidence", "confidence_bucket", "curated_confidence"):
        build.by_id["assoc_0600"][name] = "high"
    assert build.failures()["unbacked_observed_count"] == 1


def test_missing_archive_fails_unless_allowed(build):
    build.ctx.archive_dir, build.ctx.archive_optional, build.ctx._tables = None, False, {}
    assert build.failures()["unbacked_observed_count"] >= 40
    build.ctx.archive_optional = True
    # Papers may be missing on another machine. Rows read from a data table can never be accepted without it.
    assert set(build.failures()) <= {"cached_table_mismatch_count"}


def test_evidence_and_confidence_must_agree(build):
    build.by_id["assoc_0002"]["confidence"] = "high"
    assert build.failures() == {"evidence_confidence_contradiction_count": 1}


def test_captive_only_catalogue_row_cannot_be_reported(build):
    row = build.edit("assoc_0083", evidence_level="literature", confidence="medium", record_setting="unknown")
    row.update(confidence_bucket="medium", curated_confidence="medium", evidence_context="unknown")
    failures = build.failures()
    assert failures["captive_as_observed_count"] == 1
    assert failures["extralimital_covering_count"] == 1


def test_mixed_captive_and_wild_row_may_be_reported_but_not_observed(build):
    refs = build.by_id["assoc_0242"]["source_refs"]
    assert "Captive" in refs and not v.catalogue_refs_all_captive(refs)
    assert build.by_id["assoc_0242"]["evidence_level"] == "literature"
    assert build.failures() == {}
    row = build.edit("assoc_0242", evidence_level="direct", confidence="high")
    row.update(confidence_bucket="high", curated_confidence="high")
    failures = build.failures()
    assert failures["captive_as_observed_count"] == 1
    assert failures["unbacked_observed_count"] == 1


@pytest.mark.parametrize("changes", [
    {"interaction_type": "adult_nectar"},
    {"life_stage": "adult"},
    {"evidence_detail": "Adults feeding on nectar of this plant."},
])
def test_adult_or_nectar_row_is_caught(build, changes):
    build.edit("assoc_0002", **changes)
    assert build.failures()["adult_or_nectar_count"] == 1


def test_reared_to_adults_is_not_adult_feeding(build):
    build.edit("assoc_0002", evidence_detail="Caterpillars reared to adult emergence. Adults reared from pupae.")
    assert build.failures() == {}


# --- Geography -------------------------------------------------------------------------------------


@pytest.mark.parametrize("region", ["United States", "Nearctic", "New World", None])
def test_row_from_outside_the_neotropics_does_not_cover(build, region):
    build.edit("assoc_0002", country_or_region=region)
    assert build.failures() == {"extralimital_covering_count": 1}


def test_nearctic_butterfly_never_counts(build):
    before = v.verify(build.rows, build.manifest, build.ctx)["clades"]["Argynnini"]["covered"]
    build.add("assoc_0002", "assoc_9002", butterfly_taxon="Argynnis aphrodite", butterfly_tribe="Heliconiini",
              butterfly_name_verbatim="Argynnis aphrodite", host_plant_family="Violaceae")
    receipt = v.verify(build.rows, build.manifest, build.ctx)
    assert receipt["guardrails"]["extralimital_covering_count"] == 1
    assert receipt["clades"]["Argynnini"]["covered"] == before


# --- Plants ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["Solanum sp", "Solanum nr asperum", "Solanum cf. cacosmum", "Solanum spp.", "Solanum"])
def test_unidentified_plant_cannot_have_species_rank(build, name):
    build.edit("assoc_0871", host_taxon_name=name)
    assert build.failures()["malformed_species_rank_count"] == 1


def test_species_rank_is_refused_when_the_source_only_compared_the_plant(build):
    build.edit("assoc_0871", host_plant_name_verbatim="Solanum nr pectinatum")
    assert build.failures() == {"malformed_species_rank_count": 1}


def test_old_family_name_and_unusual_family_are_caught(build):
    build.edit("assoc_0002", host_plant_family="Asclepiadaceae")
    build.edit("assoc_0004", host_plant_family="Fabaceae")
    failures = build.failures()
    assert failures["unmapped_non_apg4_family_count"] == 1
    assert failures["unusual_family_not_flagged_count"] == 2


def test_signed_review_accepts_an_unusual_family(build):
    build.edit("assoc_0004", host_plant_family="Fabaceae", family_review={"reviewer": "second reader", "reason": "voucher"})
    assert build.failures() == {}


def test_repeated_pair_from_one_source_is_caught(build):
    build.add("assoc_0002", "assoc_9003")
    assert build.failures() == {"exact_duplicate_source_row_count": 1}


# --- Text ------------------------------------------------------------------------------------------


@pytest.mark.parametrize("phrase", v.INTERNAL_PHRASES)
def test_internal_note_is_caught(build, phrase):
    build.edit("assoc_0002", notes_for_web_app=f"Host use. {phrase}.")
    assert build.failures()["internal_dev_note_count"] == 1


def test_botanical_seed_is_not_an_internal_note(build):
    build.edit("assoc_0002", notes_for_web_app="Caterpillars also eat the seed pods and seedlings.")
    assert build.failures() == {}


def test_cut_off_text_is_caught(build):
    build.edit("assoc_0002", evidence_detail="Listed as a larval host in the catalogue, citing Drummond and Br")
    assert build.failures() == {"truncated_text_count": 1}


# --- Maps and published set ------------------------------------------------------------------------


def test_lost_or_emptied_map_layer_is_caught(real):
    ctx, rows, manifest = real
    manifest = copy.deepcopy(manifest)
    mapped = [taxon for taxon in manifest["taxa"] if taxon["slug"] in ctx.mapped_plants]
    manifest["metadata"]["map_metadata_generated_at"] = ctx.map_date
    for taxon in mapped:
        taxon["occurrence_count"] = ctx.mapped_plants[taxon["slug"]]
    mapped[0]["occurrence_count"] = 0
    manifest["metadata"]["occurrence_refs_by_taxon"].pop(mapped[1]["slug"])
    mapped[2]["occurrence_count"] += 1
    assert v.verify(rows, manifest, ctx)["guardrails"]["lost_map_layer_count"] == 3


def test_missing_and_unknown_records_are_caught(build):
    build.rows.pop()
    build.rows.append({**build.rows[0], "id": "assoc_9999"})
    assert build.failures()["published_set_mismatch_count"] == 2


# --- Cached tables for later waves -----------------------------------------------------------------


def cached(build, tmp_path, source_id, content, name, **row):
    # The small made-up table replaces the real one, so the real rows of that source go too.
    build.ctx.ledger = {i: record for i, record in build.ctx.ledger.items() if record["source_id"] != source_id}
    build.rows[:] = [published for published in build.rows if published["source_id"] != source_id]
    (tmp_path / name).write_text(content, encoding="utf-8")
    digest = hashlib.sha256((tmp_path / name).read_bytes()).hexdigest()
    build.ctx.archive_dir, build.ctx.archive_optional = tmp_path, True
    build.ctx._tables.pop(source_id, None)
    build.ctx.sources[source_id] = {
        "short_citation": "Cached 2025", "full_citation": "Cached (2025).", "url": "https://example.org", "doi": None,
        "archive": {"file": name, "sha256": digest, "text_file": name, "text_sha256": digest}}
    published = build.add("assoc_0002", "assoc_9004", source_id=source_id, original_source_id=[source_id],
                          butterfly_taxon="Mechanitis polymnia", butterfly_name_verbatim="Mechanitis polymnia",
                          host_taxon_name="Solanum torvum", host_plant_name_verbatim="Solanum torvum",
                          host_plant_family="Solanaceae", country_or_region="Costa Rica", **row)
    published.update(citation_for_ui="Cached 2025", source_citation="Cached (2025).", doi_or_url="https://example.org",
                     source_refs="")
    return published


BOREALIS_TABLE = 'Voucher\tHerbivore.species\tHost.species\n"01-SRNP-1"\t"Mechanitis polymnia"\t"Solanum torvum"\n' \
                 '"01-SRNP-2"\t"Mechanitis polymnia"\t"Solanum hayesii"\n'


@pytest.mark.parametrize("vouchers, count, caught", [
    (["01-SRNP-1"], 1, False), (["01-SRNP-2"], 1, True), (["99-SRNP-9"], 1, True), ([], 0, True), (["01-SRNP-1"], 5, True),
])
def test_caterpillar_vouchers_are_checked_against_the_cached_table(build, tmp_path, vouchers, count, caught):
    cached(build, tmp_path, v.BOREALIS, BOREALIS_TABLE, "TableS1.tab", source_record_ids=vouchers, voucher_count=count)
    assert build.failures() == ({"cached_table_mismatch_count": 1} if caught else {})


@pytest.mark.parametrize("location, rearing, caught", [
    ("Costa Rica", "", False), ("Trinidad & Tobago", "", False), ("Costa Rica", "Y", True), ("Costa Rica", "?", True), ("New World", "", True), ("Pakistan", "", True),
])
def test_hosts_database_rows_are_checked_against_the_cached_export(build, tmp_path, location, rearing, caught):
    record = {"HOSTS ID": "7", "Insect Genus": "Mechanitis", "Insect Species": "polymnia", "Hostplant Genus": "Solanum",
               "Hostplant Species": "torvum", "Location": location, "Lab Rearing": rearing}
    # Same nesting as the export saved for Wave 1.
    export = {"doi": "10.5519/havt50xw", "queries": {"Mechanitis": {"total": 1, "pages": [{"offset": 0, "records": [record]}]}}}
    cached(build, tmp_path, v.NHM_HOSTS, json.dumps(export), "hosts.json", source_record_ids=["7"])
    assert build.failures() == ({"cached_table_mismatch_count": 1} if caught else {})


# --- Coverage --------------------------------------------------------------------------------------


def test_score_weights_the_four_groups_equally(real):
    ctx, _rows, _manifest = real

    def row(name, **changes):
        return {"butterfly_taxon": name, "host_taxon_rank": "species", "evidence_level": "literature", **changes}

    names = {clade: next(s["name"] for s in ctx.inventory if s["clade"] == clade and s["eligible_neotropical"])
             for clade in v.DENOMINATORS}
    result = v.coverage([row(name) for name in names.values()], ctx)
    assert result["score"] == round(0.25 * (1 / 368 + 1 / 74 + 1 / 14 + 1 / 27), 6)
    ignored = [row(names["Haeterini"], evidence_level="needs_check"), row(names["Ithomiini"], host_taxon_rank="family")]
    assert v.coverage(ignored, ctx)["score"] == 0
    assert v.coverage([row(names["Haeterini"], host_taxon_rank="genus")], ctx)["clades"]["Haeterini"]["genus_only_covered"] == 1


def test_two_names_for_one_species_count_once(real):
    ctx, _rows, _manifest = real
    rows = [{"butterfly_taxon": name, "host_taxon_rank": "species", "evidence_level": "literature"}
            for name in ("Scada reckia", "Heteroscada reckia")]
    assert v.coverage(rows, ctx)["covered_species_total"] == 1


def test_a_row_that_fails_a_guardrail_does_not_cover(build):
    only = [row for row in build.rows if row["butterfly_taxon"] == "Aeria elara"]
    before = v.verify(build.rows, build.manifest, build.ctx)["covered_species_total"]
    for row in only:
        row["doi_or_url"] = "https://example.org/wrong"
    assert v.verify(build.rows, build.manifest, build.ctx)["covered_species_total"] == before - 1


def test_ablation_reports_what_a_source_adds(real):
    ctx, rows, manifest = real
    receipt = v.verify(rows, manifest, ctx, ablate=["beccaloni_2008"])
    assert receipt["passed"]
    assert receipt["ablation"]["species_lost"] > 20
    assert receipt["ablation"]["score_without"] < receipt["verified_3tribe_coverage_score"]


def test_frozen_inventory_reproduces_from_the_map_data():
    result = subprocess.run([sys.executable, str(SCRIPTS / "build_frozen_inventory.py"), "--check"],
                            capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stdout + result.stderr


def test_an_old_dore_layer_is_named_instead_of_a_changed_inventory(monkeypatch):
    """map_points_dore.json is built locally: a copy from before the curation is not a change of the inventory."""
    from scripts.host_plants import build_frozen_inventory as inventory

    read = Path.read_text

    def old_layer(path, *args, **kwargs):
        text = read(path, *args, **kwargs)
        if path.name != "map_points_dore.json":
            return text
        return json.dumps([{key: value for key, value in row.items() if key != "taxon_status"} for row in json.loads(text)])

    monkeypatch.setattr(Path, "read_text", old_layer)
    with pytest.raises(SystemExit, match="--build-dore-layer"):
        inventory.build()


def test_ledger_reproduces_from_the_raw_files_except_for_later_records(tmp_path):
    subprocess.run([sys.executable, str(SCRIPTS / "migrate_seed_to_ledger.py"), "--output-dir", str(tmp_path)], check=True,
                   capture_output=True)
    rebuilt = json.loads((tmp_path / "host_plant_ledger.json").read_text(encoding="utf-8"))["records"]
    assert len(rebuilt) == 879
    assert [record["record_id"] for record in rebuilt] == [f"assoc_{number:04d}" for number in range(1, 880)]


@needs_archive
def test_command_line_prints_only_the_score(tmp_path):
    staging = tmp_path / "staging"
    subprocess.run([sys.executable, str(SCRIPTS / "host_plant_pipeline.py"), "--staging-dir", str(staging),
                    "--preserve-manifest-from", str(LIVE / "host_plant_layers_manifest.json")], check=True, capture_output=True)
    result = subprocess.run([sys.executable, str(SCRIPTS / "verify_host_plants.py"), "--staging-dir", str(staging),
                             "--json-out", str(tmp_path / "receipt.json"), "--print-score", "--archive-optional"],
                            capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr
    receipt = json.loads((tmp_path / "receipt.json").read_text(encoding="utf-8"))
    assert float(result.stdout) == receipt["verified_3tribe_coverage_score"] > 0
    assert receipt["dropped_by_reason"]["other"] == []
