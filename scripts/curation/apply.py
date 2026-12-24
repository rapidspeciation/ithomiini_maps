"""
Apply curation corrections to dataset records.
"""

import csv
import json
import re
import sys
import logging
from pathlib import Path
from collections import Counter

from .config import (
    DATA_FILE, PROJECT_ROOT, COLUMN_PRESETS, TAXONOMY_DIR,
)
from .classify import classify_subspecies
from .corrections import detect_subspecies_typos
from .output import (
    sanitize_for_json, write_app_outputs, write_external_output,
)
from scripts.taxonomy.resolver import TaxonomyResolver

log = logging.getLogger(__name__)


# ── Column mapping ───────────────────────────────────────────────────────────

def detect_column_preset(columns):
    """Auto-detect column mapping from available column names."""
    col_set = set(columns)
    if "Genus" in col_set and "Species" in col_set and "Sub.species" in col_set:
        return "dore_excel"
    if "scientific_name" in col_set:
        return "map_points"
    if "genus" in col_set and "species" in col_set:
        return "csv_standard"
    return None


def normalize_record(row, preset_name):
    """Normalize a record from any supported format into internal format."""
    preset = COLUMN_PRESETS[preset_name]
    col_for = {v: k for k, v in preset.items()}  # reverse: internal -> source column

    out = dict(row)  # pass through all columns

    genus = str(row.get(col_for.get("genus", "genus"), "")).strip()
    species_epithet = str(row.get(col_for.get("species", "species"), "")).strip()

    ssp_col = col_for.get("subspecies")
    ssp_raw = row.get(ssp_col, "") if ssp_col else ""
    subspecies = str(ssp_raw).strip() if ssp_raw and str(ssp_raw).strip() not in ("nan", "None", "NA", "") else None

    sci_col = col_for.get("scientific_name")
    if sci_col and sci_col in row and row[sci_col]:
        scientific_name = str(row[sci_col]).strip()
    else:
        scientific_name = f"{genus} {species_epithet}".strip()

    out["scientific_name"] = scientific_name
    out["genus"] = genus
    out["species"] = species_epithet
    out["subspecies"] = subspecies
    return out


# ── Data loading ─────────────────────────────────────────────────────────────

def load_data(input_file=None):
    """
    Load a dataset from JSON, CSV, TSV, or Excel.
    Returns: (records, preset_name, input_path)
    """
    path = Path(input_file) if input_file else DATA_FILE
    if not path.is_absolute():
        path = PROJECT_ROOT / path

    log.info(f"Loading data from {path}")
    ext = path.suffix.lower()

    if ext == ".json":
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
        preset = detect_column_preset(raw[0].keys()) if raw else "map_points"
        records = [normalize_record(r, preset) for r in raw]

    elif ext in (".csv", ".tsv"):
        delimiter = "\t" if ext == ".tsv" else ","
        with open(path, newline="", encoding="utf-8") as f:
            raw = list(csv.DictReader(f, delimiter=delimiter))
        preset = detect_column_preset(raw[0].keys()) if raw else "csv_standard"
        if not preset:
            log.error(f"Could not detect column mapping for {path}.")
            sys.exit(1)
        records = [normalize_record(r, preset) for r in raw]

    elif ext in (".xlsx", ".xls"):
        try:
            import pandas as pd
        except ImportError:
            log.error("pandas and openpyxl required for Excel files.")
            sys.exit(1)
        df = pd.read_excel(path)
        preset = detect_column_preset(df.columns)
        if not preset:
            log.error(f"Could not detect column mapping for {path}.")
            sys.exit(1)
        raw = df.where(df.notna(), None).to_dict("records")
        records = [normalize_record(r, preset) for r in raw]
    else:
        log.error(f"Unsupported file format: {ext}")
        sys.exit(1)

    log.info(f"Loaded {len(records):,} records (format: {preset}, file: {path.name})")
    return records, preset, path


# ── Backbone-first single-pass curation ──────────────────────────────────────

def curate_records_backbone(
    records,
    taxonomy_dir=None,
    input_path=None,
    output_file=None,
    preset=None,
    write_outputs=True,
):
    """Run deterministic single-pass curation against data/taxonomy/ via TaxonomyResolver.

    Populates scientific_name, genus, species, subspecies, scientific_name_original,
    subspecies_original, curated_name, curation_status, curation_basis, taxon_status,
    and name_correction ({recorded_as, reference}) directly on disk so the frontend
    performs zero load-time record mutations.
    """
    tdir = Path(taxonomy_dir) if taxonomy_dir else TAXONOMY_DIR
    resolver = TaxonomyResolver(tdir)
    if not resolver.backbone or not resolver.synonyms:
        raise RuntimeError(f"Taxonomy backbone in {tdir} is empty or incomplete")

    is_app_data = (
        input_path is None
        or Path(input_path).resolve() == DATA_FILE.resolve()
    )
    log.info(
        f"Running backbone-first curation on {len(records):,} records "
        f"({len(resolver.backbone):,} backbone taxa, {len(resolver.synonyms):,} synonym rules)..."
    )

    curated_records = []
    corrections_log = []
    stats = Counter()

    for rec in records:
        curated = dict(rec)
        raw_sci = rec.get("scientific_name") or ""
        raw_ssp = rec.get("subspecies")
        prior_ssp_orig = rec.get("subspecies_original")

        res = resolver.resolve(raw_sci, raw_ssp)

        curated["scientific_name"] = res.scientific_name
        if res.genus:
            curated["genus"] = res.genus
        elif res.taxon_status == "higher_rank_or_unidentified" or not curated.get("genus"):
            curated["genus"] = "Unknown"
        if res.species:
            curated["species"] = res.species
        elif res.taxon_status == "higher_rank_or_unidentified" or not curated.get("species"):
            curated["species"] = "sp."
        curated["subspecies"] = res.subspecies or None
        curated["curated_name"] = res.curated_name or curated["scientific_name"]
        curated["curation_status"] = res.curation_status
        curated["curation_basis"] = res.curation_basis
        curated["taxon_status"] = res.taxon_status
        curated.pop("literature_action", None)

        if res.changed:
            if res.scientific_name_original:
                curated["scientific_name_original"] = res.scientific_name_original
            else:
                curated.pop("scientific_name_original", None)
            if res.subspecies_original:
                curated["subspecies_original"] = res.subspecies_original
            elif prior_ssp_orig and curated["subspecies"] == (raw_ssp or None):
                curated["subspecies_original"] = prior_ssp_orig
            else:
                curated.pop("subspecies_original", None)
            payload = res.name_correction_payload()
            if payload:
                curated["name_correction"] = payload
            else:
                curated.pop("name_correction", None)

            corrections_log.append({
                "type": res.mapping_type or res.curation_status,
                "original": res.scientific_name_original or raw_sci,
                "original_subspecies": res.subspecies_original or (raw_ssp or ""),
                "corrected": res.scientific_name,
                "corrected_subspecies": res.subspecies,
                "curated_name": res.curated_name,
                "source": res.reference or res.curation_basis,
            })
            stats["corrected"] += 1
        else:
            curated.pop("scientific_name_original", None)
            curated.pop("name_correction", None)
            if res.subspecies_original:
                curated["subspecies_original"] = res.subspecies_original
            elif prior_ssp_orig and curated["subspecies"] == (raw_ssp or None):
                curated["subspecies_original"] = prior_ssp_orig
            else:
                curated.pop("subspecies_original", None)
            stats[res.curation_status] += 1

        curated_records.append(curated)

    if write_outputs:
        if is_app_data:
            write_app_outputs(
                curated_records,
                corrections_log,
                records,
                stats,
                correction_tables={},
                taxonomy_dir=tdir,
            )
        else:
            write_external_output(
                curated_records,
                corrections_log,
                records,
                stats,
                input_path,
                output_file,
                preset,
                correction_tables={},
                backbone_count=len(resolver.backbone),
            )

    return curated_records, corrections_log, stats


# ── Legacy GBIF-cache apply helper (retained for unit-test compatibility) ────

def apply_corrections(records, results, correction_tables, reference_species=None,
                      input_path=None, output_file=None, preset=None,
                      accepted_subspecies=None, taxonomy_dir=None):
    """
    Apply curation results to a dataset and write output.
    """
    reference_species = reference_species or set()
    is_app_data = (input_path is None or
                   Path(input_path).resolve() == DATA_FILE.resolve())
    log.info("Applying corrections to dataset...")

    # Build lookup: (original_scientific_name, subspecies) -> result
    result_lookup = {}
    for r in results:
        original = r.get("original_scientific_name", r["input"]["scientific_name"])
        ssp = r["input"].get("subspecies") or ""
        result_lookup[(original, ssp)] = r

    # Detect + merge subspecies typos (auto-detected + manual)
    accepted_set = (
        {(sp.lower(), ssp.lower()) for sp, ssp in accepted_subspecies}
        if accepted_subspecies
        else set()
    )
    auto_ssp_typos = detect_subspecies_typos(records, accepted_subspecies=accepted_set)
    manual_typos = correction_tables.get("ssp_typos", {})
    merged_ssp_typos = dict(auto_ssp_typos)
    merged_ssp_typos.update(manual_typos)  # manual wins
    if auto_ssp_typos:
        auto_only = set(auto_ssp_typos) - set(manual_typos)
        overlap = set(auto_ssp_typos) & set(manual_typos)
        log.info(
            f"Subspecies typo detection: {len(auto_ssp_typos)} auto-detected, "
            f"{len(manual_typos)} manual, {len(auto_only)} new from auto, "
            f"{len(overlap)} confirmed by both -> {len(merged_ssp_typos)} total"
        )

    # Apply corrections
    corrections_log = []
    curated_records = []
    stats = Counter()

    spelling = correction_tables.get("spelling", {})
    subspecies_remap = correction_tables.get("subspecies_remap", {})

    for rec in records:
        curated = dict(rec)
        sci_name = rec.get("scientific_name", "")
        subspecies = rec.get("subspecies") or ""
        key = (sci_name, subspecies)

        curation = result_lookup.get(key)
        if not curation:
            curated["curation_status"] = "not_curated"
            curated_records.append(curated)
            stats["not_curated"] += 1
            continue

        status = curation["status"]
        flags = set(curation.get("flags", []))
        curated["curation_status"] = status
        curated["curated_name"] = curation.get("curated_name", sci_name)
        curated["curation_basis"] = curation.get("curation_basis")
        curated["literature_action"] = curation.get("literature_action")

        changed = False
        lookup_name = sci_name

        # Spelling corrections
        if "SPELLING_CORRECTED" in flags:
            corrected = spelling.get(sci_name)
            if corrected:
                parts = corrected.split()
                curated["scientific_name_original"] = sci_name
                curated["scientific_name"] = corrected
                if len(parts) >= 2:
                    curated["genus"] = parts[0]
                    curated["species"] = parts[1]
                corrections_log.append({
                    "type": "spelling_correction",
                    "original": sci_name, "corrected": corrected,
                    "subspecies": subspecies, "source": "literature review",
                })
                lookup_name = corrected
                changed = True

        # Synonym resolution (narrow gate: synonym_resolved OR SPELLING_CORRECTED+SYNONYM;
        # skip if Sanger taxonomy keeps lookup_name)
        if (
            (status == "synonym_resolved" or {"SPELLING_CORRECTED", "SYNONYM"} <= flags)
            and curation.get("accepted_name")
        ):
            accepted = curation["accepted_name"]
            acc_name = accepted.get("canonicalName", "")
            acc_rank = accepted.get("rank", "")
            if acc_name and acc_name != lookup_name:
                if lookup_name.lower() in reference_species:
                    curated["curation_basis"] = "Ref. Taxonomy"
                    corrections_log.append({
                        "type": "reference_taxonomy_override",
                        "original": lookup_name, "gbif_wanted": acc_name,
                        "kept": lookup_name, "source": "reference taxonomy",
                    })
                else:
                    parts = acc_name.split()
                    curated["scientific_name_original"] = sci_name
                    if acc_rank == "SUBSPECIES" and len(parts) >= 3:
                        curated["scientific_name"] = f"{parts[0]} {parts[1]}"
                        curated["genus"] = parts[0]
                        curated["species"] = parts[1]
                        if not subspecies:
                            curated["subspecies"] = parts[2]
                        corrections_log.append({
                            "type": "synonym_resolution",
                            "original": sci_name, "accepted": acc_name,
                            "accepted_species": f"{parts[0]} {parts[1]}",
                            "accepted_subspecies": parts[2],
                            "accepted_rank": acc_rank,
                            "subspecies": subspecies, "source": "GBIF backbone",
                        })
                    else:
                        curated["scientific_name"] = acc_name
                        if len(parts) >= 2:
                            curated["genus"] = parts[0]
                            curated["species"] = parts[1]
                        corrections_log.append({
                            "type": "synonym_resolution",
                            "original": sci_name, "accepted": acc_name,
                            "subspecies": subspecies, "source": "GBIF backbone",
                        })
                    changed = True

        # Subspecies-as-species reclassification
        ssp_remap = subspecies_remap.get(lookup_name.lower())
        if ssp_remap:
            correct_species, ssp_epithet, source = ssp_remap
            parts = correct_species.split()
            curated["scientific_name_original"] = sci_name
            curated["scientific_name"] = correct_species
            if len(parts) >= 2:
                curated["genus"] = parts[0]
                curated["species"] = parts[1]
            if not subspecies:
                curated["subspecies"] = ssp_epithet
            corrections_log.append({
                "type": "subspecies_reclassification",
                "original_species": sci_name,
                "correct_species": correct_species,
                "subspecies_epithet": ssp_epithet, "source": source,
            })
            changed = True

        # Dual-key subspecies typo corrections (check original species key first,
        # then resolved species key; applies even after species-level correction).
        # Automatic typo rewrites never overwrite a GBIF-accepted subspecies under
        # the resolved species, and earlier curation_basis values are preserved.
        ssp_val = curated.get("subspecies") or ""
        if ssp_val:
            raw_key = (sci_name.lower(), ssp_val.lower())
            resolved_key = (curated.get("scientific_name", "").lower(), ssp_val.lower())
            ssp_fix = manual_typos.get(raw_key) or manual_typos.get(resolved_key)
            if not ssp_fix and resolved_key not in accepted_set:
                ssp_fix = auto_ssp_typos.get(raw_key) or auto_ssp_typos.get(resolved_key)
            if ssp_fix:
                correct_ssp, ssp_source = ssp_fix
                curated["subspecies_original"] = ssp_val
                curated["subspecies"] = correct_ssp
                if not changed and curated.get("curation_basis") in (None, "", "GBIF", "GBIF API"):
                    curated["curation_basis"] = "Typo Detection"
                corrections_log.append({
                    "type": "subspecies_typo",
                    "species": curated.get("scientific_name", sci_name),
                    "original_subspecies": ssp_val,
                    "corrected_subspecies": correct_ssp, "source": ssp_source,
                })
                changed = True

        # Unified curated_name synthesis from final resolved species + valid standard epithet
        if status not in ("api_error", "not_found", "higher_rank_only"):
            final_sci = curated.get("scientific_name", "")
            final_ssp = curated.get("subspecies")
            ssp_cat, ssp_clean = classify_subspecies(final_ssp)
            if ssp_cat == "standard" and ssp_clean and re.fullmatch(r"[a-z][a-z-]+", ssp_clean):
                curated["curated_name"] = f"{final_sci} {ssp_clean}"
            else:
                curated["curated_name"] = final_sci

        stats["corrected" if changed else status] += 1
        curated_records.append(curated)

    # Write output
    if is_app_data:
        write_app_outputs(curated_records, corrections_log, records, stats,
                          correction_tables, taxonomy_dir=taxonomy_dir,
                          merged_ssp_typos=merged_ssp_typos)
    else:
        write_external_output(curated_records, corrections_log, records,
                              stats, input_path, output_file, preset,
                              correction_tables, backbone_count=len(reference_species),
                              merged_ssp_typos=merged_ssp_typos)
