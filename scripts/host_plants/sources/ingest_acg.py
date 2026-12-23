#!/usr/bin/env python3
"""Add the caterpillar rearing records of Área de Conservación Guanacaste, Costa Rica (Quicke et al. 2025, CC BY 4.0).

    python3 scripts/host_plants/sources/ingest_acg.py

One record per butterfly name, plant name and level of evidence, with every voucher number behind it.
"""

from __future__ import annotations

import csv
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from scripts.host_plants.sources.common import ARCHIVE, Ingest, archived, plant_taxon, sha256  # noqa: E402
from scripts.host_plants.verify_host_plants import USUAL_FAMILIES  # noqa: E402

SOURCE_ID = "borealis_acg_2025"
TABLE, TABLE_SHA256 = "borealis_acg_2025_TableS1.tab", "0c6499c715a0e2277608bd9b95c429e6145c6c99479b61cdb89f4786b28f27e6"
EXTRACT = "borealis_acg_2025_3tribes.txt"
SYNONYM_GENERA = {"Agraulis"}
DOI = "10.5683/SP3/NX043G"


def quotation(line: str) -> str:
    """The table line from the voucher number to the plant name, as plain text."""
    return " ".join(cell.strip('"') for cell in line.split("\t")[:11])


def main() -> None:
    path = archived(TABLE, TABLE_SHA256)
    ingest = Ingest(SOURCE_ID, "acg")
    genera = {name.split()[0] for name in ingest.inventory} | SYNONYM_GENERA
    with path.open(encoding="utf-8", newline="") as handle:
        header, *lines = handle.read().splitlines()
    kept, groups = [], defaultdict(list)
    for line, row in zip(lines, csv.DictReader([header, *lines], delimiter="\t"), strict=True):
        if row["Herbivore.genus"] not in genera:
            continue
        kept.append(line)
        name = row["Herbivore.species"]
        if re.search(r"\d", name):
            ingest.skip("undescribed or interim butterfly name", name)
        elif not ingest.butterfly(name):
            ingest.skip("butterfly not displayed by the app", name)
        else:
            groups[(name, row["Host.species"], row["Host.family"])].append((row, line))

    # The lines quoted as proof, copied unchanged from the 85 MB table.
    extract = ARCHIVE / EXTRACT
    extract.write_text("\n".join([header, *kept]) + "\n", encoding="utf-8")

    for (name, plant, family), rows in groups.items():
        rows.sort(key=lambda item: item[0]["Voucher"])
        butterfly = ingest.butterfly(name)
        notes = []
        clean = plant.removesuffix(" (introduced)")
        if clean != plant:
            notes.append("The source marks this plant as introduced.")
        if re.search(r"\d", clean):
            host = clean.split()[0]
            rank = "family" if host.endswith("aceae") else "genus"
            notes.append(f"The source lists the plant only as {clean}, not yet identified to species.")
        else:
            host, rank, note = plant_taxon(clean)
            notes += [note] if note else []
        level = "direct"
        if family not in USUAL_FAMILIES[ingest.inventory[butterfly]["clade"]]:
            level = "needs_check"
            notes.append(f"{family} is an unusual plant family for this butterfly group.")
        vouchers = [row["Voucher"] for row, _line in rows]
        count = len(vouchers)
        ingest.add(
            butterfly=butterfly, verbatim_butterfly=name, host=host, rank=rank, family=family, verbatim_host=plant,
            level=level, notes=notes,
            country_or_region="Costa Rica, ACG", life_stage="larva", record_setting="wild",
            evidence_detail=f"Caterpillar found on this plant in the field ({count} voucher{'s' if count > 1 else ''}).",
            source_refs="Área de Conservación Guanacaste (ACG), Costa Rica. "
                        + (f"Voucher {vouchers[0]}." if count == 1 else f"{count} vouchers, for example {vouchers[0]}."),
            claim_check="full_text", page_or_table=f"Table S1, voucher {vouchers[0]}",
            verbatim_quote=quotation(rows[0][1]), source_file_sha256=TABLE_SHA256,
            source_record_ids=vouchers, voucher_count=count,
            has_barcode=sum(row["LEP.BIN"].startswith("BOLD:") for row, _line in rows),
            has_parasitoid=sum(row["Parasite.subfamily"] not in {"", "NA"} for row, _line in rows),
            iden_basis=dict(sorted(Counter(row["iden.basis.herb"] or "not stated" for row, _line in rows).items())),
        )

    ingest.finish({
        "short_citation": "Quicke et al. 2025",
        "full_citation": "Quicke, D. L. et al. (2025). Replication data for: Caterpillar diet breadth in Area de "
                         "Conservación Guanacaste (ACG), a large and diverse Neotropical wildland in northwestern Costa "
                         f"Rica: toxins, silica, aluminium and sclerophylly. Version 1.0. Borealis. https://doi.org/{DOI}",
        "type": "dataset",
        "doi": DOI.lower(),
        "url": f"https://doi.org/{DOI}",
        "license": "CC BY 4.0",
        "attribution": "Quicke et al. (2025), Borealis, CC BY 4.0. Changes: records grouped by butterfly and plant, and "
                       "names matched to the ones this app displays.",
        "note": "Data behind Quicke et al. (2025), Frontiers in Ecology and Evolution 13. Rearing inventory led by "
                "D. H. Janzen and W. Hallwachs.",
        "archive": {
            "file": TABLE, "sha256": TABLE_SHA256, "text_file": EXTRACT, "text_sha256": sha256(extract),
            "text_note": "Unchanged lines of Table S1 for the butterfly genera in this app.",
            "retrieved_from": "https://borealisdata.ca/api/access/datafile/966786", "retrieved_on": "2026-12-23",
        },
        "link_status": "opens",
        "link_checked_on": "2026-12-23",
    })


if __name__ == "__main__":
    main()
