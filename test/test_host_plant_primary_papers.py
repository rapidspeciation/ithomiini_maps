"""Records read in primary papers: only signed rows enter, corrected as the second reader asked, and only once."""

import copy
import json
import re
import shutil
import subprocess
import sys
from collections import Counter
from pathlib import Path

import pytest

from scripts.host_plants import verify_host_plants as v
from scripts.host_plants.sources import ingest_wave2_primary as ingest

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts" / "host_plants"
ARCHIVE = v.default_archive()
needs_archive = pytest.mark.skipif(ARCHIVE is None, reason="the source papers are not on this machine")
GROUPS = ["haeterini", "heliconiini", "ithomiini"]


def load(name):
    return json.loads((SCRIPTS / name).read_text(encoding="utf-8"))


LEDGER = {record["record_id"]: record for record in load("host_plant_ledger.json")["records"]}
SIGNED = {record["second_reader"]["candidate_id"]: record for record in LEDGER.values() if record.get("second_reader")}


def files():
    return [json.loads((ARCHIVE / name).read_text(encoding="utf-8")) for name in (ingest.EXTRACTIONS, ingest.SIGNOFF)]


# --- Signoff rules, on a small made-up example -------------------------------------------------------


def example(**changes):
    row = {"candidate_id": "w2_001", "source_id": "paper", "butterfly_taxon": "Aeria olena", "host_taxon_name": "Prestonia",
           "host_taxon_rank": "genus", "extralimital": False, "evidence_level": "direct", "page_or_table": "p. 1"}
    signed = {**{key: row[key] for key in ("candidate_id", "source_id", "butterfly_taxon", "host_taxon_name",
                                           "host_taxon_rank", "extralimital")},
              "decision": "approve", "submitted_evidence_level": "direct", "final_evidence_level": "direct",
              "final_confidence": "high", "field_corrections": {}, **changes}
    return {"clades": {"Ithomiini": [row]}}, {"extractions_sha256": "abc", "rows": [signed]}


def test_an_approved_row_enters_with_its_corrections():
    extraction, signoff = example(field_corrections={"record_setting": "unknown"})
    [row] = ingest.signed_rows(extraction, signoff, "abc")
    assert (row["evidence_level"], row["record_setting"]) == ("direct", "unknown")


@pytest.mark.parametrize("decision, level, confidence", [
    ("downgrade_to_literature", "literature", "medium"), ("downgrade_to_needs_check", "needs_check", "low")])
def test_a_downgraded_row_enters_at_the_lower_level(decision, level, confidence):
    extraction, signoff = example(decision=decision, final_evidence_level=level, final_confidence=confidence)
    assert ingest.signed_rows(extraction, signoff, "abc")[0]["evidence_level"] == level


def test_a_rejected_row_never_enters():
    extraction, signoff = example(decision="reject", final_evidence_level=None, final_confidence=None)
    assert ingest.signed_rows(extraction, signoff, "abc") == []


@pytest.mark.parametrize("changes, message", [
    ({"candidate_id": "w2_999"}, "without a decision"), ({"decision": "fine"}, "unknown decision"),
    ({"decision": None}, "unknown decision"), ({"host_taxon_name": "Mandevilla"}, "another record"),
    ({"submitted_evidence_level": "literature"}, "level changed"), ({"final_evidence_level": "literature"}, "does not follow"),
    ({"field_corrections": {"colour": "red"}}, "no rule for"),
])
def test_an_unsigned_or_unclear_row_stops_the_run(changes, message):
    extraction, signoff = example(**changes)
    with pytest.raises(ValueError, match=message):
        ingest.signed_rows(extraction, signoff, "abc")


def test_a_signature_for_another_version_of_the_extraction_is_refused():
    with pytest.raises(ValueError, match="another version"):
        ingest.signed_rows(*example(), "def")


# --- The records in the ledger, against the two signed files -----------------------------------------


@needs_archive
def test_every_signed_row_of_the_groups_read_so_far_is_in_the_ledger_at_its_signed_level():
    extraction, signoff = files()
    wanted = {row["candidate_id"] for group in GROUPS for clade in ingest.GROUPS[group] for row in extraction["clades"][clade]}
    rows = {row["candidate_id"]: row for row in signoff["rows"] if row["candidate_id"] in wanted}
    assert set(SIGNED) == {name for name, row in rows.items() if row["decision"] != "reject"}
    renamed_since = {"Speyeria nokomis": "Argynnis nokomis"}
    for name, record in SIGNED.items():
        signed = rows[name]
        assert record["second_reader"]["decision"] == signed["decision"]
        butterfly = renamed_since.get(signed["butterfly_taxon"], signed["butterfly_taxon"])
        assert (record["source_id"], record["butterfly_taxon"]) == (signed["source_id"], butterfly)
        assert signed["host_taxon_name"] in (record["host_taxon_name"], record["host_plant_name_verbatim"])
        if signed["extralimital"]:
            assert record["evidence_level"] == "exclude"
        else:
            level, _reason = ingest.LOWERED_LATER.get(int(name.removeprefix("w2_")), (signed["final_evidence_level"], None))
            assert (record["evidence_level"], record["confidence"]) == (level, v.CONFIDENCE[level])


def test_a_later_review_only_lowers_a_level_and_keeps_the_signature():
    reviewed = {name: record for name, record in SIGNED.items() if record.get("later_review")}
    assert {int(name.removeprefix("w2_")) for name in reviewed} == set(ingest.LOWERED_LATER)
    order = ["needs_check", "literature", "direct"]
    for record in reviewed.values():
        assert order.index(record["evidence_level"]) < order.index(record["later_review"]["signed_level"])
        assert record["later_review"]["reason"] and record["second_reader"]["reader"]


def test_clutches_are_not_called_eggs_nor_all_said_to_reach_adulthood():
    """Hill et al. (2012, Table 3) count clutches of immature stages, collected as eggs or as caterpillars."""
    for record_id in ("primary_067", "primary_068"):
        assert "clutches of immature stages" in LEDGER[record_id]["evidence_detail"]
        assert "egg clutch" not in LEDGER[record_id]["evidence_detail"]


@needs_archive
def test_every_correction_of_the_second_reader_is_applied():
    _extraction, signoff = files()
    sources = load("source_registry.json")["sources"]
    for signed in signoff["rows"]:
        record = SIGNED.get(signed["candidate_id"])
        if not record:
            continue
        for field, value in signed["field_corrections"].items():
            if field == "doi_or_url":
                assert sources[record["source_id"]]["url"] == value
                assert value.endswith(sources[record["source_id"]]["doi"])
            elif field == "synonym_of":
                assert record["host_taxon_name"] == value
            elif field == "evidence_detail_note":
                assert "Tabla 5" not in record["page_or_table"] and "adult" not in record["evidence_detail"]
            elif field == "life_stage":
                assert record[field] == ingest.LIFE_STAGES[value]
            else:
                assert record[field] == value


@needs_archive
def test_quotations_and_files_are_the_ones_that_were_signed():
    extraction, _signoff = files()
    submitted = {row["candidate_id"]: row for rows in extraction["clades"].values() for row in rows}
    sources = load("source_registry.json")["sources"]
    for name, record in SIGNED.items():
        row, archive = submitted[name], sources[record["source_id"]]["archive"]
        assert record["verbatim_quote"].split() == row["verbatim_quote"].split()
        assert record["source_file_sha256"] == archive["sha256"] == row["source_original_sha256"]
        assert archive["text_sha256"] == row["source_file_sha256"]
        assert v.sha256(ARCHIVE / archive["file"]) == archive["sha256"]
        assert v.sha256(ARCHIVE / archive["text_file"]) == archive["text_sha256"]
        assert not record.get("table_locator_signed_by")  # would switch off the verifier's own check of the quotation


def test_no_paper_gives_the_same_pair_twice():
    keys = Counter((r["source_id"], r["butterfly_taxon"], r["host_taxon_name"], r["host_taxon_rank"])
                   for r in LEDGER.values() if not r["merged_into"] and r["evidence_level"] != "exclude")
    assert [key for key, count in keys.items() if count > 1] == []


def test_public_text_has_no_notes_meant_for_reviewers():
    for record in SIGNED.values():
        text = " ".join(filter(None, (record["evidence_detail"], record["notes_for_web_app"])))
        assert not re.search(r"Wave \d|MISSED|Guardrail|ledger|Table II|OCR|classified|JSON|->", text), record["record_id"]
        if record["record_setting"] == "captive" and record["record_id"].startswith("primary_"):
            assert record["evidence_level"] == "needs_check" and record["evidence_detail"].startswith("Captive only:")


@needs_archive
@pytest.mark.parametrize("group", GROUPS)
def test_running_a_group_again_changes_nothing(group, tmp_path):
    copied = tmp_path / "scripts" / "host_plants"
    shutil.copytree(SCRIPTS, copied, symlinks=True, ignore=shutil.ignore_patterns("*.csv", "__pycache__"))
    (tmp_path / "scripts" / "__init__.py").touch()
    subprocess.run([sys.executable, str(copied / "sources" / "ingest_wave2_primary.py"), group], check=True, capture_output=True)
    for name in ("host_plant_ledger.json", "source_registry.json", "tombstones.json"):
        assert (copied / name).read_bytes() == (SCRIPTS / name).read_bytes()


def test_a_pair_already_read_in_the_same_paper_is_updated_under_its_own_id():
    record = copy.deepcopy(LEDGER["assoc_0826"])
    row = {"candidate_id": "w2_084", "source_id": "costa_1999", "butterfly_taxon": "Mechanitis lysimnia",
           "host_taxon_name": "Solanum lycocarpum", "host_taxon_rank": "species", "evidence_level": "literature",
           "decision": "downgrade_to_literature", "corrections": {}, "page_or_table": "p. 456 (Table 1)",
           "verbatim_quote": "Mechanitis lysimnia\n   S. lycocarpum (fr)", "source_original_sha256": "0" * 64}
    records = [record]
    done = ingest.merge(records, [row], {})
    assert (done["added"], done["updated"]) == ([], ["assoc_0826"])
    assert len(records) == 1 and records[0]["evidence_level"] == "literature" and records[0]["confidence"] == "medium"
    assert records[0]["verbatim_quote"] == "Mechanitis lysimnia S. lycocarpum (fr)"


def test_the_plant_the_caterpillars_refused_is_not_a_host_record():
    """Row w2_022: larvae offered Passiflora edulis did not eat it (Arantes-Garcia et al. 2021)."""
    assert "w2_022" not in SIGNED and "primary_022" not in LEDGER
    plants = {record["host_taxon_name"] for record in LEDGER.values() if record["source_id"] == "arantes_garcia_2021"}
    assert plants == {"Passiflora misera", "Passiflora pohlii", "Passiflora suberosa"}


def test_the_united_states_record_is_kept_but_never_published():
    [record] = [record for record in LEDGER.values() if record["source_id"] == "dunford_2009"]
    assert record["butterfly_taxon"] == "Argynnis nokomis"
    assert record["butterfly_name_verbatim"] == "Speyeria nokomis"
    assert record["evidence_level"] == "exclude" and record["exclusion_reason"]


@pytest.mark.parametrize("record_id, pair, level, original", [
    ("assoc_0820", ("Hypothyris ninonia", "Solanum cernuum"), "literature", ["costa_1991"]),
    ("assoc_0832", ("Oleria aquata", "Solanum cernuum"), "literature", ["costa_1991"]),
    ("assoc_0833", ("Oleria aquata", "Solanum swartzianum"), "literature", ["costa_1991"]),
    ("assoc_0843", ("Mechanitis menapis", "Solanum quitoense"), "needs_check", ["santacruz_2019"]),
])
def test_the_four_records_the_second_reader_lowered_keep_their_ids(record_id, pair, level, original):
    record = LEDGER[record_id]
    assert (record["butterfly_taxon"], record["host_taxon_name"]) == pair
    assert (record["evidence_level"], record["original_source_id"]) == (level, original)


def test_the_original_ledger_keeps_all_its_ids():
    assert [name for name in LEDGER if name.startswith("assoc_")] == [f"assoc_{number:04d}" for number in range(1, 880)]


def test_mechanitis_on_passion_flower_stays_refuted():
    [stone] = [stone for stone in load("tombstones.json")["tombstones"]
               if (stone["butterfly_taxon"], stone["host_taxon_name"]) == ingest.REFUTED]
    assert stone["blocks_pair"] and stone["evidence_source_id"] == "giraldo_uribe_2010_jamaicense"
    assert "Castellar & Figueroa 1969" in stone["reason"]
    held = [r for r in LEDGER.values() if (r["butterfly_taxon"], r["host_taxon_name"]) == ingest.REFUTED]
    assert [(r["record_id"], r["evidence_level"]) for r in held] == [("assoc_0562", "exclude")]


def test_a_refuted_pair_that_is_still_published_stops_the_run():
    record = {**copy.deepcopy(LEDGER["assoc_0562"]), "evidence_level": "literature"}
    with pytest.raises(ValueError, match="still publish"):
        ingest.refute([record], load("tombstones.json")["tombstones"])


def test_a_refused_record_is_not_brought_back_by_a_signed_row():
    record = copy.deepcopy(LEDGER["assoc_0562"])
    row = {"candidate_id": "w2_999", "source_id": record["source_id"], "butterfly_taxon": record["butterfly_taxon"],
           "host_taxon_name": record["host_taxon_name"], "host_taxon_rank": record["host_taxon_rank"]}
    with pytest.raises(ValueError, match="bring back"):
        ingest.merge([record], [row], {})
