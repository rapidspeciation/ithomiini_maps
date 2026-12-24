"""Shared steps for adding one source to the host-plant ledger.

Each ingest_<source>.py reads one archived file, checks its SHA-256, and replaces every record of that source in the
ledger. Records of other sources are never changed, so the scripts can be run again and give the same files.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

SCRIPTS = Path(__file__).resolve().parents[1]
ARCHIVE = SCRIPTS / "sources" / "archive"
CONFIDENCE = {"direct": "high", "literature": "medium", "needs_check": "low"}
LEVEL_ORDER = {"direct": 0, "literature": 1, "needs_check": 2}
SPECIES = re.compile(r"[A-Z][a-z]+(?:-[a-z]+)? [a-z]+(?:-[a-z]+)*")
ADDED_SOURCES = ("borealis_acg_2025", "nhm_hosts", "mclellan_montgomery_2024")
CLAIM_CHECK_TEXT = {"source_table": "read directly from the archived data file, row by row"}

# Spellings changed so that one plant keeps one name. The source's own spelling stays in host_plant_name_verbatim.
# Checked with the GBIF name service on 2026-12-23. The ledger already used "jileki" and "stramonifolium", whose maps
# depend on that spelling, so those two follow the ledger.
PLANT_SPELLING = {
    "Mesechites trifida": "Mesechites trifidus",
    "Passiflora antioquensis": "Passiflora antioquiensis",
    "Passiflora deficiencis": "Passiflora deficiens",
    "Passiflora gigantofolia": "Passiflora gigantifolia",
    "Passiflora jilekii": "Passiflora jileki",
    "Passiflora membranacaea": "Passiflora membranacea",
    "Passiflora sidaefolia": "Passiflora sidifolia",
    "Solanum guianensis": "Solanum guianense",
    "Solanum microcalix": "Solanum microcalyx",
    "Solanum schlectendalianum": "Solanum schlechtendalianum",
    "Solanum stramoniifolium": "Solanum stramonifolium",
    "Solanum variabilis": "Solanum variabile",
}
# Names GBIF does not know and that could be more than one species: only the genus is certain.
GENUS_ONLY = {
    "Passiflora glaziovii", "Passiflora lauriflora", "Passiflora mansii", "Passiflora pymantha", "Solanum ergosum",
    "Solanum sarapiquiensi", "Solanum sarapiquiensis",
}


def load(name: str) -> dict[str, Any]:
    return json.loads((SCRIPTS / name).read_text(encoding="utf-8"))


def save(name: str, document: dict[str, Any]) -> None:
    (SCRIPTS / name).write_text(json.dumps(document, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def archived(name: str, expected: str) -> Path:
    path = ARCHIVE / name
    if not path.is_file():
        raise SystemExit(f"{path} is missing. See sources/README.md.")
    if sha256(path) != expected:
        raise SystemExit(f"{path} is not the file that was checked (SHA-256 differs).")
    return path


def plant_taxon(name: str) -> tuple[str, str, str | None]:
    """Name, rank and an optional note for a plant given as "Genus" or "Genus epithet"."""
    genus = name.split()[0]
    if not re.fullmatch(r"[A-Z][a-z]+", genus):
        raise ValueError(f"{name} does not start with a genus")
    if name == genus:
        return genus, "genus", None
    if name in GENUS_ONLY:
        return genus, "genus", f"The source writes {name}, a name we could not find; only the genus is used."
    fixed = PLANT_SPELLING.get(name, name)
    if not SPECIES.fullmatch(fixed) or re.search(r"\b(?:sp|spp|nr|near|cf|aff|x)\b", fixed, re.I):
        return genus, "genus", "The source does not identify the plant to a certain species."
    return fixed, "species", None


class Ingest:
    """Collects the records of one source and writes them to the ledger."""

    def __init__(self, source_id: str, prefix: str):
        self.source_id, self.prefix = source_id, prefix
        self.ledger, self.registry = load("host_plant_ledger.json"), load("source_registry.json")
        self.other = [r for r in self.ledger["records"] if r["source_id"] != source_id]
        self.aliases = {alias["name"]: alias for alias in load("butterfly_aliases.json")["aliases"]}
        self.inventory = {species["name"]: species for species in load("inventory_633_frozen.json")["species"]}
        self.stones = {(s["butterfly_taxon"], s["host_taxon_name"]) for s in load("tombstones.json")["tombstones"]}
        self.records: list[dict[str, Any]] = []
        self.skipped: dict[str, Counter] = defaultdict(Counter)

    def concept(self, name: str) -> str:
        """Accepted name, used to compare records and never to count one species twice."""
        return self.aliases[name]["display_name"] if name in self.aliases else name

    def butterfly(self, name: str) -> str | None:
        """Name the app displays for a source name, or None when the app has no such species."""
        alias = self.aliases.get(name)
        shown = name if not alias or alias.get("keep_source_name") else alias["display_name"]
        return shown if shown in self.inventory else None

    def skip(self, reason: str, what: str, count: int = 1) -> None:
        self.skipped[reason][what] += count

    def is_tombstoned(self, butterfly: str, host: str) -> bool:
        return (self.concept(butterfly), host) in self.stones or (butterfly, host) in self.stones

    def add(self, *, butterfly: str, verbatim_butterfly: str, host: str, rank: str, family: str,
            verbatim_host: str, level: str, notes: list[str], subspecies: str | None = None, **facts: Any) -> None:
        """subspecies: the source's subspecies name, given only when it decides the species the record is filed under."""
        if self.is_tombstoned(butterfly, host):
            self.skip("tombstoned", f"{butterfly} on {host}", len(facts["source_record_ids"]))
            return
        recorded_as = " ".join(filter(None, (verbatim_butterfly, subspecies)))
        if recorded_as != butterfly:
            notes = [f"Recorded as {recorded_as}.", *notes]
        if subspecies:
            facts["butterfly_subspecies_verbatim"] = subspecies
        self.records.append({
            "record_id": None,
            "source_id": self.source_id,
            "original_source_id": [self.source_id],
            "also_reported_by": [],
            "butterfly_taxon": butterfly,
            "butterfly_name_verbatim": verbatim_butterfly,
            "butterfly_tribe": self.inventory[butterfly]["tribe"],
            "host_taxon_name": host,
            "host_plant_name_verbatim": verbatim_host,
            "host_taxon_rank": rank,
            "host_id_level": rank,
            "host_plant_genus": host.split()[0] if rank != "family" else None,
            "host_plant_species": host if rank == "species" else None,
            "host_plant_family": family,
            "interaction_type": "larval_host",
            "evidence_level": level,
            "confidence": CONFIDENCE[level],
            "notes_for_web_app": " ".join(dict.fromkeys(notes)) or None,
            "beccaloni_marker": None,
            "page_or_table": None,
            "verbatim_quote": None,
            "source_file_sha256": None,
            "exclusion_reason": None,
            "merged_into": None,
            **facts,
        })

    def finish(self, source: dict[str, Any], trail: dict[str, dict] | None = None) -> dict[str, Any]:
        """Number the records, file repeats under the strongest one, and write ledger and registry.

        A record keeps the ID it already has in the ledger, found by the source rows it is made of, so refiling a butterfly
        or changing a level never renumbers the others. Only new records get new numbers.
        """
        def key(record: dict) -> tuple:
            return (record["butterfly_taxon"], record["host_taxon_name"], record["host_taxon_rank"],
                    LEVEL_ORDER[record["evidence_level"]], -len(record["source_record_ids"]),
                    record["butterfly_name_verbatim"], record["host_plant_name_verbatim"], record["source_record_ids"])

        self.records.sort(key=key)
        ids = {tuple(r["source_record_ids"]): r["record_id"]
               for r in self.ledger["records"] if r["source_id"] == self.source_id}
        last = max((int(name.rsplit("_", 1)[1]) for name in ids.values()), default=0)
        first: dict[tuple, str] = {}
        for record in self.records:
            rows = tuple(record["source_record_ids"])
            if rows not in ids:
                last += 1
                ids[rows] = f"{self.prefix}_{last:04d}"
            record["record_id"] = ids[rows]
            pair = (record["butterfly_taxon"], record["host_taxon_name"], record["host_taxon_rank"])
            if first.setdefault(pair, record["record_id"]) != record["record_id"]:
                record["merged_into"] = first[pair]
        # The first ledger's records (assoc_...) lead, then one block per added source, whatever the order of the runs.
        self.ledger["records"] = sorted([*self.other, *self.records],
                                        key=lambda r: (not r["record_id"].startswith("assoc_"), r["record_id"]))
        self.ledger["metadata"]["claim_check"].update(CLAIM_CHECK_TEXT)
        self.registry["sources"][self.source_id] = source
        self.registry["sources"] = {name: self.registry["sources"][name] for name in (
            *(n for n in self.registry["sources"] if n not in ADDED_SOURCES),
            *(n for n in ADDED_SOURCES if n in self.registry["sources"]))}
        self.registry["trail_sources"] = dict(sorted({**self.registry["trail_sources"], **(trail or {})}.items()))
        save("host_plant_ledger.json", self.ledger)
        save("source_registry.json", self.registry)
        public = [record for record in self.records if not record["merged_into"]]
        report = {
            "source_id": self.source_id,
            "ledger_records": len(self.records),
            "merged_repeats": len(self.records) - len(public),
            "public_rows": len(public),
            "public_rows_by_level": dict(Counter(r["evidence_level"] for r in public)),
            "source_rows_used": sum(len(r["source_record_ids"]) for r in self.records),
            "source_rows_skipped": {reason: {"rows": sum(found.values()), "names": dict(found.most_common())}
                                    for reason, found in sorted(self.skipped.items())},
        }
        json.dump(report, sys.stdout, indent=1, ensure_ascii=False)
        print()
        return report
