#!/usr/bin/env python3
"""Deterministic taxonomic backbone builder for Wings Atlas.

Reads the immutable Butterflies of America 9-III-2024 archive (`boa_taxa.json`,
verified by SHA-256) plus versioned source override CSVs under
`data/taxonomy/sources/` and emits canonical, validated CSV tables under
`data/taxonomy/`.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sys
from pathlib import Path

EXPECTED_BOA_SHA256 = "156a079153ea6bf95c4b61e7cbe6a10dc63c5cb9299176a15ac655c912a18059"
EXPECTED_BOA_UPSTREAM_HTML_SHA256 = (
    "191c15c7797f5546e49d63e20010b82bc050c9615a377cb7c1bd0602bad66330"
)
DEFAULT_BOA_JSON = Path(
    "/home/manuel/agent-work/WingsClassificator/reports/taxonomy_v07sep26_proposal/inputs/boa_taxa.json"
)
REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TAXONOMY_DIR = REPO_ROOT / "data" / "taxonomy"

BACKBONE_COLUMNS = [
    "scientific_name",
    "rank",
    "family",
    "subfamily",
    "tribe",
    "genus",
    "species",
    "subspecies",
    "parent_name",
    "author",
    "source_type",
    "citation",
    "source_url",
    "notes",
]

SYNONYM_COLUMNS = [
    "input_name",
    "input_rank",
    "canonical_name",
    "canonical_rank",
    "mapping_type",
    "target_backbone_citation",
    "mapping_authority_citation",
    "notes",
]

PROVISIONAL_COLUMNS = [
    "input_name",
    "taxon_status",
    "tribe",
    "family",
    "record_count_stage0",
    "source_citation",
    "notes",
]

VALID_PROVISIONAL_STATUSES = {
    "undescribed_morphospecies",
    "unresolved_genus_placeholder",
    "hybrid",
    "geographic_outlier",
}

VALID_MAPPING_TYPES = {
    "synonym",
    "obsolete_genus",
    "orthographic_variant",
    "subspecies_as_species",
    "trinomial_override",
    "monotypic_nominotypical_drop",
    "dore_crosswalk",
    "subspecies_typo",
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_boa_json(boa_json_path: Path) -> dict:
    if not boa_json_path.exists():
        raise FileNotFoundError(f"BoA archive not found: {boa_json_path}")
    actual_sha = sha256_file(boa_json_path)
    if actual_sha != EXPECTED_BOA_SHA256:
        raise ValueError(
            f"BoA JSON SHA-256 mismatch: expected {EXPECTED_BOA_SHA256}, got {actual_sha}"
        )
    with boa_json_path.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    upstream_sha = data.get("metadata", {}).get("source_sha256", "")
    if upstream_sha != EXPECTED_BOA_UPSTREAM_HTML_SHA256:
        raise ValueError(
            f"BoA upstream HTML SHA-256 mismatch: expected {EXPECTED_BOA_UPSTREAM_HTML_SHA256}, got {upstream_sha}"
        )
    return data


def read_csv_rows(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def write_csv_rows(path: Path, columns: list[str], rows: list[dict[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as fh:
        writer = csv.DictWriter(fh, fieldnames=columns, lineterminator="\n")
        writer.writeheader()
        for row in rows:
            writer.writerow({c: row.get(c, "") for c in columns})


def build_backbone(boa_json_path: Path, taxonomy_dir: Path) -> dict[str, int]:
    boa = load_boa_json(boa_json_path)
    sources_dir = taxonomy_dir / "sources"

    boa_accepted = boa["accepted_taxa"]
    boa_by_name: dict[str, dict] = {}
    boa_duplicate_count = 0
    for entry in boa_accepted:
        name = entry["name"].strip()
        if name in boa_by_name:
            boa_duplicate_count += 1
            continue
        boa_by_name[name] = entry

    backbone_by_name: dict[str, dict[str, str]] = {}
    for name, entry in boa_by_name.items():
        url = (entry.get("source_url") or "https://www.butterfliesofamerica.com/L/All.htm").strip()
        backbone_by_name[name] = {
            "scientific_name": name,
            "rank": entry["rank"].strip(),
            "family": (entry.get("family") or "").strip(),
            "subfamily": (entry.get("subfamily") or "").strip(),
            "tribe": (entry.get("tribe") or "").strip(),
            "genus": (entry.get("genus") or "").strip(),
            "species": (entry.get("species") or "").strip(),
            "subspecies": (entry.get("subspecies") or "").strip(),
            "parent_name": (entry.get("parent_name") or "").strip(),
            "author": (entry.get("author") or "").strip(),
            "source_type": "boa_9_iii_2024",
            "citation": f"BoA 9-III-2024 ({url})",
            "source_url": url,
            "notes": (entry.get("distribution") or "").strip(),
        }

    specialist_rows = read_csv_rows(sources_dir / "specialist_taxa.csv")
    specialist_added = 0
    for row in specialist_rows:
        name = row["scientific_name"].strip()
        citation = row["citation"].strip()
        if not name or not citation:
            raise ValueError(f"Specialist row missing scientific_name or citation: {row}")
        if name in backbone_by_name:
            raise ValueError(f"Duplicate taxon in specialist_taxa.csv already in BoA: {name}")
        backbone_by_name[name] = {
            "scientific_name": name,
            "rank": row["rank"].strip(),
            "family": row["family"].strip(),
            "subfamily": row["subfamily"].strip(),
            "tribe": row["tribe"].strip(),
            "genus": row["genus"].strip(),
            "species": row["species"].strip(),
            "subspecies": row["subspecies"].strip(),
            "parent_name": row["parent_name"].strip(),
            "author": row["author"].strip(),
            "source_type": "specialist_override",
            "citation": citation,
            "source_url": "",
            "notes": row["notes"].strip(),
        }
        specialist_added += 1

    backbone_out = [backbone_by_name[k] for k in sorted(backbone_by_name)]
    write_csv_rows(taxonomy_dir / "backbone_taxa.csv", BACKBONE_COLUMNS, backbone_out)

    # Build and strictly validate synonym_map.csv
    syn_source = read_csv_rows(sources_dir / "synonym_rules.csv")
    syn_by_input: dict[str, dict[str, str]] = {}
    for row in syn_source:
        inp = row["input_name"].strip()
        canon = row["canonical_name"].strip()
        mtype = row["mapping_type"].strip()
        t_cit = row["target_backbone_citation"].strip()
        m_cit = row["mapping_authority_citation"].strip()
        if not inp or not canon:
            raise ValueError(f"Empty input_name or canonical_name in synonym_rules.csv: {row}")
        if inp in syn_by_input:
            raise ValueError(f"Duplicate input_name in synonym_rules.csv: {inp}")
        if mtype not in VALID_MAPPING_TYPES:
            raise ValueError(f"Invalid mapping_type {mtype!r} for {inp}")
        if not t_cit or not m_cit:
            raise ValueError(f"Missing citation for synonym rule {inp} -> {canon}")
        if canon not in backbone_by_name:
            raise ValueError(
                f"Synonym target {canon!r} (from {inp!r}) does not exist in backbone_taxa.csv"
            )
        if "BoA 9-III-2024" in t_cit and canon not in boa_by_name:
            raise ValueError(
                f"False BoA 9-III-2024 target_backbone_citation for {inp!r} -> {canon!r}: "
                "canonical target is absent from boa_taxa.json"
            )
        syn_by_input[inp] = {
            "input_name": inp,
            "input_rank": row["input_rank"].strip(),
            "canonical_name": canon,
            "canonical_rank": row["canonical_rank"].strip(),
            "mapping_type": mtype,
            "target_backbone_citation": t_cit,
            "mapping_authority_citation": m_cit,
            "notes": row["notes"].strip(),
        }

    # Strict acyclicity check (input_name ∩ canonical_name == ∅)
    syn_inputs = set(syn_by_input.keys())
    syn_targets = {r["canonical_name"] for r in syn_by_input.values()}
    cycles = syn_inputs & syn_targets
    if cycles:
        raise ValueError(f"Cycles/chains detected in synonym_map.csv: {sorted(cycles)}")

    syn_out = [syn_by_input[k] for k in sorted(syn_by_input)]
    write_csv_rows(taxonomy_dir / "synonym_map.csv", SYNONYM_COLUMNS, syn_out)

    # Build and validate provisional_taxa.csv
    prov_source = read_csv_rows(sources_dir / "provisional_taxa_source.csv")
    prov_by_input: dict[str, dict[str, str]] = {}
    for row in prov_source:
        inp = row["input_name"].strip()
        status = row["taxon_status"].strip()
        cit = row["source_citation"].strip()
        if not inp or not cit:
            raise ValueError(f"Missing input_name or source_citation in provisional_taxa_source.csv: {row}")
        if status not in VALID_PROVISIONAL_STATUSES:
            raise ValueError(f"Invalid provisional taxon_status {status!r} for {inp}")
        if inp in prov_by_input:
            raise ValueError(f"Duplicate input_name in provisional_taxa_source.csv: {inp}")
        if inp in syn_by_input:
            raise ValueError(f"Provisional taxon {inp!r} overlaps with synonym_map.csv")
        prov_by_input[inp] = {
            "input_name": inp,
            "taxon_status": status,
            "tribe": row["tribe"].strip(),
            "family": row["family"].strip(),
            "record_count_stage0": row["record_count_stage0"].strip(),
            "source_citation": cit,
            "notes": row["notes"].strip(),
        }

    prov_out = [prov_by_input[k] for k in sorted(prov_by_input)]
    write_csv_rows(taxonomy_dir / "provisional_taxa.csv", PROVISIONAL_COLUMNS, prov_out)

    return {
        "boa_raw_rows": len(boa_accepted),
        "boa_unique_names": len(boa_by_name),
        "boa_duplicates_collapsed": boa_duplicate_count,
        "specialist_taxa_added": specialist_added,
        "backbone_total": len(backbone_out),
        "synonym_rules": len(syn_out),
        "provisional_taxa": len(prov_out),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build canonical Wings Atlas taxonomy CSVs.")
    parser.add_argument("--boa-json", type=Path, default=DEFAULT_BOA_JSON)
    parser.add_argument("--taxonomy-dir", type=Path, default=DEFAULT_TAXONOMY_DIR)
    args = parser.parse_args(argv)
    summary = build_backbone(args.boa_json, args.taxonomy_dir)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
