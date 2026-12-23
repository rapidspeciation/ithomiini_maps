"""The records added from data files, checked again from the files themselves and not through the ingestion code."""

import csv
import json
import shutil
import subprocess
import sys
from collections import Counter
from pathlib import Path

import pytest

from scripts.host_plants import verify_host_plants as v
from scripts.host_plants.sources.common import plant_taxon

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts" / "host_plants"
ARCHIVE = v.default_archive()
needs_archive = pytest.mark.skipif(ARCHIVE is None, reason="the source files are not on this machine")
INGESTS = {"borealis_acg_2025": "ingest_acg.py", "nhm_hosts": "ingest_nhm_hosts.py"}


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


def test_museum_database_does_not_overrule_doubts_of_the_catalogue():
    catalogue = {}
    for record in records_of("beccaloni_2008"):
        key = (record["butterfly_taxon"], record["host_taxon_name"])
        catalogue.setdefault(key, set()).add(record["evidence_level"])
    for record in records_of("nhm_hosts"):
        levels = catalogue.get((record["butterfly_taxon"], record["host_taxon_name"]))
        if levels and not levels & {"direct", "literature"}:
            assert record["evidence_level"] == "needs_check"
