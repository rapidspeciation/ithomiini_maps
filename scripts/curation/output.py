"""
File writing: split-by-source JSON, image supplement, data manifest,
corrections log, and external output formats.
"""

import csv
import gzip
import json
import math
import time
import logging
from collections import Counter
from pathlib import Path

from scripts.country_utils import standardize_country
from scripts.gbif_download_api import TRIBES
from scripts.spatial_qc import SANGER_SOURCE, DORE_SOURCE

from .config import (
    OUTPUT_DIR, SOURCE_DATA_FILES, LEGACY_GBIF_SOURCES, IMAGE_SUPPLEMENT_FILE,
    CORRECTIONS_LOG_FILE, MANIFEST_FILE, PROJECT_ROOT, TAXONOMY_DIR, SEARCH_ALIASES_FILE,
)

log = logging.getLogger(__name__)


# ── Utilities ────────────────────────────────────────────────────────────────

def sanitize_for_json(records):
    """Replace float NaN with None so json.dump writes null (NaN is not valid JSON)."""
    for rec in records:
        for k, v in rec.items():
            if isinstance(v, float) and math.isnan(v):
                rec[k] = None
    return records


def _verify_taxonomy_backbone(taxonomy_dir=None):
    """Fail closed if the committed self-contained taxonomy backbone is missing or empty."""
    tdir = Path(taxonomy_dir) if taxonomy_dir else TAXONOMY_DIR
    bb_path = tdir / "backbone_taxa.csv"
    syn_path = tdir / "synonym_map.csv"
    if not bb_path.exists() or not syn_path.exists():
        raise RuntimeError(
            f"Refusing to write app outputs without self-contained taxonomy backbone tables in {tdir}"
        )
    with bb_path.open("r", encoding="utf-8", newline="") as fh:
        bb_count = sum(1 for _ in csv.DictReader(fh))
    if bb_count == 0:
        raise RuntimeError(
            f"Refusing to write app outputs with an empty taxonomy backbone: {bb_path}"
        )
    return bb_count


def write_search_aliases(taxonomy_dir=None, out_path=None):
    """Export read-only public/data/taxonomy_search_aliases.json from data/taxonomy/synonym_map.csv."""
    tdir = Path(taxonomy_dir) if taxonomy_dir else TAXONOMY_DIR
    syn_path = tdir / "synonym_map.csv"
    dest = Path(out_path) if out_path else SEARCH_ALIASES_FILE
    aliases = []
    with syn_path.open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            inp = (row.get("input_name") or "").strip()
            canon = (row.get("canonical_name") or "").strip()
            if not inp or not canon or inp == canon:
                continue
            parts = canon.split()
            canon_sp = f"{parts[0]} {parts[1]}" if len(parts) >= 2 else canon
            aliases.append({
                "old_name": inp,
                "current_name": canon,
                "canonical_species": canon_sp,
                "input_rank": (row.get("input_rank") or "").strip(),
                "canonical_rank": (row.get("canonical_rank") or "").strip(),
                "mapping_type": (row.get("mapping_type") or "").strip(),
                "reference": (row.get("mapping_authority_citation") or "").strip(),
            })
    payload = {
        "version": 1,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "data/taxonomy/synonym_map.csv",
        "count": len(aliases),
        "aliases": aliases,
    }
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    log.info(f"  Search aliases: {len(aliases)} entries -> {dest.name}")
    return dest


# ── App outputs (split by source) ────────────────────────────────────────────

def write_app_outputs(curated_records, corrections_log, records, stats,
                      correction_tables=None, taxonomy_dir=None, merged_ssp_typos=None):
    """Write split-by-source outputs for the app's lazy-loading pipeline."""
    correction_tables = correction_tables or {}
    sanitize_for_json(curated_records)

    # Fail closed if the self-contained taxonomy backbone is missing or empty.
    backbone_count = _verify_taxonomy_backbone(taxonomy_dir=taxonomy_dir)

    # Run post-curation mimicry assignment (with pre-rename fallback and
    # Pagyris euryanassa <- Placidina euryanassa crosswalk) against Doré's
    # public Zenodo 5777463 subspecies classification, and Heliconiini s.s. rings
    # against Pérochon's (Zenodo 17236958).
    from scripts.process_data import (
        DORE_CURATION_DECISIONS_PATH,
        DORE_SPATIAL_CHECK,
        EXPECTED_DORE_RECORDS,
        assign_post_curation_mimicry,
        build_mimicry_lookup,
        load_mimicry_classification_df,
        merge_perochon_mimicry_lookup,
        normalize_mimicry,
        reconcile_map_record,
    )

    build_mimicry_lookup(load_mimicry_classification_df())
    merge_perochon_mimicry_lookup()
    for rec in curated_records:
        reconcile_map_record(rec)
        assign_post_curation_mimicry(rec)
        for ring_field in ("mimicry_ring", "mimicry_ring_male", "mimicry_ring_female"):
            val = rec.get(ring_field)
            if val and val not in ("Unknown", "Sex-dependent"):
                rec[ring_field] = normalize_mimicry(val)
        if rec.get("source") == DORE_SOURCE:
            rec["spatial_check"] = DORE_SPATIAL_CHECK
        if 'country' in rec:
            rec['country'] = standardize_country(rec['country'])

    source_groups = {}
    for rec in curated_records:
        if rec.get("source") in LEGACY_GBIF_SOURCES:
            rec["source"] = "GBIF (Museums & other)"
        source_groups.setdefault(rec["source"], []).append(rec)

    # Fail closed if the Doré Zenodo 5777452 layer is missing or truncated, and
    # refresh scripts/dore_curation_decisions.json so deploy builds stay identical.
    dore_rows = source_groups.get(DORE_SOURCE, [])
    if len(dore_rows) != EXPECTED_DORE_RECORDS:
        raise RuntimeError(
            f"Doré Zenodo 5777452 count mismatch in write_app_outputs: "
            f"got {len(dore_rows)}, expected {EXPECTED_DORE_RECORDS}"
        )
    _write_dore_curation_decisions(dore_rows, DORE_CURATION_DECISIONS_PATH, DORE_SPATIAL_CHECK)

    # Export read-only search aliases for frontend autocomplete & URL canonicalization
    write_search_aliases(taxonomy_dir=taxonomy_dir, out_path=OUTPUT_DIR / SEARCH_ALIASES_FILE.name)

    # Generate image supplement
    _write_image_supplement(curated_records, source_groups)

    # Generate data manifest for the app
    _write_manifest(source_groups)

    # Remove legacy curated file if it exists
    legacy = OUTPUT_DIR / "map_points_curated.json"
    if legacy.exists():
        legacy.unlink()
        log.info(f"  Removed legacy file: {legacy.name}")

    # Write corrections log
    write_corrections_log(corrections_log, records, stats,
                          correction_tables, backbone_count=backbone_count,
                          merged_ssp_typos=merged_ssp_typos)

    print_correction_summary(records, corrections_log, stats, OUTPUT_DIR)


def _write_image_supplement(curated_records, source_groups):
    """
    Generate image supplement: non-Sanger records filling Sanger image gaps.
    iNaturalist images preferred over GBIF. Ring gaps are filled per tribe, so a ring
    shared by Ithomiini and Heliconiini keeps a photo of each.
    """
    sanger_records = source_groups.get("Sanger Institute", [])

    sanger_has_image = set()
    sanger_species = set()
    sanger_ring_images = set()

    for rec in sanger_records:
        key = (rec.get("scientific_name", ""), rec.get("subspecies", ""))
        sanger_species.add(key)
        if rec.get("image_url"):
            sanger_has_image.add(key)
            ring = rec.get("mimicry_ring")
            if ring and ring != "Unknown":
                sanger_ring_images.add((rec.get("tribe"), ring))

    species_needing_images = sanger_species - sanger_has_image
    all_rings = {(rec.get("tribe"), rec["mimicry_ring"]) for rec in curated_records
                 if rec.get("mimicry_ring") and rec["mimicry_ring"] != "Unknown"}
    rings_needing_images = all_rings - sanger_ring_images

    # One representative per gap, preferring iNaturalist
    non_sanger_with_img = [
        r for r in curated_records
        if r.get("source") != "Sanger Institute" and r.get("image_url")
    ]
    non_sanger_with_img.sort(key=lambda r: (0 if r.get("source") == "iNaturalist" else 1))

    supplement = []
    filled_species = set()
    filled_rings = set()

    for rec in non_sanger_with_img:
        key = (rec.get("scientific_name", ""), rec.get("subspecies", ""))
        ring = (rec.get("tribe"), rec.get("mimicry_ring", ""))
        need_species = key in species_needing_images and key not in filled_species
        need_ring = ring in rings_needing_images and ring not in filled_rings
        if need_species or need_ring:
            supplement.append(rec)
            if need_species:
                filled_species.add(key)
            if need_ring:
                filled_rings.add(ring)

    with open(IMAGE_SUPPLEMENT_FILE, "w", encoding="utf-8") as f:
        json.dump(supplement, f, separators=(",", ":"), default=str, ensure_ascii=False)
    log.info(f"  Image supplement: {len(supplement)} records -> "
             f"{IMAGE_SUPPLEMENT_FILE.name} "
             f"(species gaps: {len(filled_species)}, ring gaps: {len(filled_rings)})")


def write_chunks(rows, stem, tribe, source, limit=20_000_000):
    """Split at record boundaries, counting UTF-8 bytes including punctuation."""
    from scripts.process_data import is_species_level_row

    parts, species = [], set()
    size = 2
    index = 1

    def save():
        chunk_id = f"{tribe.lower()}_{stem}_{index:03}"
        path = OUTPUT_DIR / "occurrences" / f"{chunk_id}.json"
        path.parent.mkdir(exist_ok=True)
        payload = b"[" + b",".join(parts) + b"]"
        path.write_bytes(payload)
        return dict(id=chunk_id, tribe=tribe, source=source,
                    path=path.relative_to(OUTPUT_DIR).as_posix(), count=len(parts),
                    bytes=len(payload), species_count=len(species),
                    gzip_bytes=len(gzip.compress(payload, compresslevel=6, mtime=0)))

    for row in rows:
        item = json.dumps(row, separators=(",", ":"), ensure_ascii=False,
                          allow_nan=False, default=str).encode()
        if len(item) + 2 > limit:
            raise ValueError("Single record exceeds chunk budget")
        if parts and size + 1 + len(item) > limit:
            yield save()
            parts, species, size = [], set(), 2
            index += 1
        size += len(item) + bool(parts)
        parts.append(item)
        if is_species_level_row(row):
            species.add(row["scientific_name"])
    if parts:
        yield save()


def tribe_taxa(source_groups):
    """Index every searchable name, including lineages and higher ranks."""
    index = {tribe: {"species": set(), "genus": set()} for tribe in TRIBES}
    for rows in source_groups.values():
        for row in rows:
            taxa = index.get(row.get("tribe"))
            if taxa is None:
                continue
            if row.get("scientific_name"):
                taxa["species"].add(row["scientific_name"])
            if row.get("genus"):
                taxa["genus"].add(row["genus"])
    return {tribe: {level: sorted(names) for level, names in taxa.items()}
            for tribe, taxa in index.items()}


def ring_record_counts(source_groups, ring_tribes):
    """Records per ring over all sources, so the app can tell an unloaded ring from an empty one."""
    counts = Counter(row.get("mimicry_ring") for rows in source_groups.values() for row in rows)
    return {ring: counts[ring] for ring in sorted([*ring_tribes, "Sex-dependent"])}


def _write_dore_curation_decisions(dore_rows, decisions_path, spatial_check):
    """Persist deterministic species-level curation decisions for Zenodo 5777452."""
    decisions = {}
    for rec in dore_rows:
        orig_sci = rec.get("scientific_name_original") or rec["scientific_name"]
        entry = {
            "scientific_name": rec["scientific_name"],
            "genus": rec["genus"],
            "species": rec["species"],
            "subspecies": rec.get("subspecies"),
            "curation_status": rec.get("curation_status", "not_curated"),
        }
        if rec.get("scientific_name_original"):
            entry["scientific_name_original"] = rec["scientific_name_original"]
        if rec.get("subspecies_original"):
            entry["subspecies_original"] = rec["subspecies_original"]
        if "curated_name" in rec:
            entry["curated_name"] = rec["curated_name"]
        if "curation_basis" in rec:
            entry["curation_basis"] = rec["curation_basis"]
        if "taxon_status" in rec:
            entry["taxon_status"] = rec["taxon_status"]
        if rec.get("name_correction"):
            entry["name_correction"] = rec["name_correction"]
        if "literature_action" in rec and rec["literature_action"] is not None:
            entry["literature_action"] = rec["literature_action"]
        existing = decisions.get(orig_sci)
        if existing is not None and existing != entry:
            raise ValueError(
                f"Inconsistent Doré curation decisions for {orig_sci!r}: {existing} vs {entry}"
            )
        decisions[orig_sci] = entry
    payload = {
        "source_doi": "10.5281/zenodo.5777452",
        "species_count": len(decisions),
        "spatial_check": spatial_check,
        "decisions": dict(sorted(decisions.items())),
    }
    Path(decisions_path).write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def _write_manifest(source_groups):
    """Version 2 retains single-file metadata for Sanger and Doré."""
    from scripts.process_data import EXPECTED_DORE_RECORDS, ring_tribes

    if set(source_groups) - SOURCE_DATA_FILES.keys():
        raise ValueError("Unrecognized source")
    dore_count = len(source_groups.get(DORE_SOURCE, []))
    if dore_count != EXPECTED_DORE_RECORDS:
        raise RuntimeError(
            f"Refusing to write manifest with invalid Doré record count: "
            f"{dore_count} != {EXPECTED_DORE_RECORDS}"
        )
    chunks, sources = [], {}
    for source, filename in SOURCE_DATA_FILES.items():
        if source in LEGACY_GBIF_SOURCES:
            continue
        rows = source_groups.get(source, [])
        info = sources[source] = dict(records=len(rows), default=source == SANGER_SOURCE)
        if source in (SANGER_SOURCE, DORE_SOURCE):
            info["file"] = filename
            info["by_tribe"] = Counter(row.get("tribe") or "Unassigned" for row in rows)
            path = OUTPUT_DIR / filename
            path.write_text(json.dumps(rows, separators=(",", ":"), ensure_ascii=False,
                                       allow_nan=False, default=str), encoding="utf-8")
            if path.stat().st_size > 25_000_000:
                raise ValueError(f"{filename} exceeds file budget")
            continue
        grouped = {tribe: [] for tribe in TRIBES}
        for row in rows:
            if row.get("tribe") not in grouped:
                raise ValueError(f"Unresolved external tribe for GBIF {row.get('id')}")
            grouped[row["tribe"]].append(row)
        stem = Path(filename).stem.removeprefix("map_points_")
        for tribe, group in grouped.items():
            chunks.extend(write_chunks(group, stem, tribe, source))
        info["chunks"] = [c["id"] for c in chunks if c["source"] == source]

    tribes_of_ring = ring_tribes()
    manifest = dict(version=2, tribes=list(TRIBES), sources=sources, chunks=chunks,
                    taxa=tribe_taxa(source_groups), ring_tribes=tribes_of_ring,
                    ring_counts=ring_record_counts(source_groups, tribes_of_ring),
                    image_supplement=IMAGE_SUPPLEMENT_FILE.name,
                    generated_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    MANIFEST_FILE.write_text(json.dumps(manifest, indent=2) + "\n")
    current = {OUTPUT_DIR / c["path"] for c in chunks}
    for path in (OUTPUT_DIR / "occurrences").glob("*.json"):
        if path not in current:
            path.unlink()


def write_corrections_log(corrections_log, records, stats,
                          correction_tables, backbone_count=0,
                          log_file=None, merged_ssp_typos=None):
    """Write corrections log JSON."""
    out_path = log_file or CORRECTIONS_LOG_FILE
    ssp_typos = merged_ssp_typos or correction_tables.get("ssp_typos", {})
    summary = {
        "applied_at": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()),
        "total_records": len(records),
        "stats": dict(stats),
        "total_corrections": len(corrections_log),
        "corrections": corrections_log,
        "correction_tables": {
            "spelling_corrections": correction_tables.get("spelling", {}),
            "dataset_correct_over_gbif": {
                k: v[1] for k, v in correction_tables.get("overrides", {}).items()
            },
            "subspecies_as_species": {
                k: f"{v[0]} {v[1]}" for k, v in correction_tables.get("subspecies_remap", {}).items()
            },
            "valid_species_not_in_gbif_count": len(correction_tables.get("valid_not_in_gbif", set())),
            "subspecies_typos": {
                f"{k[0]} {k[1]}": v[0] for k, v in ssp_typos.items()
            },
            "subspecies_typos_manual_count": len(correction_tables.get("ssp_typos", {})),
            "subspecies_typos_total_count": len(ssp_typos),
            "backbone_taxa_count": backbone_count,
        },
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, default=str)
    log.info(f"Corrections log written to {out_path}")


def print_correction_summary(records, corrections_log, stats, output_path):
    """Print correction summary to console."""
    print(f"\n{'=' * 70}")
    print("CORRECTIONS APPLIED")
    print(f"{'=' * 70}")
    print(f"Total records:        {len(records):,}")
    print(f"Records corrected:    {stats.get('corrected', 0):,}")
    print(f"Total corrections:    {len(corrections_log)}")
    print(f"\nCorrection breakdown:")
    for ctype, count in Counter(c["type"] for c in corrections_log).most_common():
        print(f"  {ctype:35s}  {count:,}")
    print(f"\nOutput: {output_path}")


# ── External file output (CSV, Excel, etc.) ──────────────────────────────────

def write_external_output(curated_records, corrections_log, records,
                          stats, input_path, output_file, preset,
                          correction_tables=None, backbone_count=0,
                          merged_ssp_typos=None):
    """Write curated output for external files (CSV, TSV, Excel)."""
    correction_tables = correction_tables or {}
    input_path = Path(input_path)
    ext = input_path.suffix.lower()

    if output_file:
        out_path = Path(output_file)
        if not out_path.is_absolute():
            out_path = PROJECT_ROOT / out_path
    else:
        out_path = input_path.parent / f"{input_path.stem}_curated{ext}"

    out_records = []
    for rec in curated_records:
        out = dict(rec)
        out.setdefault("curation_status", "not_curated")
        out.setdefault("scientific_name_original", None)
        out.setdefault("curated_name", out.get("scientific_name", ""))
        out.pop("literature_action", None)
        out_records.append(out)

    if ext == ".json":
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(out_records, f, indent=2, default=str, ensure_ascii=False)
    elif ext in (".csv", ".tsv"):
        if out_records:
            delimiter = "\t" if ext == ".tsv" else ","
            with open(out_path, "w", newline="", encoding="utf-8") as f:
                writer = csv.DictWriter(f, fieldnames=list(out_records[0].keys()),
                                        delimiter=delimiter)
                writer.writeheader()
                writer.writerows(out_records)
    elif ext in (".xlsx", ".xls"):
        try:
            import pandas as pd
        except ImportError:
            log.error("pandas and openpyxl required for Excel. Falling back to CSV.")
            csv_path = out_path.with_suffix(".csv")
            with open(csv_path, "w", newline="", encoding="utf-8") as f:
                writer = csv.DictWriter(f, fieldnames=list(out_records[0].keys()))
                writer.writeheader()
                writer.writerows(out_records)
            out_path = csv_path
        else:
            pd.DataFrame(out_records).to_excel(out_path, index=False)

    log.info(f"Curated dataset written to {out_path}")

    log_path = out_path.parent / f"{out_path.stem}_corrections.json"
    write_corrections_log(corrections_log, records, stats,
                          correction_tables, backbone_count=backbone_count,
                          log_file=log_path, merged_ssp_typos=merged_ssp_typos)

    print_correction_summary(records, corrections_log, stats, out_path)
