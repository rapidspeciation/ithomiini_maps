#!/usr/bin/env python3
"""
Taxonomic Name Curation Pipeline (Backbone-First, Single-Pass)
==============================================================
Validates and curates taxonomic names in the Wings Atlas dataset against the
self-contained committed taxonomy backbone (`data/taxonomy/`), built from
Butterflies of America (9-III-2024) + cited specialist taxonomic overrides.

Runs 100% offline at prep time with zero load-time mutations and zero external
Google Sheet or GBIF Backbone API dependencies.

Usage:
  python scripts/taxonomic_curation.py                    # Curate (report only)
  python scripts/taxonomic_curation.py --apply            # Curate and write app outputs
  python scripts/taxonomic_curation.py --input data.xlsx  # External file
  python scripts/taxonomic_curation.py --test             # Test subset
"""

import argparse
import json
import logging
import sys
import time
from collections import Counter
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from scripts.curation.apply import curate_records_backbone, load_data
from scripts.curation.classify import extract_unique_names
from scripts.curation.config import CURATION_REPORT, DATA_FILE, GBIF_QC_AUDIT_FILE, TAXONOMY_DIR
from scripts.curation.report import assess_data_quality, print_quality_report
from scripts.spatial_qc import GBIF_SOURCES, compute_gbif_ids_sha256
from scripts.taxonomy.resolver import TaxonomyResolver

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger(__name__)


def load_matching_gbif_audit(records, audit_path=None):
    """Return GBIF download/QC/dedup audit metadata only when digest-bound to the current records."""
    path = Path(audit_path) if audit_path else GBIF_QC_AUDIT_FILE
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        log.warning(f"Ignoring unreadable GBIF QC audit {path}: {exc}")
        return None

    actual_gbif = sum(1 for r in records if r.get("source") in GBIF_SOURCES)
    actual_sha256 = compute_gbif_ids_sha256(records)
    expected_sha256 = payload.get("gbif_ids_sha256")
    expected_gbif = (
        payload.get("map_points_gbif_count")
        if payload.get("map_points_gbif_count") is not None
        else (payload.get("spatial_qc") or {}).get("gbif_retained_final")
    )
    if (
        not isinstance(expected_sha256, str)
        or not expected_sha256.strip()
        or expected_sha256 != actual_sha256
        or expected_gbif is None
        or int(expected_gbif) != actual_gbif
    ):
        log.info(
            f"Skipping stale GBIF QC audit {path.name}: "
            f"expected count={expected_gbif} sha256={expected_sha256}, "
            f"found count={actual_gbif} sha256={actual_sha256}"
        )
        return None

    extra = {}
    for key in ("gbif_ids_sha256", "raw_dwca_sha256", "gbif_replay_path", "spatial_qc", "duplicate_audit_c082"):
        if key in payload and payload[key] is not None:
            extra[key] = payload[key]
    return extra or None


def build_backbone_report(quality, unique_results, resolver, extra_metadata=None):
    """Build JSON report payload summarizing backbone-first curation."""
    statuses = Counter(r["curation_status"] for r in unique_results)
    taxon_statuses = Counter(r["taxon_status"] for r in unique_results)
    mapping_types = Counter(r["mapping_type"] for r in unique_results if r["mapping_type"])
    meta = {
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()),
        "backbone": "Self-contained Wings Atlas taxonomy backbone (data/taxonomy/)",
        "backbone_taxa_count": len(resolver.backbone),
        "synonym_rules_count": len(resolver.synonyms),
        "provisional_taxa_count": len(resolver.provisional),
        "retained_color_forms_rows": resolver.color_form_rows_count,
        "retained_color_forms_lookup_keys": len(resolver.color_forms),
        "api_fallback_calls": 0,
    }
    if extra_metadata:
        meta.update(extra_metadata)

    return {
        "metadata": meta,
        "quality_assessment": {k: v for k, v in quality.items() if k != "issues"},
        "quality_issues": {
            k: (dict(v) if isinstance(v, Counter) else v)
            for k, v in quality["issues"].items()
        },
        "curation_summary": {
            "total_curated": len(unique_results),
            "statuses": dict(statuses),
            "taxon_statuses": dict(taxon_statuses),
            "mapping_types": dict(mapping_types),
            "changed_unique_combinations": sum(1 for r in unique_results if r["changed"]),
        },
        "results": unique_results,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Backbone-first taxonomic name curation for Wings Atlas"
    )
    parser.add_argument("--input", "-i", type=str, default=None,
                        help="Input file (CSV, TSV, Excel, JSON)")
    parser.add_argument("--output", "-o", type=str, default=None,
                        help="Output file for curated external data")
    parser.add_argument("--taxonomy-dir", type=Path, default=TAXONOMY_DIR,
                        help="Path to committed data/taxonomy directory")
    parser.add_argument("--test", action="store_true",
                        help="Run on a test subset")
    parser.add_argument("--limit", type=int, default=50,
                        help="Max names in test mode (default: 50)")
    parser.add_argument("--report-only", action="store_true",
                        help="Only run data quality assessment")
    parser.add_argument("--apply", action="store_true",
                        help="Apply corrections and write curated dataset")
    args = parser.parse_args(argv)

    # Load self-contained taxonomy backbone
    resolver = TaxonomyResolver(args.taxonomy_dir)
    if not resolver.backbone or not resolver.synonyms:
        raise RuntimeError(
            f"Refusing to run curation with missing/empty taxonomy backbone in {args.taxonomy_dir}"
        )

    # Load data
    records, preset, input_path = load_data(args.input)

    # Step 1: Data quality assessment
    log.info("Running data quality assessment...")
    quality = assess_data_quality(records)
    print_quality_report(quality)

    if args.report_only:
        return

    # Step 2: Resolve unique names for the JSON report
    limit = args.limit if args.test else None
    names = extract_unique_names(records, limit=limit)
    log.info(f"Extracted {len(names)} unique name combinations to curate")

    start_time = time.time()
    unique_results = []
    for entry in names:
        res = resolver.resolve(entry["scientific_name"], entry.get("subspecies"))
        unique_results.append({
            "input": entry,
            "original_scientific_name": entry["scientific_name"],
            "scientific_name": res.scientific_name,
            "subspecies": res.subspecies or None,
            "curated_name": res.curated_name,
            "curation_status": res.curation_status,
            "curation_basis": res.curation_basis,
            "taxon_status": res.taxon_status,
            "changed": res.changed,
            "mapping_type": res.mapping_type,
            "name_correction": res.name_correction_payload(),
        })
    elapsed = time.time() - start_time
    log.info(f"Resolved {len(unique_results)} unique combinations in {elapsed:.2f}s (0 API calls)")

    extra_metadata = None
    if input_path.resolve() == DATA_FILE.resolve():
        extra_metadata = load_matching_gbif_audit(records)

    report = build_backbone_report(quality, unique_results, resolver, extra_metadata=extra_metadata)
    CURATION_REPORT.parent.mkdir(parents=True, exist_ok=True)
    CURATION_REPORT.write_text(json.dumps(report, indent=2, default=str, ensure_ascii=False) + "\n", encoding="utf-8")
    log.info(f"Report saved to {CURATION_REPORT}")

    # Step 3: Apply corrections if requested
    if args.apply:
        curate_records_backbone(
            records,
            taxonomy_dir=args.taxonomy_dir,
            input_path=input_path,
            output_file=args.output,
            preset=preset,
            write_outputs=True,
        )


if __name__ == "__main__":
    main()
