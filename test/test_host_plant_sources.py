"""The records added from data files, checked again from the files themselves and not through the ingestion code."""

import csv
import hashlib
import json
import re
import shutil
import subprocess
import sys
import zipfile
from collections import Counter
from pathlib import Path

import pytest

from scripts.host_plants import verify_host_plants as v
from scripts.host_plants.sources.common import plant_taxon

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts" / "host_plants"
ARCHIVE = v.default_archive()
needs_archive = pytest.mark.skipif(ARCHIVE is None, reason="the source files are not on this machine")
INGESTS = {"borealis_acg_2025": "ingest_acg.py", "nhm_hosts": "ingest_nhm_hosts.py",
           "mclellan_montgomery_2024": "ingest_mclellan_2024.py"}


def load(name):
    return json.loads((SCRIPTS / name).read_text(encoding="utf-8"))


LEDGER = load("host_plant_ledger.json")["records"]


def records_of(source_id):
    return [record for record in LEDGER if record["source_id"] == source_id]


@pytest.mark.parametrize("name, taxon, rank", [
    ("Solanum torvum", "Solanum torvum", "species"), ("Geonoma", "Geonoma", "genus"),
    ("Passiflora x belotii", "Passiflora", "genus"), ("Passiflora X violaceae", "Passiflora", "genus"),
    ("Solanum antillarum ?", "Solanum", "genus"), ("Solanum nr asperum", "Solanum", "genus"),
    ("Passiflora sp.", "Passiflora", "genus"), ("Passiflora mansii", "Passiflora", "genus"),
    ("Passiflora antioquensis", "Passiflora antioquiensis", "species"),
])
def test_only_certain_plant_names_get_species_rank(name, taxon, rank):
    assert plant_taxon(name)[:2] == (taxon, rank)


@needs_archive
@pytest.mark.parametrize("source_id", INGESTS)
def test_running_an_ingestion_again_changes_nothing(source_id, tmp_path):
    copy = tmp_path / "scripts" / "host_plants"
    shutil.copytree(SCRIPTS, copy, symlinks=True, ignore=shutil.ignore_patterns("*.csv", "__pycache__"))
    (tmp_path / "scripts" / "__init__.py").touch()
    subprocess.run([sys.executable, str(copy / "sources" / INGESTS[source_id])], check=True, capture_output=True)
    for name in ("host_plant_ledger.json", "source_registry.json"):
        assert json.loads((copy / name).read_text(encoding="utf-8")) == load(name)


@pytest.mark.parametrize("source_id", INGESTS)
def test_added_records_respect_tombstones_and_the_inventory(source_id):
    stones = {(stone["butterfly_taxon"], stone["host_taxon_name"]) for stone in load("tombstones.json")["tombstones"]}
    shown = {species["name"] for species in load("inventory_633_frozen.json")["species"]}
    aliases = {alias["name"]: alias["display_name"] for alias in load("butterfly_aliases.json")["aliases"]}
    records = records_of(source_id)
    assert records
    for record in records:
        names = {record["butterfly_taxon"], aliases.get(record["butterfly_taxon"])}
        assert not {(name, record["host_taxon_name"]) for name in names} & stones
        assert record["butterfly_taxon"] in shown
        assert record["original_source_id"]


@needs_archive
def test_every_guanacaste_voucher_is_used_once_and_as_the_table_gives_it():
    path = ARCHIVE / load("source_registry.json")["sources"]["borealis_acg_2025"]["archive"]["file"]
    with path.open(encoding="utf-8", newline="") as handle:
        table = {row["Voucher"]: row for row in csv.DictReader(handle, delimiter="\t")}
    records = records_of("borealis_acg_2025")
    used = Counter(voucher for record in records for voucher in record["source_record_ids"])
    assert set(used.values()) == {1}
    for record in records:
        rows = [table[voucher] for voucher in record["source_record_ids"]]
        assert {row["Herbivore.species"] for row in rows} == {record["butterfly_name_verbatim"]}
        assert {row["Host.species"] for row in rows} == {record["host_plant_name_verbatim"]}
        assert {row["Host.family"] for row in rows} == {record["host_plant_family"]}
        assert record["voucher_count"] == len(rows)
        assert record["has_barcode"] == sum(row["LEP.BIN"].startswith("BOLD") for row in rows)
        assert record["has_parasitoid"] == sum(row["Parasite.subfamily"] not in ("", "NA") for row in rows)
        assert sum(record["iden_basis"].values()) == len(rows)
        assert record["evidence_detail"].startswith("Caterpillar found on this plant in the field")
        if any(character.isdigit() for character in record["host_plant_name_verbatim"]):
            assert record["host_taxon_rank"] != "species"


@needs_archive
def test_no_guanacaste_voucher_of_a_displayed_butterfly_is_left_out():
    path = ARCHIVE / load("source_registry.json")["sources"]["borealis_acg_2025"]["archive"]["file"]
    known = {s["name"] for s in load("inventory_633_frozen.json")["species"]} | {
        a["name"] for a in load("butterfly_aliases.json")["aliases"]}
    with path.open(encoding="utf-8", newline="") as handle:
        expected = {row["Voucher"] for row in csv.DictReader(handle, delimiter="\t") if row["Herbivore.species"] in known}
    assert {voucher for record in records_of("borealis_acg_2025") for voucher in record["source_record_ids"]} == expected


@needs_archive
def test_museum_database_records_match_the_export_and_stay_reported_at_most():
    path = ARCHIVE / load("source_registry.json")["sources"]["nhm_hosts"]["archive"]["file"]
    export = {row["HOSTS ID"]: row for row in v.hosts_rows(json.loads(path.read_text(encoding="utf-8")))}
    records = records_of("nhm_hosts")
    used = Counter(number for record in records for number in record["source_record_ids"])
    assert set(used.values()) == {1}
    for record in records:
        rows = [export[number] for number in record["source_record_ids"]]
        assert record["evidence_level"] in {"literature", "needs_check"}
        for row in rows:
            assert f"{row['Insect Genus']} {row['Insect Species']}" == record["butterfly_name_verbatim"]
            assert f"{row['Hostplant Genus']} {row['Hostplant Species']}".strip() == record["host_plant_name_verbatim"]
            assert row["Location"] in v.NEOTROPICAL_REGIONS | {"New World"}
            if row["Lab Rearing"] or row["Location"] == "New World":
                assert record["evidence_level"] == "needs_check"
    neotropical = [row for row in export.values() if row["Location"] in v.NEOTROPICAL_REGIONS]
    assert len(neotropical) == 769
    assert not [number for number in used if export[number]["Location"] in {"USA", "Nearctic", "Europe", "India"}]


@needs_archive
def test_museum_subspecies_are_filed_under_the_species_the_checklist_gives():
    path = ARCHIVE / load("source_registry.json")["sources"]["nhm_hosts"]["archive"]["file"]
    export = {row["HOSTS ID"]: row for row in v.hosts_rows(json.loads(path.read_text(encoding="utf-8")))}
    moved = {alias["name"]: alias["display_name"] for alias in load("butterfly_aliases.json")["aliases"]
             if len(alias["name"].split()) == 3}
    assert moved["Pteronymia obscurata agalla"] == "Pteronymia aletta"
    found = Counter()
    for record in records_of("nhm_hosts"):
        for number in record["source_record_ids"]:
            row = export[number]
            name = f"{row['Insect Genus']} {row['Insect Species']} {row['Insect Subspecies']}"
            if name in moved:
                assert record["butterfly_taxon"] == moved[name]
                assert record["butterfly_subspecies_verbatim"] == row["Insect Subspecies"]
                found[name] += 1
            else:
                assert "butterfly_subspecies_verbatim" not in record
    assert dict(found) == {"Pteronymia obscurata agalla": 1, "Ithomia iphianassa heraldica": 5,
                           "Oleria ilerda agarista": 3, "Ceratinia tutia poecila": 1, "Greta diaphana cubana": 2}


def test_the_cuban_butterfly_is_covered_only_by_its_record_from_cuba():
    by_number = {number: record for record in records_of("nhm_hosts") for number in record["source_record_ids"]}
    cuba, elsewhere = by_number["83895"], by_number["83894"]
    live = json.loads((ROOT / "public/data/host_plants/host_plant_associations.json").read_text(encoding="utf-8"))
    shown = {row["id"]: row for row in live["associations"] if row["butterfly_taxon"] == "Greta cubana"}
    assert set(shown) == {cuba["record_id"], elsewhere["record_id"]} == {"hosts_0297", "hosts_0298"}
    for record in (cuba, elsewhere):
        assert record["butterfly_taxon"] == "Greta cubana" and record["country_or_region"] == "Neotropics"
        assert shown[record["record_id"]]["butterfly_name_verbatim"] == "Greta diaphana cubana"
    assert (cuba["host_taxon_name"], cuba["evidence_level"], cuba["confidence"], cuba["source_location_verbatim"]) == (
        "Cestrum diurnum", "literature", "medium", "Cuba")
    assert (elsewhere["host_taxon_name"], elsewhere["evidence_level"], elsewhere["confidence"],
            elsewhere["source_location_verbatim"]) == ("Cestrum", "needs_check", "low", "Ecuador")
    assert "a country other than Cuba" in elsewhere["evidence_detail"]
    assert "a country other than Cuba" not in cuba["evidence_detail"]


def test_museum_country_names_stay_in_the_ledger():
    for record in records_of("nhm_hosts"):
        assert record["country_or_region"] == (
            "New World" if record["source_location_verbatim"] == "New World" else "Neotropics")
        assert record["source_location_verbatim"]
    live = json.loads((ROOT / "public/data/host_plants/host_plant_associations.json").read_text(encoding="utf-8"))
    shown = Counter(row["country_or_region"] for row in live["associations"] if row["source_id"] == "nhm_hosts")
    assert set(shown) <= {"Neotropics", "New World", "Neotropics; New World"} and shown["Neotropics"] > 500
    assert not any("source_location_verbatim" in row for row in live["associations"])


def test_an_unconfirmed_butterfly_name_needs_checking():
    records = [record for record in LEDGER if record["butterfly_name_verbatim"] == "Pierella helvetia"]
    assert len(records) == 4
    for record in records:
        assert record["evidence_level"] == "needs_check" and "provisional" in record["evidence_detail"]


def test_museum_database_does_not_overrule_doubts_of_the_catalogue():
    catalogue = {}
    for record in records_of("beccaloni_2008"):
        key = (record["butterfly_taxon"], record["host_taxon_name"])
        catalogue.setdefault(key, set()).add(record["evidence_level"])
    for record in records_of("nhm_hosts"):
        levels = catalogue.get((record["butterfly_taxon"], record["host_taxon_name"]))
        if levels and not levels & {"direct", "literature"}:
            assert record["evidence_level"] == "needs_check"


def sheet_rows(path):
    """Cells of a one-sheet workbook as {row number: [cell, ...]}, read with plain pattern matching."""
    with zipfile.ZipFile(path) as book:
        strings = [re.sub(r"<[^>]+>", "", item).replace("&amp;", "&").replace("\xa0", " ") for item in
                   re.findall(r"<si>(.*?)</si>", book.read("xl/sharedStrings.xml").decode("utf-8"), re.S)]
        sheet = book.read("xl/worksheets/sheet1.xml").decode("utf-8")
    rows = {}
    for number, body in re.findall(r'<row r="(\d+)"[^>]*>(.*?)</row>', sheet, re.S):
        cells = re.findall(r'<c r="[A-Z]+\d+"([^>/]*)>.*?<v>(.*?)</v>', body, re.S)
        rows[int(number)] = [strings[int(value)] if 't="s"' in kind else value for kind, value in cells]
    return rows


@needs_archive
def test_heliconiini_tables_are_copied_row_by_row_and_never_observed():
    source = load("source_registry.json")["sources"]["mclellan_montgomery_2024"]
    files = {"Host_plants.xlsx": source["archive"], "Panama_data.xlsx": source["more_files"][0]}
    tables = {}
    for name, entry in files.items():
        assert hashlib.sha256((ARCHIVE / entry["file"]).read_bytes()).hexdigest() == entry["sha256"]
        tables[name] = sheet_rows(ARCHIVE / entry["file"])
    cited = {"kozak_2016": "Kozak, K. M. (2016)", "benson_1975": "Benson", "ulmer_macdougal_2004": "Ulmer"}
    records = records_of("mclellan_montgomery_2024")
    used = Counter(number for record in records for number in record["source_record_ids"])
    assert set(used.values()) == {1}
    for record in records:
        assert record["evidence_level"] in {"literature", "needs_check"}
        assert "mclellan_montgomery_2024" not in record["original_source_id"]
        references = set()
        for locator in record["source_record_ids"]:
            name, number = locator.split(" row ")
            row = tables[name][int(number)]
            if name == "Panama_data.xlsx":
                assert record["butterfly_name_verbatim"].split()[1] == row[0]
                assert record["egg_or_larva_count"] == int(row[4])
                assert record["original_source_id"] == ["merrill_2013"]
                plant = row[5]
            else:
                genus, epithet = record["butterfly_name_verbatim"].split()
                assert row[0] == genus and re.split("[ _]", row[1])[0] == epithet
                references |= {source_id for source_id, start in cited.items() if row[3].startswith(start)}
                plant = row[2]
            assert plant != "NA"
            assert record["host_plant_name_verbatim"] == (plant if plant in {"Dilkea", "Croton"} else f"Passiflora {plant}")
        assert not references or references == set(record["original_source_id"])


def test_heliconiini_table_without_places_counts_only_for_neotropical_butterflies():
    from scripts.host_plants.sources.ingest_mclellan_2024 import NEARCTIC_BUTTERFLIES

    assert {"Dione juno", "Dione moneta", "Dione vanillae", "Dryas iulia", "Heliconius charithonia"} < NEARCTIC_BUTTERFLIES
    levels = Counter()
    for record in records_of("mclellan_montgomery_2024"):
        if record["page_or_table"] == "Panama_data.xlsx":
            assert record["country_or_region"] == "Panama"
            continue
        nearctic = record["butterfly_taxon"] in NEARCTIC_BUTTERFLIES
        counts = record["evidence_level"] == "literature"
        levels[nearctic, counts] += 1
        assert record["country_or_region"] == ("Neotropics" if counts else "Unknown")
        assert ("extends into the Nearctic" in record["evidence_detail"]) == nearctic
        assert ("strictly Neotropical distribution" in record["evidence_detail"]) == counts
    assert not levels[True, True] and levels[True, False] and levels[False, True]
    covered = {record["butterfly_taxon"] for record in LEDGER
               if record["evidence_level"] in {"direct", "literature"} and record["host_taxon_rank"] != "family"}
    assert NEARCTIC_BUTTERFLIES <= covered


@needs_archive
def test_refiling_a_record_keeps_every_id(tmp_path):
    """With the older name still in the ledger, running the ingestion again changes that record and renumbers nothing."""
    copy = tmp_path / "scripts" / "host_plants"
    shutil.copytree(SCRIPTS, copy, symlinks=True, ignore=shutil.ignore_patterns("*.csv", "__pycache__"))
    (tmp_path / "scripts" / "__init__.py").touch()
    ledger = load("host_plant_ledger.json")
    [record] = [record for record in ledger["records"] if record.get("source_record_ids") == ["88328"]]
    record.update(butterfly_taxon="Pteronymia obscuratus")
    (copy / "host_plant_ledger.json").write_text(json.dumps(ledger), encoding="utf-8")
    subprocess.run([sys.executable, str(copy / "sources" / "ingest_nhm_hosts.py")], check=True, capture_output=True)
    assert json.loads((copy / "host_plant_ledger.json").read_text(encoding="utf-8")) == load("host_plant_ledger.json")


def test_records_with_only_the_catalogues_references_cite_the_catalogue():
    by_id = {record["record_id"]: record for record in LEDGER}
    for record_id in ("assoc_0559", "assoc_0593", "assoc_0616"):
        assert by_id[record_id]["source_id"] == "beccaloni_2008"
        assert "giraldo_uribe_2012" not in by_id[record_id]["original_source_id"]
    for record_id in ("assoc_0875", "assoc_0876"):
        assert (by_id[record_id]["source_id"], by_id[record_id]["evidence_level"]) == ("giraldo_uribe_2012", "needs_check")
        assert "not verified against the original article" in by_id[record_id]["evidence_detail"]


def test_the_broad_julia_heliconian_keeps_the_name_it_was_recorded_under():
    [alias] = [alias for alias in load("butterfly_aliases.json")["aliases"] if alias["name"] == "Dryas moderata"]
    assert (alias["display_name"], alias["alias_type"]) == ("Dryas iulia", "wings_atlas_display_concept")
    ids = {record["record_id"] for record in LEDGER if record["butterfly_name_verbatim"] == "Dryas moderata"}
    assert ids == {f"acg_{number:04d}" for number in (43, 44, 46, *range(48, 55))}


def test_doubtful_heliconiini_rows_do_not_count():
    levels = {}
    for record in records_of("mclellan_montgomery_2024"):
        if record["original_source_id"] == ["benson_1975"]:
            levels.setdefault(record["butterfly_taxon"], set()).add(record["evidence_level"])
        if record["host_taxon_name"] == "Croton":
            assert record["evidence_level"] == "needs_check"
    for name in ("Podotricha telesiphe", "Eueides lampeto", "Eueides lineata", "Eueides procula"):
        assert levels[name] == {"needs_check"}
