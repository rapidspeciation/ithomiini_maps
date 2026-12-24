#!/usr/bin/env python3
"""Add the Heliconiini host-plant tables of McLellan & Montgomery (2024, CC BY 4.0).

    python3 scripts/host_plants/sources/ingest_mclellan_2024.py

Both tables repeat other publications, so nothing here is Observed, and original_source_id names the work each row cites.
"""

from __future__ import annotations

import re
import sys
import xml.etree.ElementTree as ElementTree
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from scripts.host_plants.sources.common import Ingest, archived, plant_taxon  # noqa: E402

SOURCE_ID = "mclellan_montgomery_2024"
HOSTS, HOSTS_SHA256 = (
    "mclellan_2024_zenodo_Host_plants.xlsx", "cd556301ebcfba43ad208fc17bd008d21130e81c9cdc3415f64277db23adc83f")
PANAMA, PANAMA_SHA256 = (
    "mclellan_2024_zenodo_Panama_data.xlsx", "7497981dd2a695511932af55bf07445bb8b3ed5ea48b03a31e727c87308b1701")
DOI = "10.5281/zenodo.10264176"
CITED = {
    "Kozak, K. M. (2016)": "kozak_2016",
    "Benson, W. W., Brown Jr": "benson_1975",
    "Ulmer, T. & MacDougal": "ulmer_macdougal_2004",
}
CITED_TEXT = {
    "kozak_2016": "Kozak 2016", "benson_1975": "Benson et al. 1975", "ulmer_macdougal_2004": "Ulmer & MacDougal 2004",
    "merrill_2013": "Merrill et al. 2013",
}
TRAIL = {name: {"short_citation": text, "type": "cited work", "cited_in": SOURCE_ID} for name, text in CITED_TEXT.items()}

# The file gives these four species almost the same 21 or 22 plants, all citing Benson et al. (1975). Eighteen plants are
# shared by all four, which looks like a statement about a whole plant group copied to each species.
REPEATED_BENSON_LIST = {"Eueides lampeto", "Eueides lineata", "Eueides procula", "Podotricha telesiphe"}
# Passion flowers native to the United States: without a place, these rows may not be Neotropical.
NEARCTIC_PLANTS = {"Passiflora incarnata", "Passiflora lutea"}
# Butterflies that also live in, or regularly stray into, the United States or northern Mexico. Host_plants.xlsx gives no
# places, so their rows may not be Neotropical. The app's own points stop at 25 degrees N and cannot show this. Read on
# 2026-12-23 in the Butterflies of America checklist (which names the United States, or strays far north of
# Mexico, for all but Dione juno and D. vanillae) and in GBIF, records north of 25 degrees N: D. vanillae 127,881; H. charithonia 15,719; Dryas iulia 4,531;
# D. moneta 621; E. isabella 89; H. erato 33; Dryadula phaetusa 24; D. juno 5, three of them in northern Mexico.
# The other species of the file have none, or a few scattered ones from butterfly houses, laboratories or wrong coordinates.
NEARCTIC_BUTTERFLIES = {
    "Dione juno", "Dione moneta", "Dione vanillae", "Dryadula phaetusa", "Dryas iulia", "Eueides isabella",
    "Heliconius charithonia", "Heliconius erato",
}
# The Panama table names only the epithet. The genus comes from the label in its Tag column.
PANAMA_DOUBTFUL = {"Eueides aliphera": "The counts for this butterfly are identical to those of Eueides isabella in the file."}

XML = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def read_sheet(path: Path) -> list[tuple[int, dict[str, str]]]:
    """Row number and cells by column heading, for a workbook with one plain sheet."""
    with zipfile.ZipFile(path) as book:
        shared = ["".join(text.text or "" for text in item.iter(f"{XML}t"))
                  for item in ElementTree.fromstring(book.read("xl/sharedStrings.xml")).iter(f"{XML}si")]
        sheet = ElementTree.fromstring(book.read("xl/worksheets/sheet1.xml"))
    rows = []
    for row in sheet.iter(f"{XML}row"):
        cells = {}
        for cell in row.iter(f"{XML}c"):
            value = cell.find(f"{XML}v")
            if value is not None:
                text = shared[int(value.text)] if cell.get("t") == "s" else value.text
                cells[re.match(r"[A-Z]+", cell.get("r")).group()] = " ".join(text.split())
        if cells:
            rows.append((int(row.get("r")), cells))
    heading = rows[0][1]
    return [(number, {heading[column]: value for column, value in cells.items()}) for number, cells in rows[1:]]


def main() -> None:
    hosts_path, panama_path = archived(HOSTS, HOSTS_SHA256), archived(PANAMA, PANAMA_SHA256)
    ingest = Ingest(SOURCE_ID, "mclellan")
    groups = defaultdict(list)
    for number, row in read_sheet(hosts_path):
        label = f"{row['Genus']} {row['Species']}"
        # "erato_demophon", "melpomene rosina" and "melpomene_FG" are labels for races of one species.
        name = " ".join(re.split(r"[ _]", label)[:2])
        plant = row["Host_species"]
        if plant == "NA":
            ingest.skip("no plant given", label)
            continue
        butterfly = ingest.butterfly(name)
        if not butterfly:
            ingest.skip("butterfly not displayed by the app", label)
            continue
        cited = next(source for start, source in CITED.items() if row["Host_use_ref"].startswith(start))
        doubts = []
        if plant == "Croton":
            host, rank, note, family, verbatim = "Croton", "genus", None, "Euphorbiaceae", plant
            doubts.append("Euphorbiaceae is an unusual plant family for this butterfly group.")
        elif plant == "Dilkea":
            host, rank, note, family, verbatim = "Dilkea", "genus", None, "Passifloraceae", plant
        else:
            verbatim, family = f"Passiflora {plant}", "Passifloraceae"
            host, rank, note = plant_taxon(verbatim)
        if cited == "benson_1975" and butterfly in REPEATED_BENSON_LIST:
            doubts.append("The file gives almost the same plant list to four butterfly species, so it may describe a plant "
                          "group and not records of this species.")
        if host in NEARCTIC_PLANTS:
            doubts.append("The plant is native to the United States and the source gives no place.")
        groups[(name, butterfly, verbatim, host, rank, note, family, tuple(doubts))].append((number, label, cited))

    for (name, butterfly, verbatim, host, rank, note, family, doubts), found in groups.items():
        cited = list(dict.fromkeys(source for _number, _label, source in found))
        labels = list(dict.fromkeys(label.replace("_", " ") for _number, label, _source in found))
        citing = " and ".join(CITED_TEXT[source] for source in cited)
        uncertain = bool(doubts) or butterfly in NEARCTIC_BUTTERFLIES
        if butterfly in NEARCTIC_BUTTERFLIES:
            detail = (f"Listed by McLellan & Montgomery (2024), citing {citing}; source matrix omits collection locality and "
                      "this butterfly extends into the Nearctic, so Neotropical locality is unconfirmed.")
        else:
            detail = f"Listed as a caterpillar host plant by McLellan & Montgomery (2024), citing {citing}"
            detail += "." if uncertain else (
                "; source matrix omits collection locality (Neotropical region inferred from this butterfly's strictly "
                "Neotropical distribution).")
        ingest.add(
            butterfly=butterfly, verbatim_butterfly=name, host=host, rank=rank, family=family, verbatim_host=verbatim,
            level="needs_check" if uncertain else "literature", notes=[*([note] if note else []), *doubts],
            original_source_id=cited,
            country_or_region="Unknown" if uncertain else "Neotropics", life_stage="larva", record_setting="unknown",
            evidence_detail=detail,
            source_refs=f"Listed as {', '.join(labels)}. The source gives no place.",
            claim_check="source_table", page_or_table="Host_plants.xlsx",
            source_record_ids=[f"Host_plants.xlsx row {number}" for number, _label, _source in found],
        )

    for number, row in read_sheet(panama_path):
        name = " ".join(row["Tag"].split("_")[:2])
        if name.split()[1] != row["Species"]:
            raise SystemExit(f"Panama_data.xlsx row {number}: {row['Species']} and {row['Tag']} disagree.")
        butterfly = ingest.butterfly(name)
        verbatim = f"Passiflora {row['Host']}"
        host, rank, note = plant_taxon(verbatim)
        doubt = PANAMA_DOUBTFUL.get(butterfly)
        count = int(row["Lep_num"])
        ingest.add(
            butterfly=butterfly, verbatim_butterfly=name, host=host, rank=rank, family="Passifloraceae", verbatim_host=verbatim,
            level="needs_check" if doubt else "literature", notes=[text for text in (note, doubt) if text],
            original_source_id=["merrill_2013"],
            country_or_region="Panama", life_stage="egg or larva", record_setting="unknown",
            evidence_detail=f"{count} egg{'s' if count > 1 else ''} or caterpillar{'s' if count > 1 else ''} counted on this "
                            "plant in Panama, as listed by McLellan & Montgomery (2024) from Merrill et al. 2013.",
            source_refs="Panama. The file does not say how many were eggs and how many were caterpillars.",
            claim_check="source_table", page_or_table="Panama_data.xlsx",
            source_record_ids=[f"Panama_data.xlsx row {number}"], egg_or_larva_count=count,
        )

    ingest.finish({
        "short_citation": "McLellan & Montgomery 2024",
        "full_citation": "McLellan, C. F. & Montgomery, S. H. (2024). Evolution of larval gregariousness is associated with "
                         "host plant specialisation, but not host morphology, in Heliconiini butterflies. Ecology and "
                         f"Evolution. Data files: Zenodo, https://doi.org/{DOI}",
        "type": "dataset",
        "doi": DOI,
        "url": f"https://doi.org/{DOI}",
        "paper_doi": "10.1002/ece3.11002",
        "license": "CC BY 4.0",
        "attribution": "McLellan & Montgomery (2024), Zenodo, CC BY 4.0. Changes: names corrected and matched to the ones "
                       "this app displays, and rows grouped by butterfly and plant.",
        "note": "A compilation. Its rows cite Kozak (2016), Benson et al. (1975), Ulmer & MacDougal (2004) and Merrill et al. "
                "(2013), and Kozak (2016) itself compiles Benson et al. (1975) and Beccaloni et al. (2008).",
        "archive": {
            "file": HOSTS, "sha256": HOSTS_SHA256, "text_file": HOSTS, "text_sha256": HOSTS_SHA256,
            "retrieved_from": f"https://doi.org/{DOI}", "retrieved_on": "2026-12-23",
        },
        "more_files": [{"file": PANAMA, "sha256": PANAMA_SHA256}],
        "link_status": "opens",
        "link_checked_on": "2026-12-23",
    }, TRAIL)


if __name__ == "__main__":
    main()
