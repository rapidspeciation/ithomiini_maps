#!/usr/bin/env python3
"""Add the Neotropical records of HOSTS, the Natural History Museum's caterpillar host-plant database (CC0).

    python3 scripts/host_plants/sources/ingest_nhm_hosts.py

HOSTS lists pairs from about 1,600 publications without naming them, so its records are Reported at most. Run this after
migrate_seed_to_ledger.py: pairs that the Beccaloni et al. (2008) catalogue doubts stay doubtful here.

HOSTS files some subspecies under a species they no longer belong to. The three-word names in butterfly_aliases.json say
where those records go. Its country names are often wrong, so they stay in the ledger (source_location_verbatim) and the
app shows only the region.
"""

from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from scripts.host_plants.sources.common import Ingest, archived, plant_taxon  # noqa: E402
from scripts.host_plants.verify_host_plants import NEOTROPICAL_REGIONS, USUAL_FAMILIES, hosts_rows  # noqa: E402

SOURCE_ID = "nhm_hosts"
EXPORT, EXPORT_SHA256 = "nhm_hosts_3tribes_raw.json", "ba7b13a44d6119ae48b9fbc5f5703f4b571a3ff5a465ec7ad479e5862cc6e9c9"
DOI = "10.5519/havt50xw"
BROAD = {"New World"}
OUT_OF_RANGE = "HOSTS gives a country where this butterfly is not known."
CATALOGUE = "beccaloni_2008"

# Family names used by HOSTS and their current (APG IV) names.
FAMILY = {
    "Asclepiadaceae": "Apocynaceae", "Compositae": "Asteraceae", "Cruciferae": "Brassicaceae", "Gramineae": "Poaceae",
    "Leguminosae (C)": "Fabaceae", "Leguminosae (M)": "Fabaceae", "Leguminosae (P)": "Fabaceae", "Palmae": "Arecaceae",
    "Tiliaceae": "Malvaceae", "Turneraceae": "Passifloraceae",
}
# The old Flacourtiaceae were divided, so the genus decides.
FLACOURTIACEAE = {"Flacourtia": "Salicaceae", "Homalium": "Salicaceae", "Xylosma": "Salicaceae"}
# Butterflies the Butterflies of America checklist gives for one country only. HOSTS records from elsewhere need checking.
ENDEMIC = {"Greta cubana": "Cuba"}


def family_of(row: dict) -> str:
    old = row["Hostplant Family"]
    return FLACOURTIACEAE[row["Hostplant Genus"]] if old == "Flacourtiaceae" else FAMILY.get(old, old)


def catalogue_pairs(ingest: Ingest) -> dict[tuple[str, str], list[dict]]:
    pairs = defaultdict(list)
    for record in ingest.other:
        if record["source_id"] == CATALOGUE:
            pairs[(ingest.concept(record["butterfly_taxon"]), record["host_taxon_name"])].append(record)
    return pairs


def catalogue_entries(ingest: Ingest, catalogue: dict, name: str, host: str) -> list[dict]:
    """Catalogue records of a pair, also under the species HOSTS names: the catalogue files these subspecies the same way."""
    species = " ".join(name.split()[:2])
    return [record for concept in dict.fromkeys((ingest.concept(name), ingest.concept(species)))
            for record in catalogue.get((concept, host), [])]


def main() -> None:
    path = archived(EXPORT, EXPORT_SHA256)
    ingest = Ingest(SOURCE_ID, "hosts")
    catalogue = catalogue_pairs(ingest)
    rows = {row["HOSTS ID"]: row for row in hosts_rows(json.loads(path.read_text(encoding="utf-8")))}
    groups = defaultdict(list)
    for number, row in sorted(rows.items(), key=lambda item: int(item[0])):
        name = f"{row['Insect Genus']} {row['Insect Species']}".strip()
        with_subspecies = f"{name} {row['Insect Subspecies']}"
        if with_subspecies in ingest.aliases:
            name = with_subspecies
        location = row["Location"]
        if location not in NEOTROPICAL_REGIONS | BROAD:
            ingest.skip("outside the Neotropics", location)
            continue
        butterfly = ingest.butterfly(name)
        if not butterfly:
            ingest.skip("butterfly not displayed by the app or not certain", name)
            continue
        plant = f"{row['Hostplant Genus']} {row['Hostplant Species']}".strip()
        family = family_of(row)
        host, rank, note = plant_taxon(plant) if plant else (family, "family", None)
        doubts = []
        setting = {"": "unknown", "Y": "captive"}.get(row["Lab Rearing"], "unknown")
        if row["Lab Rearing"]:
            doubts.append("HOSTS marks this as a laboratory rearing." if setting == "captive"
                          else "HOSTS marks this as a possible laboratory rearing.")
        if ingest.aliases.get(name, {}).get("provisional"):
            doubts.append("The butterfly's name still has to be confirmed.")
        if location in BROAD:
            doubts.append(f"HOSTS gives the place only as {location}.")
        if "?" in plant:
            doubts.append("HOSTS marks the plant name as uncertain.")
        if family not in USUAL_FAMILIES[ingest.inventory[butterfly]["clade"]]:
            doubts.append(f"{family} is an unusual plant family for this butterfly group.")
        if location not in BROAD and ENDEMIC.get(butterfly, location) != location:
            doubts.append(OUT_OF_RANGE)
        listed = catalogue_entries(ingest, catalogue, name, host)
        if listed and all(record["evidence_level"] not in {"direct", "literature"} for record in listed):
            doubts.append("The Beccaloni et al. (2008) catalogue has this pair only as a captive or doubtful record.")
        groups[(name, plant, family, host, rank, note, setting, tuple(doubts))].append(row)

    for (name, plant, family, host, rank, note, setting, doubts), found in groups.items():
        butterfly = ingest.butterfly(name)
        genus, epithet, *subspecies = name.split()
        places = list(dict.fromkeys(row["Location"] for row in found))
        ids = [row["HOSTS ID"] for row in found]
        detail = "Listed as a caterpillar host plant in the HOSTS database of the Natural History Museum, London"
        if ingest.aliases.get(name, {}).get("provisional"):
            detail += (f", under the name {name}. That name is not in the Butterflies of America checklist, so filing it "
                       f"under {butterfly} is provisional")
        if OUT_OF_RANGE in doubts:
            detail += (f". HOSTS gives a country other than {ENDEMIC[butterfly]}, the only place the Butterflies of America "
                       f"checklist gives for {butterfly}, so the butterfly or the place is probably wrong")
        ingest.add(
            butterfly=butterfly, verbatim_butterfly=f"{genus} {epithet}", subspecies=" ".join(subspecies) or None,
            host=host, rank=rank, family=family, verbatim_host=plant,
            level="needs_check" if doubts else "literature", notes=[*([note] if note else []), *doubts],
            country_or_region="; ".join(dict.fromkeys(place if place in BROAD else "Neotropics" for place in places)),
            source_location_verbatim="; ".join(places), life_stage="unspecified", record_setting=setting,
            evidence_detail=f"{detail}.",
            source_refs=f"HOSTS record{'s' if len(ids) > 1 else ''} {', '.join(ids)}.",
            claim_check="source_table", source_record_ids=ids,
            also_reported_by=[CATALOGUE] if catalogue_entries(ingest, catalogue, name, host) else [],
        )

    ingest.finish({
        "short_citation": "Robinson et al. 2023 (HOSTS)",
        "full_citation": "Robinson, G. S., Ackery, P. R., Kitching, I., Beccaloni, G. W. & Hernández, L. M. (2023). HOSTS - "
                         f"a Database of the World's Lepidopteran Hostplants. Natural History Museum. https://doi.org/{DOI}",
        "type": "database",
        "doi": DOI,
        "url": f"https://doi.org/{DOI}",
        "license": "CC0",
        "attribution": "HOSTS, Natural History Museum, London (CC0).",
        "note": "Shares an author and probably many references with Beccaloni et al. (2008), so agreement between the two "
                "is not independent confirmation. HOSTS does not name the publication behind each record. "
                "Its place names are not always reliable: some butterflies known only from Brazil are listed for Ecuador. "
                "The app therefore gives only the region.",
        "archive": {
            "file": EXPORT, "sha256": EXPORT_SHA256, "text_file": EXPORT, "text_sha256": EXPORT_SHA256,
            "text_note": "Records of 86 butterfly genera and older genus names, from the museum's data portal.",
            "retrieved_from": "https://data.nhm.ac.uk, resource 877f387a-36a3-486c-a0c1-b8d5fb69f85a",
            "retrieved_on": "2026-12-23",
        },
        "link_status": "blocks automated checks (403); identifier registered",
        "link_checked_on": "2026-12-23",
    })


if __name__ == "__main__":
    main()
