#!/usr/bin/env python3
"""Publish the audited host-plant table: five evidence tiers and a locality scope for every record.

Reads the audited candidate (kept outside this repository) and writes public/data/host_plants/:
- host_plant_associations.json: the audited rows without the audit's own bookkeeping
- host_plant_taxa.json and host_plant_layers_manifest.json: only the evidence and confidence counts change

host_plant_pipeline.py writes the rows of the ledger, which has no tiers. Run this script again after it.

Usage: python scripts/host_plants/publish_audited_associations.py [--candidate FILE] [--output-dir DIR]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[2]
OUTPUT_DIR = PROJECT_ROOT / "public" / "data" / "host_plants"
CANDIDATE = (PROJECT_ROOT.parent / "WingsClassificator" / ".work" / "hostplant_table_audit_20261225"
             / "host_plant_associations_audited_candidate.json")

EVIDENCE_TIERS = ("field_vouchered", "primary_verified", "catalogue_record", "captive_experimental", "needs_verification")
LOCALITY_SCOPES = ("neotropical_confirmed", "neotropical_inferred", "new_world_unlocalized", "captive_no_locality",
                   "nearctic_only")
# The three-level field that the map filters and older links use, and its confidence.
EVIDENCE_LEVEL_OF_TIER = {
    "field_vouchered": "direct", "primary_verified": "direct", "catalogue_record": "literature",
    "captive_experimental": "needs_check", "needs_verification": "needs_check",
}
CONFIDENCE_OF_LEVEL = {"direct": "high", "literature": "medium", "needs_check": "low"}

EXPECTED_TIERS = {"field_vouchered": 307, "primary_verified": 279, "catalogue_record": 1709, "captive_experimental": 52,
                  "needs_verification": 199}
EXPECTED_SCOPES = {"neotropical_confirmed": 2129, "neotropical_inferred": 235, "new_world_unlocalized": 117,
                   "captive_no_locality": 50, "nearctic_only": 15}
EXPECTED_ROWS = 2546
DATURA_ROWS = ("assoc_0500", "assoc_0572", "assoc_0714")

INTERNAL_FIELDS = {"audit_batch", "reconciled_in_phase2", "verified_local_file", "old_evidence_level", "old_confidence",
                   "old_notes_for_web_app", "legacy_evidence_level"}
# corroborating_evidence is an object with its own copy of the archive file name.
INTERNAL_NESTED_FIELDS = {"local_file"}
AUDIT_FIELDS = ("evidence_tier", "evidence_tier_label", "evidence_tier_label_es", "locality_scope", "primary_source_status",
                "audit_note", "audit_reason", "quote_type", "verified_quote", "verified_page_or_table", "verified_citation",
                "verified_url_or_doi", "corroborating_evidence")
AUDIT_METADATA = ("evidence_tier_schema", "locality_scope_counts", "primary_source_status_counts")

PRIVATE_TEXT = {
    "specimen code": re.compile(r"\b(?:CAM|FS|FD)[-_]?\d{3,}\b"),
    "email address": re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    "machine path": re.compile(r"/home/|/Users/|/mnt/[a-z]/|[A-Z]:\\\\"),
}
SCARE_WORDS = re.compile(r"\bdoubtful\b|\bdudos[oa]\b|\bquestionable\b|needs? (?:check|verif)", re.I)


def load_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def private_text(value: Any) -> list[str]:
    text = json.dumps(value, ensure_ascii=False)
    return [name for name, pattern in PRIVATE_TEXT.items() if pattern.search(text)]


def public_row(row: dict[str, Any]) -> dict[str, Any]:
    kept = {key: value for key, value in row.items() if key not in INTERNAL_FIELDS}
    proof = kept.get("corroborating_evidence")
    if proof:
        kept["corroborating_evidence"] = {k: v for k, v in proof.items() if k not in INTERNAL_NESTED_FIELDS}
    return kept


def public_metadata(live: dict[str, Any], audited: dict[str, Any], rows: list[dict[str, Any]]) -> dict[str, Any]:
    """The live file's metadata, with the audit's date, tiers and counts."""
    schema = live["host_filter_schema"]
    return {
        **live,
        "generated_at": audited["generated_at"],
        "record_count": len(rows),
        "host_filter_schema": {
            **schema,
            "evidence_tier": list(EVIDENCE_TIERS),
            "locality_scope": list(LOCALITY_SCOPES),
            "defaults": {**schema["defaults"],
                         "evidence_tier": audited["evidence_tier_schema"]["default_visible_tiers"],
                         "locality_scope": list(LOCALITY_SCOPES)},
        },
        "evidence_tier_counts": ordered_counts(rows, "evidence_tier", EVIDENCE_TIERS),
        **{key: audited[key] for key in AUDIT_METADATA},
        "locality_scope_counts": ordered_counts(rows, "locality_scope", LOCALITY_SCOPES),
    }


def ordered_counts(rows: list[dict[str, Any]], field: str, order: tuple[str, ...]) -> dict[str, int]:
    counts = Counter(row[field] for row in rows)
    unknown = set(counts) - set(order)
    if unknown:
        raise ValueError(f"Unknown {field}: {sorted(unknown)}")
    return {value: counts[value] for value in order if counts[value]}


def recount_taxa(taxa: list[dict[str, Any]], rows: list[dict[str, Any]]) -> None:
    """Set the three evidence counts of every plant. Everything else about a plant stays as it is."""
    by_slug: dict[str, list[dict]] = {}
    for row in rows:
        by_slug.setdefault(row["host_taxon_slug"], []).append(row)
    if set(by_slug) != {taxon["slug"] for taxon in taxa}:
        raise ValueError("The audited rows and the published plants are not the same plants.")
    for taxon in taxa:
        own = by_slug[taxon["slug"]]
        if len(own) != taxon["association_count"] or sorted({r["butterfly_taxon"] for r in own}) != taxon["butterfly_taxa"]:
            raise ValueError(f"{taxon['slug']} has other records than before the audit.")
        counts = {
            "confidence_counts": ordered_counts(own, "confidence", ("high", "medium", "low")),
            "evidence_counts": ordered_counts(own, "evidence_level", ("direct", "literature", "needs_check")),
            "evidence_tier_counts": ordered_counts(own, "evidence_tier", EVIDENCE_TIERS),
        }
        # Keep the three counts side by side, where the file already had two of them.
        entries = [(key, value) for key, value in taxon.items() if key != "evidence_tier_counts"]
        taxon.clear()
        for key, value in entries:
            taxon[key] = counts.get(key, value)
            if key == "evidence_counts":
                taxon["evidence_tier_counts"] = counts["evidence_tier_counts"]


def check_rows(rows: list[dict[str, Any]]) -> list[str]:
    """What must hold for any published audited table."""
    errors = []
    if len({row["id"] for row in rows}) != len(rows):
        errors.append("Record IDs repeat.")
    for row in rows:
        missing = [field for field in AUDIT_FIELDS if field not in row]
        if missing:
            errors.append(f"{row['id']} lacks {missing}")
            continue
        level = EVIDENCE_LEVEL_OF_TIER.get(row["evidence_tier"])
        if (row["evidence_level"], row["confidence"]) != (level, CONFIDENCE_OF_LEVEL.get(level)):
            errors.append(f"{row['id']}: {row['evidence_tier']} does not go with {row['evidence_level']}/{row['confidence']}")
        if row["locality_scope"] not in LOCALITY_SCOPES:
            errors.append(f"{row['id']}: unknown locality scope {row['locality_scope']}")
        internal = INTERNAL_FIELDS & set(row) | INTERNAL_NESTED_FIELDS & set(row["corroborating_evidence"] or ())
        if internal:
            errors.append(f"{row['id']} still has internal fields {sorted(internal)}")
        errors += [f"{row['id']} contains a {name}" for name in private_text(row)]
    return errors


def check_audit_of_december_2026(rows: list[dict[str, Any]]) -> list[str]:
    """The agreed counts of this audit, and the three Datura stramonium records."""
    errors = []
    for label, found, expected in (
            ("rows", len(rows), EXPECTED_ROWS),
            ("evidence tiers", dict(Counter(row["evidence_tier"] for row in rows)), EXPECTED_TIERS),
            ("locality scopes", dict(Counter(row["locality_scope"] for row in rows)), EXPECTED_SCOPES)):
        if found != expected:
            errors.append(f"{label}: {found}, expected {expected}")
    datura = {row["id"]: row for row in rows if row["host_taxon_name"] == "Datura stramonium"}
    if tuple(sorted(datura)) != DATURA_ROWS:
        errors.append(f"Datura stramonium has the records {sorted(datura)}, expected {DATURA_ROWS}")
    for key, row in datura.items():
        if (row["evidence_tier"], row["evidence_level"], row["confidence"]) != ("catalogue_record", "literature", "medium"):
            errors.append(f"{key} is {row['evidence_tier']}/{row['evidence_level']}/{row['confidence']}")
        if SCARE_WORDS.search(json.dumps(row, ensure_ascii=False)):
            errors.append(f"{key} still reads as doubtful")
    return errors


def write_text(path: Path, text: str) -> None:
    partial = path.with_name(f"{path.name}.partial")
    partial.write_text(text + "\n", encoding="utf-8")
    partial.replace(path)


def publish(candidate_path: Path, output_dir: Path) -> dict[str, Any]:
    candidate = load_json(candidate_path)
    associations_path, taxa_path, manifest_path = (output_dir / f"host_plant_{name}.json"
                                                   for name in ("associations", "taxa", "layers_manifest"))
    live, taxa, manifest = load_json(associations_path), load_json(taxa_path), load_json(manifest_path)

    rows = [public_row(row) for row in candidate["associations"]]
    before = {row["id"]: row for row in live["associations"]}
    if {row["id"] for row in rows} != set(before):
        raise SystemExit("The audited rows are not the published records.")
    for row in rows:
        old = before[row["id"]]
        lost = set(old) - set(row)
        if lost or any(row[key] != old[key] for key in ("butterfly_taxon", "host_taxon_slug", "source_id")):
            raise SystemExit(f"{row['id']} changed its butterfly, plant or source, or lost fields: {sorted(lost)}")
    errors = check_rows(rows) + check_audit_of_december_2026(rows)
    if errors:
        raise SystemExit("\n".join(errors[:20]))

    for document in (taxa, manifest):
        recount_taxa(document["taxa"], rows)
    metadata = public_metadata(live["metadata"], candidate["metadata"], rows)
    write_text(associations_path, json.dumps({"metadata": metadata, "associations": rows}, ensure_ascii=False,
                                             separators=(",", ":")))
    for path, document in ((taxa_path, taxa), (manifest_path, manifest)):
        write_text(path, json.dumps(document, ensure_ascii=False, indent=2))
    return metadata


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--candidate", type=Path, default=CANDIDATE)
    parser.add_argument("--output-dir", type=Path, default=OUTPUT_DIR)
    args = parser.parse_args()
    metadata = publish(args.candidate, args.output_dir)
    print(f"Published {metadata['record_count']:,} audited host records.")
    print(f"  evidence tiers: {metadata['evidence_tier_counts']}")
    print(f"  locality scopes: {metadata['locality_scope_counts']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
