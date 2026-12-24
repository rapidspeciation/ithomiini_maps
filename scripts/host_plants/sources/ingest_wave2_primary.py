#!/usr/bin/env python3
"""Add host records read in primary papers, only as far as a second reader signed them.

    python3 scripts/host_plants/sources/ingest_wave2_primary.py haeterini
    python3 scripts/host_plants/sources/ingest_wave2_primary.py heliconiini
    python3 scripts/host_plants/sources/ingest_wave2_primary.py ithomiini

Two files are read together: the extraction (124 rows) and the second reader's decisions. A row without a decision
stops the run, a rejected row is never written, and every correction is applied. A pair the ledger already holds from
the same paper is updated under its own record_id; it is never added twice. Running a group again changes nothing.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from collections import Counter
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from scripts.host_plants.sources.common import (  # noqa: E402
    ADDED_SOURCES, ARCHIVE, CONFIDENCE, archived, load, plant_taxon, save, sha256)

EXTRACTIONS, EXTRACTIONS_SHA256 = (
    "wave2_primary_extractions.json", "bb124a188a698cca625c447d140b5e9ac99cbdcb1b3ca0d4d6c9f2506cbc7910")
SIGNOFF, SIGNOFF_SHA256 = (
    "wave2_second_reader_signoff.json", "a6cf76fa9cfbc2b0f939a3b23e2691568e388a1171460e837b541c8d93800586")
GROUPS = {"haeterini": ("Haeterini",), "heliconiini": ("Heliconiini_ss", "Argynnini"), "ithomiini": ("Ithomiini",)}
READ_ON = "2026-12-23"

# What each decision may do to the level the first reader gave.
DECISIONS = {"approve": None, "downgrade_to_literature": "literature", "downgrade_to_needs_check": "needs_check"}
# Corrections that go straight into the record. The others are handled by name below; an unknown one stops the run.
FIELD_CORRECTIONS = {"record_setting", "original_source_id", "life_stage", "evidence_detail"}
OTHER_CORRECTIONS = {"doi_or_url", "synonym_of", "evidence_detail_note"}
LIFE_STAGES = {"egg_and_larva": "egg and larva", "immature": "egg or larva", "oviposition": "egg", "egg": "egg",
               "larva": "larva"}

# The name the paper prints, where it is not the one the app displays. Each needs an entry in butterfly_aliases.json.
PRINTED_BUTTERFLY = {("silva_2006_agraulis", "Dione vanillae"): "Agraulis vanillae",
                     ("dellerba_2005", "Dione vanillae"): "Agraulis vanillae",
                     ("gilbert_1991", "Heliconius charithonia"): "Heliconius charitonia",
                     ("dunford_2009", "Argynnis nokomis"): "Speyeria nokomis"}

LICENSES = {"farfan_2022": "CC BY 4.0"}
BLOCKED = "blocks automated checks (403); identifier registered"
OPENS = {"farfan_2022", "silva_2006_agraulis", "kaminski_2008_dione_moneta", "silva_2008_dryadula", "barao_moreira_2010",
         "barao_2015_sara", "vasconcelos_2026_pygmalion", "arantes_garcia_2021", "dellerba_2005"}
TRAIL = {
    "constantino_1993": ("Constantino 1993", "escalante_arteaga_2026"),
    "constantino_1997": ("Constantino 1997", "giraldo_uribe_2010_jamaicense"),
    "costa_1991": ("Costa 1991", "costa_1999"),
    "emmel_1970": ("Emmel et al. 1970", "dunford_2009"),
    "freitas_brown_2005": ("Freitas & Brown 2005", "freitas_2026_sylphis"),
    "gilbert_1982a": ("Gilbert 1982a", "gilbert_1991"),
    "longino_1984": ("Longino 1984", "gilbert_1991"),
    "mcclure_elias_2017_zjls": ("McClure & Elias 2017", "mcclure_elias_2016"),
    "robinson_2002": ("Robinson et al. 2002", "dunford_2009"),
    "scott_1986a": ("Scott 1986a", "dunford_2009"),
    "scott_mattoon_1981": ("Scott & Mattoon 1981", "dunford_2009"),
    "willmott_mallet_2004": ("Willmott & Mallet 2004", "mcclure_elias_2016"),
    "willmott_pers_comm": ("Willmott pers. comm.", "mcclure_elias_2016"),
}

# Text the app shows, as (detail, note). The extraction's own wording is for reviewers and is not published.
RS = "Rio Grande do Sul, Brazil."
SIRENA = "Sirena, Corcovado National Park, Costa Rica."
CAUCA = "Finca Bellavista, Cajibío, Cauca, Colombia."
EGG_STUDY = ("Listed as a host plant from the authors' own study of eggs. The paper does not say whether the eggs on this "
             "plant were laid in the field or in an insectary.")
BENSON = "Egg laying on this plant in Brazil, reported by Benson et al. (1975) and cited here."
NURSERY = "Captive only: caterpillars from a butterfly nursery ate this plant in a laboratory trial."
COMMUNITY = "Listed as a host plant in a table of the local butterfly community."
MELINAEA_TRIAL = ("Captive only: caterpillars were reared on this plant in an experiment. This butterfly has not been found "
                  "on it in the field.")
PERU = "North-eastern Peru."
TEXT: dict[int, tuple[str, str | None]] = {
    1: ("Eggs found on this plant in the field and reared to adults on its leaves.", "Finca Las Piedras, Madre de Dios, Peru."),
    2: ("Egg found on this plant in the field and reared to an adult on its leaves.", "Finca Las Piedras, Madre de Dios, Peru."),
    3: ("Egg found on this plant in the field and reared to an adult on its leaves.", "Finca Las Piedras, Madre de Dios, Peru."),
    4: ("Egg laid on an unidentified Spathiphyllum, reported by Constantino (1993) and cited here.",
        "Puerto Nariño, Colombia."),
    5: ("Captive only: an egg laid on another Spathiphyllum was reared on leaves of this plant, according to Constantino "
        "(1993).", None),
    6: ("A wild female was seen laying an egg on this plant, and the caterpillar was reared to an adult on its leaves.",
        "Rain forest beside Braulio Carrillo National Park, Limón, Costa Rica."),
    7: ("Eggs, caterpillars and pupae collected on this plant in the field; six reared to adults.",
        "Pacaychacra, Arequipa, Peru."),
    8: ("Eggs and caterpillars collected on cultivated plants of this species and reared on it.", f"Porto Alegre, {RS}"),
    9: ("Eggs and caterpillars collected on this plant and reared on it.",
        f"Parque Estadual do Turvo, and cultivated plants in Porto Alegre, {RS}"),
    10: ("Captive only: adults laid eggs in an insectary and the caterpillars were reared on this plant.",
         f"Adults caught in Eldorado do Sul, {RS}"),
    11: ("Eggs and caterpillars collected on this plant in the field and reared on it.",
         f"Maquiné, São Francisco de Paula and Viamão, {RS}"),
    12: ("Eggs and caterpillars collected on this plant in the field and reared on it.", "Quatro Barras, Paraná, Brazil."),
    13: ("The authors saw this butterfly use the plant in the field, but do not say which stages they found.",
         "Santa Catarina, Brazil."),
    14: ("Wild females were seen laying eggs on this plant, and eight of the eggs were reared to adults on it.",
         "Finca Tirimbina, Heredia, Costa Rica."),
    15: ("Captive only: a wild-caught female laid eggs in an insectary and the caterpillars were reared on this plant.",
         "Santarém, Pará, Brazil."),
    16: (BENSON, None), 17: (BENSON, None), 18: (BENSON, None),
    19: (NURSERY, None), 20: (NURSERY, None), 21: (NURSERY, None),
    **{number: (EGG_STUDY, RS) for number in range(23, 48)},
    41: (EGG_STUDY, f"{RS} The authors found eggs of this butterfly only on this plant there."),
    48: ("", SIRENA),  # the second reader wrote the sentence shown
    49: ("Captive only: caterpillars can be reared on this plant, but females refuse to lay eggs on it.", SIRENA),
    50: ("Eggs or caterpillars found on wild shoots of this plant in repeated surveys.", SIRENA),
    51: ("Named as this butterfly's host plant in a summary of the local butterfly community.", SIRENA),
    52: ("Named as this butterfly's host plant in a summary of the local butterfly community.", SIRENA),
    53: ("Named as this butterfly's only host plant at the study site, where the plant grew in a garden.", SIRENA),
    54: ("Captive only: egg laying seen in a greenhouse.", None),
    55: ("Caterpillars moved onto this plant from a neighbouring one in a garden. Eggs are apparently never laid on it.",
         SIRENA),
    56: ("Named as a minor host plant of this butterfly at the study site.", SIRENA),
    57: (COMMUNITY, SIRENA), 58: (COMMUNITY, SIRENA), 59: (COMMUNITY, SIRENA),
    60: ("Host plant records from the United States, cited from earlier works.", None),
    61: ("Caterpillars collected on this plant in the field and reared to adults. Egg laying was also seen.",
         "Yanayacu Biological Station, Napo, Ecuador. The plant was identified only to genus."),
    62: ("Ten egg clutches found on this plant in the field. Some reached adulthood there and others in the laboratory.",
         CAUCA),
    63: ("Two hundred eggs found on this plant in the field. Some reached adulthood there and others in the laboratory.",
         CAUCA),
    64: ("The paper says the host plant is unknown and infers this genus from related butterflies.", None),
    67: ("Six clutches of immature stages found on this plant in the field. Separately, the paper reports caterpillars "
         "reared to adulthood on it.", "Eastern Ecuador."),
    68: ("Eight clutches of immature stages found in the field on an unidentified Solanum.",
         "Eastern Ecuador. The plant was identified only to genus."),
    73: ("Captive only: caterpillars were reared on this plant in an experiment. It was never used in the field.",
         "Eastern Ecuador."),
    75: ("Six eggs found on this plant in the field and reared to adults.", "Garza Cocha, Sucumbíos, Ecuador."),
    87: ("Listed as a caterpillar host in the author's field records, without saying whether caterpillars were found or "
         "reared.", "Brasília, Distrito Federal, Brazil."),
    97: ("Three egg clutches found on this plant in the field. Caterpillar feeding was not checked; the paper also cites an "
         "earlier host record.", "Antioquia, Colombia."),
    102: ("Reported from Ecuador by K. Willmott (personal communication) and cited here.", None),
    103: ("Reported from Ecuador by Drummond & Brown (1987) and cited here.", None),
    104: ("Reported from Ecuador by Willmott & Mallet (2004) and cited here.",
          "The plant was identified only to genus."),
    105: (MELINAEA_TRIAL, PERU), 106: (MELINAEA_TRIAL, PERU), 107: (MELINAEA_TRIAL, PERU), 108: (MELINAEA_TRIAL, PERU),
    122: ("Captive only: eggs were laid on this cultivated plant under controlled conditions. It does not grow wild in the "
          "study area.", "Mindo, Pichincha, Ecuador."),
}
# Records already in the ledger whose public text has to change with the second reader's decision.
THESIS = "Repeated from an earlier record by the same author (Costa 1991): "
CHANGED_TEXT = {
    78: THESIS + "caterpillars found on this plant in the field and reared on it.",
    91: THESIS + "caterpillars found on this plant in the field and reared on it.",
    92: THESIS + "caterpillars reared on this plant.",
    121: "Only 1% of the immature stages in the study area were found on this plant, and none reared on it reached the adult "
         "stage.",
}


# Levels lowered after the second reader signed, by the closing audits of 2026-12-23. The signature itself is kept.
LOWERED_LATER = {87: ("literature", "Costa (1999) lists this plant without the code for found or reared.")}


# --- The second reader's decisions -------------------------------------------------------------------


def signed_rows(extraction: dict[str, Any], signoff: dict[str, Any], extraction_sha256: str) -> list[dict[str, Any]]:
    """The rows that may be written, with the signed level and every correction applied.

    Raises ValueError when a row has no decision, a decision has no row, or the two files describe different records.
    """
    if signoff["extractions_sha256"] != extraction_sha256:
        raise ValueError("The second reader signed another version of the extraction.")
    submitted = [row for rows in extraction["clades"].values() for row in rows]
    decisions = {row["candidate_id"]: row for row in signoff["rows"]}
    ids = [row["candidate_id"] for row in submitted]
    if len(decisions) != len(signoff["rows"]) or len(set(ids)) != len(ids):
        raise ValueError("A row is listed twice.")
    if set(ids) != set(decisions):
        raise ValueError(f"Rows without a decision, or decisions without a row: {sorted(set(ids) ^ set(decisions))}")
    accepted = []
    for row in submitted:
        signed, name = decisions[row["candidate_id"]], row["candidate_id"]
        for field in ("source_id", "butterfly_taxon", "host_taxon_name", "host_taxon_rank", "extralimital"):
            if signed[field] != row[field]:
                raise ValueError(f"{name}: the decision is about another record ({field}).")
        if signed["submitted_evidence_level"] != row["evidence_level"]:
            raise ValueError(f"{name}: the level changed after it was signed.")
        if signed["decision"] == "reject":
            continue
        if signed["decision"] not in DECISIONS:
            raise ValueError(f"{name}: unknown decision {signed['decision']!r}.")
        level = DECISIONS[signed["decision"]] or row["evidence_level"]
        if signed["final_evidence_level"] != level or signed["final_confidence"] != CONFIDENCE[level]:
            raise ValueError(f"{name}: the signed level does not follow from the decision.")
        corrections = signed["field_corrections"]
        unknown = set(corrections) - FIELD_CORRECTIONS - OTHER_CORRECTIONS
        if unknown:
            raise ValueError(f"{name}: no rule for the correction {sorted(unknown)}.")
        fixed = {**row, "evidence_level": level, "decision": signed["decision"], "corrections": corrections}
        fixed.update({field: value for field, value in corrections.items()
                      if field in FIELD_CORRECTIONS | {"doi_or_url"}})
        if "evidence_detail_note" in corrections:
            fixed["page_or_table"] = re.sub(r"\s*&\s*p\. \d+ \(Tabla 5\)", "", row["page_or_table"])
            if "Tabla 5" in fixed["page_or_table"]:
                raise ValueError(f"{name}: Table 5 is still cited.")
        accepted.append(fixed)
    return accepted


def number_of(row: dict[str, Any]) -> int:
    return int(row["candidate_id"].removeprefix("w2_"))


def proof(row: dict[str, Any]) -> dict[str, Any]:
    """The quotation and file the second reader checked. Runs of blanks from two-column pages are closed up."""
    return {
        "claim_check": "full_text",
        "page_or_table": row["page_or_table"],
        "verbatim_quote": " ".join(row["verbatim_quote"].split()),
        "source_file_sha256": row["source_original_sha256"],
        "second_reader": {"candidate_id": row["candidate_id"], "decision": row["decision"], "reader": "Claude Opus 5.6",
                          "date": READ_ON},
    }


# --- Ledger records ----------------------------------------------------------------------------------


def new_record(row: dict[str, Any], tribe: str) -> dict[str, Any]:
    number, level, source_id = number_of(row), row["evidence_level"], row["source_id"]
    level, lowered_because = LOWERED_LATER.get(number, (level, None))
    detail, note = TEXT[number]
    detail = row["corrections"].get("evidence_detail", detail)
    printed = PRINTED_BUTTERFLY.get((source_id, row["butterfly_taxon"]), row["butterfly_taxon"])
    printed_plant = row["host_taxon_name"]
    host, rank, plant_note = plant_taxon(row["corrections"].get("synonym_of", printed_plant))
    if rank != row["host_taxon_rank"] or plant_note:
        raise ValueError(f"{row['candidate_id']}: {printed_plant} is not a usable plant name.")
    notes = [note]
    if printed != row["butterfly_taxon"]:
        notes.append(f"Recorded as {printed}.")
    if "synonym_of" in row["corrections"]:
        notes.append(f"Recorded as {printed_plant}, a synonym of this plant.")
    excluded = "All host records cited come from the United States, outside the region covered." if row["extralimital"] else None
    later = {"later_review": {"signed_level": row["evidence_level"], "reason": lowered_because, "date": READ_ON}}
    return {
        **(later if lowered_because else {}),
        "record_id": f"primary_{number:03d}",
        "source_id": source_id,
        "original_source_id": row["original_source_id"],
        "also_reported_by": [],
        "butterfly_taxon": row["butterfly_taxon"],
        "butterfly_name_verbatim": printed,
        "butterfly_tribe": tribe,
        "host_taxon_name": host,
        "host_plant_name_verbatim": printed_plant,
        "host_taxon_rank": rank,
        "host_id_level": rank,
        "host_plant_genus": host.split()[0],
        "host_plant_species": host if rank == "species" else None,
        "host_plant_family": row["host_plant_family"],
        "country_or_region": "United States" if excluded else row["country_or_region"],
        "life_stage": LIFE_STAGES[row["life_stage"]],
        "interaction_type": row["interaction_type"],
        "record_setting": row["record_setting"],
        "evidence_level": "exclude" if excluded else level,
        "confidence": "low" if excluded else CONFIDENCE[level],
        "evidence_detail": detail,
        "notes_for_web_app": " ".join(filter(None, notes)) or None,
        "source_refs": None,
        "beccaloni_marker": None,
        **proof(row),
        "exclusion_reason": excluded,
        "merged_into": None,
    }


def update_record(record: dict[str, Any], row: dict[str, Any]) -> None:
    """Bring a record already read in the same paper up to what the second reader signed. Its identity stays."""
    level = row["evidence_level"]
    record.update(evidence_level=level, confidence=CONFIDENCE[level], **proof(row))
    for field in sorted(FIELD_CORRECTIONS & set(row["corrections"])):
        record[field] = row["corrections"][field]
    if number_of(row) in CHANGED_TEXT:
        record["evidence_detail"] = CHANGED_TEXT[number_of(row)]


def merge(records: list[dict[str, Any]], rows: list[dict[str, Any]], tribes: dict[str, str]) -> dict[str, list[str]]:
    """Write the signed rows into the ledger's records, updating the pairs that are already there."""
    ids = {f"primary_{number_of(row):03d}" for row in rows}
    records[:] = [record for record in records if record["record_id"] not in ids]
    known = {(r["source_id"], r["butterfly_taxon"], r["host_taxon_name"], r["host_taxon_rank"]): r
             for r in records if not r["merged_into"]}
    done: dict[str, list[str]] = {"added": [], "updated": [], "level_changed": []}
    for row in rows:
        fresh = None
        key = (row["source_id"], row["butterfly_taxon"], row["host_taxon_name"], row["host_taxon_rank"])
        if key not in known:
            fresh = new_record(row, tribes[row["butterfly_taxon"]])
            key = (key[0], key[1], fresh["host_taxon_name"], fresh["host_taxon_rank"])
        if key in known:
            record = known[key]
            if record["record_id"].startswith("primary_"):
                raise ValueError(f"{row['candidate_id']} repeats {record['record_id']}.")
            before = record["evidence_level"]
            if before == "exclude":
                raise ValueError(f"{row['candidate_id']} would bring back {record['record_id']}, which was refused.")
            update_record(record, row)
            done["updated"].append(record["record_id"])
            if before != record["evidence_level"]:
                done["level_changed"].append(f"{record['record_id']}: {before} -> {record['evidence_level']}")
        else:
            records.append(fresh)
            known[key] = fresh
            done["added"].append(fresh["record_id"])
    records.sort(key=lambda r: (not r["record_id"].startswith("assoc_"), r["record_id"]))
    return done


# --- Papers ------------------------------------------------------------------------------------------


def copy_to_archive(raw: Path, relative: str, expected: str, names: list[str]) -> str:
    """Name of the file in the archive under one of the given names. Copies it there once and never overwrites."""
    for name in names:
        target = ARCHIVE / name
        if not target.exists():
            source = raw / relative
            if not source.is_file() or sha256(source) != expected:
                raise SystemExit(f"{source} is missing or is not the file that was read.")
            shutil.copyfile(source, target)
        if sha256(target) == expected:
            return name
    raise SystemExit(f"{ARCHIVE} holds other files under the names {', '.join(names)}.")


def register(registry: dict[str, Any], rows: list[dict[str, Any]], raw: Path) -> list[str]:
    """Registry entries for the papers of these rows, with the files the quotations were checked in."""
    sources, added = registry["sources"], []
    for source_id in dict.fromkeys(row["source_id"] for row in rows):
        mine = [row for row in rows if row["source_id"] == source_id]
        one = {field: {row[field] for row in mine} for field in (
            "doi_or_url", "citation_for_ui", "full_citation", "source_file", "source_file_sha256", "source_original_file",
            "source_original_sha256")}
        if any(len(values) != 1 for values in one.values()):
            raise ValueError(f"The rows of {source_id} disagree about the paper.")
        paper = {field: values.pop() for field, values in one.items()}
        suffix = Path(paper["source_original_file"]).suffix
        # Papers read before may have other files under the plain names; those stay as they are.
        original = copy_to_archive(raw, paper["source_original_file"], paper["source_original_sha256"],
                                   [f"{source_id}{suffix}", f"{source_id}.second_copy{suffix}"])
        text = copy_to_archive(raw, paper["source_file"], paper["source_file_sha256"],
                               [f"{source_id}.txt", f"{source_id}.layout.txt", f"{source_id}.second_reader.txt"])
        url = paper["doi_or_url"]
        if source_id not in sources:
            sources[source_id] = {
                "short_citation": paper["citation_for_ui"], "full_citation": paper["full_citation"],
                "type": "book chapter" if source_id == "gilbert_1991" else "article", "doi": None, "url": url,
            }
            if source_id in LICENSES:
                sources[source_id]["license"] = LICENSES[source_id]
            sources[source_id].update(link_status="opens" if source_id in OPENS else BLOCKED, link_checked_on=READ_ON)
            added.append(source_id)
        entry = sources[source_id]
        corrected = any("doi_or_url" in row["corrections"] for row in mine)
        if source_id in added or corrected:
            entry["url"], entry["doi"] = url, url.removeprefix("https://doi.org/").lower()
        archive = entry.get("archive") or {}
        if (archive.get("sha256"), archive.get("text_sha256")) != (paper["source_original_sha256"], paper["source_file_sha256"]):
            entry["archive"] = {
                "file": original, "sha256": paper["source_original_sha256"], "text_file": text,
                "text_sha256": paper["source_file_sha256"], "retrieved_from": entry["url"], "retrieved_on": READ_ON,
            }
        registry["trail_sources"].pop(source_id, None)  # now a source of its own
    cited = {name for row in rows for name in row["original_source_id"]} - sources.keys()
    for name in sorted(cited - registry["trail_sources"].keys()):
        text, cited_in = TRAIL[name]
        registry["trail_sources"][name] = {
            "short_citation": text, "type": "personal communication" if "pers. comm." in text else "cited work",
            "cited_in": cited_in}
    registry["trail_sources"] = dict(sorted(registry["trail_sources"].items()))
    registry["sources"] = {name: sources[name] for name in (
        *(n for n in sources if n not in ADDED_SOURCES), *(n for n in ADDED_SOURCES if n in sources))}
    return added


# --- The refuted passion-flower record ---------------------------------------------------------------

REFUTED = ("Mechanitis polymnia", "Passiflora edulis")
REFUTATION = (
    "Refuted. Giraldo & Uribe (2010b, p. 165) checked the work behind this record (Castellar & Figueroa 1969) and found that "
    "the immature stages described belong to a Heliconiinae butterfly, possibly Eueides isabella. The Beccaloni et al. (2008) "
    "catalogue also marks it as an erroneous host record.")


def refute(records: list[dict[str, Any]], stones: list[dict[str, Any]]) -> list[str]:
    """Give the blocked pair its published refutation, and stop if any other record still carries the pair."""
    held = [record for record in records if (record["butterfly_taxon"], record["host_taxon_name"]) == REFUTED]
    open_records = [record["record_id"] for record in held if record["evidence_level"] != "exclude"]
    if open_records:
        raise ValueError(f"{', '.join(open_records)} still publish a refuted pair.")
    stone = next(stone for stone in stones if (stone["butterfly_taxon"], stone["host_taxon_name"]) == REFUTED)
    stone.update(blocks_pair=True, reason=REFUTATION, evidence_source_id="giraldo_uribe_2010_jamaicense")
    for record in held:
        record["exclusion_reason"] = REFUTATION
    return [record["record_id"] for record in held]


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("group", choices=GROUPS)
    parser.add_argument("--raw-sources", type=Path, default=ARCHIVE.resolve().parents[1] / "raw_sources",
                        help="Folder with the downloaded papers, needed only for files not yet in the archive.")
    args = parser.parse_args(argv)
    extraction = json.loads(archived(EXTRACTIONS, EXTRACTIONS_SHA256).read_text(encoding="utf-8"))
    signoff = json.loads(archived(SIGNOFF, SIGNOFF_SHA256).read_text(encoding="utf-8"))
    clades = GROUPS[args.group]
    submitted = {row["candidate_id"] for clade in clades for row in extraction["clades"][clade]}
    rows = [row for row in signed_rows(extraction, signoff, EXTRACTIONS_SHA256) if row["candidate_id"] in submitted]

    ledger, registry, tombstones = (load(name) for name in ("host_plant_ledger.json", "source_registry.json", "tombstones.json"))
    tribes = {species["name"]: species["tribe"] for species in load("inventory_633_frozen.json")["species"]}
    # The app may have renamed a butterfly since the rows were signed. The signed files stay as they are.
    renamed = {alias["name"]: alias["display_name"] for alias in load("butterfly_aliases.json")["aliases"]}
    rows = [{**row, "butterfly_taxon": renamed[row["butterfly_taxon"]]} if row["butterfly_taxon"] not in tribes else row
            for row in rows]
    added_sources = register(registry, rows, args.raw_sources)
    done = merge(ledger["records"], rows, tribes)
    refuted = refute(ledger["records"], tombstones["tombstones"]) if args.group == "ithomiini" else []
    blocked = {(stone["butterfly_taxon"], stone["host_taxon_name"]) for stone in tombstones["tombstones"]}
    for record in ledger["records"]:
        if record["record_id"] in done["added"] and (record["butterfly_taxon"], record["host_taxon_name"]) in blocked:
            raise ValueError(f"{record['record_id']} repeats a refuted pair.")
    save("host_plant_ledger.json", ledger)
    save("source_registry.json", registry)
    save("tombstones.json", tombstones)
    json.dump({
        "group": args.group,
        "rows_submitted": len(submitted),
        "rows_rejected": sorted(submitted - {row["candidate_id"] for row in rows}),
        "decisions": dict(Counter(row["decision"] for row in rows)),
        "rows_with_corrections": sum(bool(row["corrections"]) for row in rows),
        "records_added": len(done["added"]),
        "records_added_by_level": dict(Counter(r["evidence_level"] for r in ledger["records"] if r["record_id"] in done["added"])),
        "records_updated": done["updated"],
        "level_changed": done["level_changed"],
        "sources_added": added_sources,
        "refuted_records": refuted,
    }, sys.stdout, indent=1, ensure_ascii=False)
    print()


if __name__ == "__main__":
    main()
