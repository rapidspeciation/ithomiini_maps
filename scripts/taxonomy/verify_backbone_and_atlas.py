#!/usr/bin/env python3
"""Wave-scoped verifier for the self-contained Wings Atlas taxonomy backbone and atlas data.

Supports `--wave {1,2,3,final}` so each implementation wave enforces its locked
acceptance gates cleanly without failing on downstream wave milestones.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.taxonomy.build_backbone import (  # noqa: E402
    EXPECTED_BOA_SHA256,
    EXPECTED_BOA_UPSTREAM_HTML_SHA256,
    load_boa_json,
    sha256_file,
)
from scripts.taxonomy.resolver import TaxonomyResolver  # noqa: E402

FOCAL_TRIBES = ("Ithomiini", "Heliconiini", "Haeterini")

# Exact 11 Stage 0 trinomial conflict overrides (94 records)
EXPECTED_TRINOMIAL_OVERRIDES = {
    ("Pteronymia sylvo", "carlia"): ("Pteronymia carlia", ""),
    ("Pteronymia dispaena", "inania"): ("Pteronymia inania", ""),
    ("Elzunia humboldtii", "bonplandii"): ("Elzunia bomplandii", ""),
    ("Hypoleria cidonia", "karschi"): ("Hypoleria alema", "karschi"),
    ("Pierella stollei", "boliviana"): ("Pierella lamia", "boliviana"),
    ("Pseudoscada utilla", "pusio"): ("Pseudoscada pusio", ""),
    ("Elzunia humboldtii", "regalis"): ("Elzunia regalis", ""),
    ("Elzunia humboldtii", "joiceyi"): ("Elzunia regalis", "joiceyi"),
    ("Pteronymia zabina", "brunneata"): ("Pteronymia hara", "brunneata"),
    ("Melinaea maenius", "tarapotensis"): ("Melinaea satevis", "tarapotensis"),
    ("Ithomia galata", "jucunda"): ("Ithomia jucunda", ""),
}

# Exact 26 excluded Doré labels (634 rows)
EXPECTED_DORE_26 = {
    # 7 biological crosswalks (6 Stage 0 + 1 Wave 1 verified)
    "Genus2 andromica": ("accepted", "Greta andromica"),
    "Genus2 annette": ("accepted", "Greta annette"),
    "Pseudoscada timnaEASTERN": ("accepted", "Pseudoscada timna"),
    "Pseudoscada timnaWESTERN": ("accepted", "Pseudoscada timna"),
    "Ithomia terraEAST": ("accepted", "Ithomia terra"),
    "Pteronymia veiaEAST": ("accepted", "Pteronymia veia"),
    "Pseudoscada timnaCOSTARICA": ("accepted", "Pseudoscada pusio"),
    # 10 undescribed morphospecies
    "Brevioleria nsp1": ("undescribed_morphospecies", "Brevioleria nsp1"),
    "Episcada nsp1": ("undescribed_morphospecies", "Episcada nsp1"),
    "Genus1 nsp1": ("undescribed_morphospecies", "Genus1 nsp1"),
    "Hypomenitis nspC": ("undescribed_morphospecies", "Hypomenitis nspC"),
    "Hypomenitis nspD": ("undescribed_morphospecies", "Hypomenitis nspD"),
    "Hypomenitis nspE": ("undescribed_morphospecies", "Hypomenitis nspE"),
    "Napeogenes nsp1": ("undescribed_morphospecies", "Napeogenes nsp1"),
    "Napeogenes nsp2": ("undescribed_morphospecies", "Napeogenes nsp2"),
    "Oleria nsp1": ("undescribed_morphospecies", "Oleria nsp1"),
    "Pteronymia nsp1": ("undescribed_morphospecies", "Pteronymia nsp1"),
    # 9 bare genus-level nsp placeholders
    "Episcada nsp": ("unresolved_genus_placeholder", "Episcada nsp"),
    "Hypomenitis nsp": ("unresolved_genus_placeholder", "Hypomenitis nsp"),
    "Hyposcada nsp": ("unresolved_genus_placeholder", "Hyposcada nsp"),
    "Hypothyris nsp": ("unresolved_genus_placeholder", "Hypothyris nsp"),
    "Oleria nsp": ("unresolved_genus_placeholder", "Oleria nsp"),
    "Ollantaya nsp": ("unresolved_genus_placeholder", "Ollantaya nsp"),
    "Pteronymia nsp": ("unresolved_genus_placeholder", "Pteronymia nsp"),
    "Veladyris nsp": ("unresolved_genus_placeholder", "Veladyris nsp"),
    "Velamysta nsp": ("unresolved_genus_placeholder", "Velamysta nsp"),
}

# Exact 8 Case-C subspecies_unresolved combinations (48 records)
EXPECTED_CASE_C_UNRESOLVED = [
    ("Dygoris dircenna", "pastazana", "Godyris dircenna", "pastazana"),
    ("Ithomia derasa", "travella", "Ithomia salapia", "travella"),
    ("Rhodussa cantobrica", "pamina", "Hypothyris cantobrica", "pamina"),
    ("Napeogenes pheranthes", "crocodes", "Napeogenes pharo", "crocodes"),
    ("Hypoleria vanilia", "daguana", "Hypoleria lavinia", "daguana"),
    ("Hypoleria cidonia", "iquitina", "Hypoleria sarepta", "iquitina"),
    ("Hypoleria orolina", "tenera", "Brevioleria aelia", "tenera"),
    ("Oleria ramona", "calatha", "Oleria didymaea", "calatha"),
]


def _load_json_maybe_gz(path: Path):
    if str(path).endswith(".gz"):
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            return json.load(fh)
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _load_dore_records(data_dir: Path, dore_json: Path | None = None) -> tuple[list[dict], str]:
    candidates = []
    if dore_json:
        candidates.append(dore_json)
    candidates.append(data_dir / "map_points_dore.json")
    for cand in candidates:
        if cand.exists():
            d = _load_json_maybe_gz(cand)
            pts = d["points"] if isinstance(d, dict) and "points" in d else d
            return pts, str(cand)

    # Fallback to cached Zenodo 5777452 xlsx in repo .cache (zero external deps)
    xlsx = data_dir.parent.parent / ".cache/dore_public/grid_cell_records/Ithomiini_grid_cell_records.xlsx"
    if not xlsx.exists():
        return [], "missing"
    pts = []
    with zipfile.ZipFile(xlsx) as z:
        ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        sst = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("x:si", ns):
                sst.append("".join(t.text or "" for t in si.findall(".//x:t", ns)))
        root = ET.fromstring(z.read("xl/worksheets/sheet3.xml"))
        for idx, row in enumerate(root.findall(".//x:row", ns)):
            if idx == 0:
                continue
            vals = []
            for c in row.findall("x:c", ns):
                t = c.attrib.get("t")
                v = c.find("x:v", ns)
                vals.append("" if v is None else (sst[int(v.text)] if t == "s" else (v.text or "")))
            if len(vals) >= 3:
                pts.append(
                    {
                        "id": vals[0],
                        "scientific_name": f"{vals[1]} {vals[2]}".strip(),
                        "genus": vals[1],
                        "species": vals[2],
                        "subspecies": "",
                        "tribe": "Ithomiini",
                        "source": "Dore et al. (2022)",
                        "mimicry_ring": vals[5] if len(vals) > 5 and vals[5] == vals[6] else "Sex-dependent",
                    }
                )
    return pts, str(xlsx)


def _iter_atlas_records(data_dir: Path, dore_json: Path | None = None):
    sanger_p = data_dir / "map_points_sanger.json"
    if sanger_p.exists():
        d = _load_json_maybe_gz(sanger_p)
        pts = d["points"] if isinstance(d, dict) and "points" in d else d
        for r in pts:
            yield "Meier Group", r

    dore_pts, dore_src = _load_dore_records(data_dir, dore_json)
    for r in dore_pts:
        yield f"Dore ({Path(dore_src).name})", r

    occ_dir = data_dir / "occurrences"
    if occ_dir.exists():
        for p in sorted(occ_dir.glob("*.json*")):
            d = _load_json_maybe_gz(p)
            pts = d["points"] if isinstance(d, dict) and "points" in d else d
            for r in pts:
                yield p.name, r


def verify_wave1(
    taxonomy_dir: Path,
    data_dir: Path,
    boa_json: Path,
    dore_json: Path | None = None,
) -> dict:
    errors: list[str] = []
    checks: dict[str, object] = {}

    # 1. BoA SHA-256 verification
    boa = load_boa_json(boa_json)
    boa_names = {t["name"].strip() for t in boa["accepted_taxa"]}
    checks["boa_sha256"] = sha256_file(boa_json)
    checks["boa_upstream_html_sha256"] = boa["metadata"]["source_sha256"]
    checks["boa_unique_accepted_taxa"] = len(boa_names)
    assert checks["boa_sha256"] == EXPECTED_BOA_SHA256
    assert checks["boa_upstream_html_sha256"] == EXPECTED_BOA_UPSTREAM_HTML_SHA256

    # 2. Backbone table invariants
    backbone_rows = list(csv.DictReader((taxonomy_dir / "backbone_taxa.csv").open(encoding="utf-8")))
    backbone_names = [r["scientific_name"].strip() for r in backbone_rows]
    dup_backbone = [k for k, v in Counter(backbone_names).items() if v > 1]
    if dup_backbone:
        errors.append(f"Duplicate scientific_name in backbone_taxa.csv: {dup_backbone[:10]}")
    backbone_set = set(backbone_names)
    missing_boa = boa_names - backbone_set
    if missing_boa:
        errors.append(f"backbone_taxa.csv missing {len(missing_boa)} BoA accepted taxa")
    missing_bb_cit = [r["scientific_name"] for r in backbone_rows if not r.get("citation", "").strip()]
    if missing_bb_cit:
        errors.append(f"backbone_taxa.csv has {len(missing_bb_cit)} rows with empty citation")
    checks["backbone_rows"] = len(backbone_rows)
    checks["backbone_duplicate_keys"] = len(dup_backbone)
    checks["backbone_missing_boa_taxa"] = len(missing_boa)
    checks["backbone_missing_citations"] = len(missing_bb_cit)

    # 3. Synonym map invariants
    syn_rows = list(csv.DictReader((taxonomy_dir / "synonym_map.csv").open(encoding="utf-8")))
    syn_inputs = [r["input_name"].strip() for r in syn_rows]
    dup_syn = [k for k, v in Counter(syn_inputs).items() if v > 1]
    if dup_syn:
        errors.append(f"Duplicate input_name in synonym_map.csv: {dup_syn[:10]}")
    syn_input_set = set(syn_inputs)
    syn_target_set = {r["canonical_name"].strip() for r in syn_rows}
    cycles = sorted(syn_input_set & syn_target_set)
    if cycles:
        errors.append(f"Cycles in synonym_map.csv: {cycles[:10]}")
    missing_targets = sorted(syn_target_set - backbone_set)
    if missing_targets:
        errors.append(f"Synonym targets absent from backbone_taxa.csv: {missing_targets[:10]}")

    false_boa_cits = []
    missing_syn_cits = []
    for r in syn_rows:
        t_cit = (r.get("target_backbone_citation") or "").strip()
        m_cit = (r.get("mapping_authority_citation") or "").strip()
        canon = r["canonical_name"].strip()
        if not t_cit or not m_cit:
            missing_syn_cits.append(r["input_name"])
        if "BoA 9-III-2024" in t_cit and canon not in boa_names:
            false_boa_cits.append((r["input_name"], canon, t_cit))
    if missing_syn_cits:
        errors.append(f"synonym_map.csv rows with missing citations: {missing_syn_cits[:10]}")
    if false_boa_cits:
        errors.append(f"False BoA 9-III-2024 citations in synonym_map.csv: {false_boa_cits[:10]}")

    checks["synonym_rows"] = len(syn_rows)
    checks["synonym_duplicate_keys"] = len(dup_syn)
    checks["synonym_cycles"] = len(cycles)
    checks["synonym_missing_targets"] = len(missing_targets)
    checks["synonym_missing_citations"] = len(missing_syn_cits)
    checks["synonym_false_boa_citations"] = len(false_boa_cits)

    # 4. Unresolved pending review count
    unres_path = taxonomy_dir / "unresolved_pending_review.csv"
    unres_rows = list(csv.DictReader(unres_path.open(encoding="utf-8"))) if unres_path.exists() else []
    checks["unresolved_pending_review_rows"] = len(unres_rows)

    # 5. Retained color forms table check
    rcf_rows = list(csv.DictReader((taxonomy_dir / "retained_color_forms.csv").open(encoding="utf-8")))
    rcf_groups = Counter(r["form_group"] for r in rcf_rows)
    checks["retained_color_forms_rows"] = len(rcf_rows)
    checks["retained_color_forms_groups"] = dict(rcf_groups)
    if rcf_groups.get("non_checklist_form") != 32 or rcf_groups.get("rank_disputed_boa_subspecies") != 8:
        errors.append(f"Unexpected retained_color_forms.csv group counts: {dict(rcf_groups)}")

    # 6. Resolver deterministic edge-case checks
    resolver = TaxonomyResolver(taxonomy_dir)

    # 6a. All 11 trinomial overrides
    tri_failures = []
    for (sp, ssp), (exp_sp, exp_ssp) in EXPECTED_TRINOMIAL_OVERRIDES.items():
        res = resolver.resolve(sp, ssp)
        if (res.scientific_name, res.subspecies) != (exp_sp, exp_ssp):
            tri_failures.append((sp, ssp, (exp_sp, exp_ssp), (res.scientific_name, res.subspecies)))
    if tri_failures:
        errors.append(f"Trinomial override failures: {tri_failures}")
    checks["trinomial_overrides_checked"] = len(EXPECTED_TRINOMIAL_OVERRIDES)
    checks["trinomial_overrides_passed"] = len(EXPECTED_TRINOMIAL_OVERRIDES) - len(tri_failures)

    # 6b. 3-case subspecies rules
    case_a1 = resolver.resolve("Elzunia humboldtii", "humboldtii")
    if (case_a1.scientific_name, case_a1.subspecies, case_a1.subspecies_original) != (
        "Elzunia humboldt", "humboldt", "humboldtii"
    ):
        errors.append(f"Case A failure Elzunia humboldtii humboldtii: {case_a1}")
    case_a2 = resolver.resolve("Hyalenna perasippe", "perasippe")
    if (case_a2.scientific_name, case_a2.subspecies, case_a2.subspecies_original) != (
        "Hyalenna perasippa", "perasippa", "perasippe"
    ):
        errors.append(f"Case A failure Hyalenna perasippe perasippe: {case_a2}")
    case_b = resolver.resolve("Podotricha euchroia", "euchroia")
    if (case_b.scientific_name, case_b.subspecies, case_b.subspecies_original) != (
        "Podotricha judith", "", "euchroia"
    ):
        errors.append(f"Case B failure Podotricha euchroia euchroia: {case_b}")
    case_c_failures = []
    for in_sp, in_ssp, exp_sp, exp_ssp in EXPECTED_CASE_C_UNRESOLVED:
        res = resolver.resolve(in_sp, in_ssp)
        if (res.scientific_name, res.subspecies, res.curation_status) != (
            exp_sp, exp_ssp, "subspecies_unresolved"
        ):
            case_c_failures.append((in_sp, in_ssp, res))
    if case_c_failures:
        errors.append(f"Case C subspecies_unresolved failures: {case_c_failures}")
    checks["case_c_unresolved_passed"] = len(EXPECTED_CASE_C_UNRESOLVED) - len(case_c_failures)

    # 6c. All 26 Doré excluded labels
    dore_failures = []
    for label, (exp_status, exp_name) in EXPECTED_DORE_26.items():
        res = resolver.resolve(label)
        if (res.taxon_status, res.scientific_name) != (exp_status, exp_name):
            dore_failures.append((label, (exp_status, exp_name), (res.taxon_status, res.scientific_name)))
    if dore_failures:
        errors.append(f"Doré 26-label reconciliation failures: {dore_failures}")
    checks["dore_26_labels_passed"] = len(EXPECTED_DORE_26) - len(dore_failures)

    # 7. Dry-run resolver across all 295,068 current atlas records
    total_records = 0
    focal_valid_species: dict[str, set[str]] = defaultdict(set)
    heliconiini_ss_species: set[str] = set()
    argynnini_species: set[str] = set()
    non_focal_valid_species: set[str] = set()
    status_counts: Counter[str] = Counter()
    taxon_status_counts: Counter[str] = Counter()
    focal_unresolved: Counter[tuple[str, str]] = Counter()
    renamed_records = 0
    case_c_dryrun_counts: Counter[tuple[str, str]] = Counter()
    expected_case_c_targets = {(x[2], x[3]) for x in EXPECTED_CASE_C_UNRESOLVED}

    for src_label, rec in _iter_atlas_records(data_dir, dore_json):
        total_records += 1
        res = resolver.resolve_record(rec)
        status_counts[res.curation_status] += 1
        taxon_status_counts[res.taxon_status] += 1
        if res.changed:
            renamed_records += 1
        if (res.scientific_name, res.subspecies) in expected_case_c_targets and res.curation_status == "subspecies_unresolved":
            case_c_dryrun_counts[(res.scientific_name, res.subspecies)] += 1

        rec_tribe = (rec.get("tribe") or "").strip()
        bb_tribe = res.tribe
        if res.taxon_status in ("accepted", "accepted_species_subspecies_unresolved", "retained_color_form"):
            if rec_tribe == "Ithomiini" or bb_tribe == "Ithomiini":
                focal_valid_species["Ithomiini"].add(res.scientific_name)
            elif rec_tribe == "Heliconiini" or bb_tribe in ("Heliconiini", "Argynnini"):
                focal_valid_species["Heliconiini_sl"].add(res.scientific_name)
                if bb_tribe == "Argynnini":
                    argynnini_species.add(res.scientific_name)
                else:
                    heliconiini_ss_species.add(res.scientific_name)
            elif rec_tribe == "Haeterini" or bb_tribe == "Haeterini":
                focal_valid_species["Haeterini"].add(res.scientific_name)
            else:
                non_focal_valid_species.add(res.scientific_name)
        elif res.taxon_status == "unresolved" and rec_tribe in FOCAL_TRIBES:
            focal_unresolved[(rec_tribe, res.scientific_name)] += 1

    if focal_unresolved:
        errors.append(f"Unresolved focal species on dry-run: {dict(focal_unresolved)}")

    checks["dry_run"] = {
        "total_records": total_records,
        "renamed_records": renamed_records,
        "projected_species_counts": {
            "Ithomiini": len(focal_valid_species["Ithomiini"]),
            "Heliconiini_sl": len(focal_valid_species["Heliconiini_sl"]),
            "Heliconiini_ss": len(heliconiini_ss_species),
            "Argynnini_american": len(argynnini_species),
            "Haeterini": len(focal_valid_species["Haeterini"]),
            "focal_total": (
                len(focal_valid_species["Ithomiini"])
                + len(focal_valid_species["Heliconiini_sl"])
                + len(focal_valid_species["Haeterini"])
            ),
            "non_focal_valid": len(non_focal_valid_species),
        },
        "curation_status_counts": dict(status_counts),
        "taxon_status_counts": dict(taxon_status_counts),
        "focal_unresolved": {f"{t}:{s}": c for (t, s), c in focal_unresolved.items()},
        "case_c_8_combinations_dryrun": {
            f"{sp} {ssp}": c for (sp, ssp), c in sorted(case_c_dryrun_counts.items())
        },
        "case_c_8_combinations_total_records": sum(case_c_dryrun_counts.values()),
    }

    return {"wave": 1, "passed": len(errors) == 0, "errors": errors, "checks": checks}


def verify_wave2(
    taxonomy_dir: Path,
    data_dir: Path,
    repo_root: Path,
    baseline_data_dir: Path | None = None,
) -> dict:
    errors: list[str] = []
    checks: dict[str, object] = {}

    # 1. sanger_taxonomy.csv must not be read/downloaded/imported in active scripts
    sanger_csv_refs = []
    for py_file in sorted((repo_root / "scripts").rglob("*.py")):
        if py_file.name == "verify_backbone_and_atlas.py":
            continue
        text = py_file.read_text(encoding="utf-8", errors="ignore")
        for lineno, line in enumerate(text.splitlines(), 1):
            stripped = line.strip()
            if stripped.startswith("#"):
                continue
            if "sanger_taxonomy.csv" in line or "download_sanger_taxonomy" in line:
                sanger_csv_refs.append(f"{py_file.relative_to(repo_root)}:{lineno}")
    if sanger_csv_refs:
        errors.append(f"Active scripts still reference sanger_taxonomy.csv: {sanger_csv_refs}")
    checks["sanger_taxonomy_csv_refs"] = sanger_csv_refs

    # 2. GBIF_SOURCES parity with data_manifest.json
    manifest = _load_json_maybe_gz(data_dir / "data_manifest.json")
    spatial_qc_text = (repo_root / "scripts/spatial_qc.py").read_text(encoding="utf-8")
    m = re.search(r"GBIF_SOURCES\s*=\s*\{([^}]+)\}", spatial_qc_text, re.DOTALL)
    gbif_sources = set(re.findall(r"['\"]([^'\"]+)['\"]", m.group(1))) if m else set()
    manifest_gbif_sources = {
        src for src in manifest.get("sources", {}) if "GBIF" in src or src == "iNaturalist"
    }
    missing_qc_sources = sorted(manifest_gbif_sources - gbif_sources)
    if missing_qc_sources:
        errors.append(f"Manifest GBIF sources missing from GBIF_SOURCES in spatial_qc.py: {missing_qc_sources}")
    checks["manifest_gbif_sources"] = sorted(manifest_gbif_sources)
    checks["spatial_qc_gbif_sources"] = sorted(gbif_sources)

    # 3. data_manifest.json contains 0 synonym_map input_names
    syn_inputs = {
        r["input_name"].strip()
        for r in csv.DictReader((taxonomy_dir / "synonym_map.csv").open(encoding="utf-8"))
    }
    manifest_syn_leaks = []
    for tribe, tinfo in manifest.get("taxa", {}).items():
        for sp in tinfo.get("species", []):
            if sp in syn_inputs:
                manifest_syn_leaks.append(f"{tribe}:{sp}")
    if manifest_syn_leaks:
        errors.append(f"data_manifest.json still contains {len(manifest_syn_leaks)} synonym input_names: {manifest_syn_leaks[:10]}")
    checks["manifest_synonym_leaks"] = len(manifest_syn_leaks)

    # 3b. data_manifest.json contains 0 higher-rank tribe/family/subfamily/superfamily names in genus
    higher_rank_suffix_re = re.compile(r"(ini|idae|inae|oidea)$", re.IGNORECASE)
    manifest_higher_rank_genera = []
    for tribe, tinfo in manifest.get("taxa", {}).items():
        for g in tinfo.get("genus", []):
            if higher_rank_suffix_re.search(g):
                manifest_higher_rank_genera.append(f"{tribe}:{g}")
    if manifest_higher_rank_genera:
        errors.append(
            f"data_manifest.json contains higher-rank names in genus filter: {manifest_higher_rank_genera}"
        )
    checks["manifest_higher_rank_genera"] = manifest_higher_rank_genera

    # 4. map_points_images.json has 0 uncurated synonym_map matches
    img_path = data_dir / "map_points_images.json"
    img_leaks = []
    if img_path.exists():
        imgs = _load_json_maybe_gz(img_path)
        ipts = imgs["points"] if isinstance(imgs, dict) and "points" in imgs else imgs
        resolver = TaxonomyResolver(taxonomy_dir)
        for r in ipts:
            res = resolver.resolve_record(r)
            if res.changed:
                img_leaks.append((r.get("scientific_name"), r.get("subspecies"), res.curated_name))
    if img_leaks:
        errors.append(f"map_points_images.json has uncurated rows: {img_leaks}")
    checks["map_points_images_uncurated"] = len(img_leaks)

    # 5. Uncertainty <= 10 km, 0 synonym input leaks on disk, Sequenced count == 308, mimicry baseline,
    #    plus permanent GBIF schema & genus-preservation parity guards
    over_10km = 0
    disk_syn_leaks = 0
    sequenced_count = 0
    ilplaeury1_sequenced = False
    single_ring_ithomiini = 0
    gbif_total = 0
    gbif_obs_date_non_null = 0
    gbif_seq_status_non_null = 0
    gbif_invalid_sex = 0
    gbif_empty_str_uncertainty = 0
    gbif_raw_downloader_keys = 0
    heliconiini_male = 0
    heliconiini_female = 0
    heliconiini_heliconius_count = 0
    raw_downloader_key_set = {"collection_date", "basis_of_record", "state_province", "dataset_name"}
    resolver = TaxonomyResolver(taxonomy_dir)
    for src_label, rec in _iter_atlas_records(data_dir):
        is_gbif_row = "Meier" not in src_label and "Dore" not in src_label
        unc = rec.get("coordinate_uncertainty")
        if is_gbif_row:
            gbif_total += 1
            if rec.get("observation_date") not in (None, ""):
                gbif_obs_date_non_null += 1
            if rec.get("sequencing_status") not in (None, ""):
                gbif_seq_status_non_null += 1
            if rec.get("sex") not in (None, "male", "female"):
                gbif_invalid_sex += 1
            if unc == "":
                gbif_empty_str_uncertainty += 1
            if raw_downloader_key_set.intersection(rec.keys()):
                gbif_raw_downloader_keys += 1
        if rec.get("tribe") == "Heliconiini":
            if rec.get("sex") == "male":
                heliconiini_male += 1
            elif rec.get("sex") == "female":
                heliconiini_female += 1
            if rec.get("genus") == "Heliconius":
                heliconiini_heliconius_count += 1
        if unc is not None and unc != "":
            try:
                if float(unc) > 10_000.0 and is_gbif_row:
                    over_10km += 1
            except (TypeError, ValueError):
                pass
        res = resolver.resolve_record(rec)
        if res.changed:
            disk_syn_leaks += 1
        if "Meier" in src_label and rec.get("sequencing_status") == "Sequenced":
            sequenced_count += 1
            if rec.get("sequencing_tolid") == "ilPlaEury1":
                ilplaeury1_sequenced = True
        if rec.get("tribe") == "Ithomiini":
            ring = (rec.get("mimicry_ring") or "").strip()
            if ring and ring not in ("Unknown", "Sex-dependent", "None"):
                single_ring_ithomiini += 1

    if over_10km > 0:
        errors.append(f"Found {over_10km} GBIF records with coordinate_uncertainty > 10,000 m")
    if disk_syn_leaks > 0:
        errors.append(f"Found {disk_syn_leaks} occurrence records still matching synonym_map.csv")
    if sequenced_count < 308:
        errors.append(f"Sequenced Meier Group count regressed: {sequenced_count} < 308")
    if not ilplaeury1_sequenced:
        errors.append("ilPlaEury1 is not marked Sequenced in map_points_sanger.json")
    if single_ring_ithomiini < 70372:
        errors.append(f"Single-ring Ithomiini count {single_ring_ithomiini} < baseline 70,372")
    if gbif_obs_date_non_null < 240_000:
        errors.append(f"GBIF observation_date non-null regressed: {gbif_obs_date_non_null} < 240,000")
    if gbif_seq_status_non_null != gbif_total or gbif_total == 0:
        errors.append(f"GBIF sequencing_status non-null mismatch: {gbif_seq_status_non_null} != {gbif_total}")
    if gbif_invalid_sex > 0:
        errors.append(f"Found {gbif_invalid_sex} GBIF records with invalid sex outside {{None, 'male', 'female'}}")
    if heliconiini_male <= 9_000 or heliconiini_female <= 4_000:
        errors.append(
            f"Heliconiini sex counts regressed: male={heliconiini_male} (need >9,000), "
            f"female={heliconiini_female} (need >4,000)"
        )
    if gbif_empty_str_uncertainty > 0:
        errors.append(f"Found {gbif_empty_str_uncertainty} GBIF records with empty-string coordinate_uncertainty")
    if gbif_raw_downloader_keys > 0:
        errors.append(f"Found {gbif_raw_downloader_keys} GBIF records containing raw downloader keys")
    if heliconiini_heliconius_count < 70_000:
        errors.append(
            f"Heliconiini genus 'Heliconius' count regressed: {heliconiini_heliconius_count} < 70,000 "
            f"(possible 'Genus sp.' genus erasure)"
        )

    checks["gbif_over_10km"] = over_10km
    checks["disk_synonym_leaks"] = disk_syn_leaks
    checks["sequenced_meier_group"] = sequenced_count
    checks["ilPlaEury1_sequenced"] = ilplaeury1_sequenced
    checks["single_ring_ithomiini"] = single_ring_ithomiini
    checks["gbif_schema_parity"] = {
        "gbif_total": gbif_total,
        "gbif_observation_date_non_null": gbif_obs_date_non_null,
        "gbif_sequencing_status_non_null": gbif_seq_status_non_null,
        "gbif_invalid_sex": gbif_invalid_sex,
        "heliconiini_male": heliconiini_male,
        "heliconiini_female": heliconiini_female,
        "gbif_empty_str_uncertainty": gbif_empty_str_uncertainty,
        "gbif_raw_downloader_keys": gbif_raw_downloader_keys,
        "heliconiini_heliconius_count": heliconiini_heliconius_count,
    }

    # 5b. True per-record mimicry non-regression check against baseline data_dir when provided
    def _norm_src_group(src_label: str) -> str:
        if "Meier" in src_label or "sanger" in src_label.lower():
            return "Meier"
        if "Dore" in src_label or "dore" in src_label.lower():
            return "Dore"
        return "GBIF"

    def _single_ring(rec: dict) -> str | None:
        ring = (rec.get("mimicry_ring") or "").strip()
        if ring and ring not in ("Unknown", "Sex-dependent", "None"):
            return ring
        return None

    if baseline_data_dir and baseline_data_dir.exists():
        base_rings: dict[tuple[str, str], str | None] = {}
        for src_label, rec in _iter_atlas_records(baseline_data_dir):
            if rec.get("tribe") != "Ithomiini":
                continue
            rid = str(rec.get("id", ""))
            if rid:
                base_rings[(_norm_src_group(src_label), rid)] = _single_ring(rec)

        retained_checked = 0
        preserved = 0
        lost = []
        changed = []
        newly_recovered = 0
        for src_label, rec in _iter_atlas_records(data_dir):
            if rec.get("tribe") != "Ithomiini":
                continue
            rid = str(rec.get("id", ""))
            key = (_norm_src_group(src_label), rid)
            if key not in base_rings:
                continue
            retained_checked += 1
            b_ring = base_rings[key]
            c_ring = _single_ring(rec)
            if b_ring is not None:
                if c_ring is None:
                    lost.append({"source_group": key[0], "id": rid, "baseline_ring": b_ring, "current_ring": rec.get("mimicry_ring")})
                elif c_ring == b_ring:
                    preserved += 1
                else:
                    changed.append({"source_group": key[0], "id": rid, "baseline_ring": b_ring, "current_ring": c_ring})
            elif c_ring is not None:
                newly_recovered += 1

        if lost:
            errors.append(
                f"Per-record mimicry regression: {len(lost)} retained Ithomiini records lost a single mimicry ring (sample: {lost[:5]})"
            )
        if changed:
            errors.append(
                f"Per-record mimicry regression: {len(changed)} retained Ithomiini records changed single mimicry ring (sample: {changed[:5]})"
            )
        checks["per_record_mimicry_non_regression"] = {
            "baseline_data_dir": str(baseline_data_dir),
            "retained_ithomiini_checked": retained_checked,
            "single_ring_preserved": preserved,
            "single_ring_lost": len(lost),
            "single_ring_changed": len(changed),
            "single_ring_newly_recovered": newly_recovered,
            "lost_sample": lost[:10],
            "changed_sample": changed[:10],
        }
    else:
        checks["per_record_mimicry_non_regression"] = {"skipped": "baseline_data_dir_not_provided_or_missing"}

    # 6. taxonomy_search_aliases.json & Python consumers migrated
    aliases_path = data_dir / "taxonomy_search_aliases.json"
    checks["taxonomy_search_aliases_exists"] = aliases_path.exists()
    if not aliases_path.exists():
        errors.append("Missing public/data/taxonomy_search_aliases.json")

    for consumer in [
        repo_root / "sdm/v4/prep_occurrences.py",
        repo_root / "scripts/host_plants/build_frozen_inventory.py",
    ]:
        if consumer.exists():
            txt = consumer.read_text(encoding="utf-8")
            if "taxonomy_name_corrections.json" in txt:
                errors.append(f"Consumer still references taxonomy_name_corrections.json: {consumer.relative_to(repo_root)}")

    return {"wave": 2, "passed": len(errors) == 0, "errors": errors, "checks": checks}


def verify_wave3(data_dir: Path, repo_root: Path) -> dict:
    errors: list[str] = []
    checks: dict[str, object] = {}

    ds_store = repo_root / "src/stores/datasetStore.js"
    if ds_store.exists():
        txt = ds_store.read_text(encoding="utf-8")
        if "applyNameCorrection(" in txt:
            errors.append("src/stores/datasetStore.js still invokes applyNameCorrection()")
        checks["datasetStore_has_applyNameCorrection"] = "applyNameCorrection(" in txt

    retired_files = [
        data_dir / "taxonomy_name_corrections.json",
        repo_root / "scripts/build_taxonomy_name_corrections.js",
    ]
    still_present = [str(p.relative_to(repo_root)) for p in retired_files if p.exists()]
    if still_present:
        errors.append(f"Legacy display-rule files not yet retired: {still_present}")
    checks["retired_files_still_present"] = still_present

    # Check user-facing Sanger dataset leaks in the 7 audited files
    leak_patterns = [
        re.compile(r"Sanger Institute"),
        re.compile(r"Sanger Collection"),
        re.compile(r"Sanger specimens"),
    ]
    audited = [
        "src/components/sidebar/CommandPaletteDialog.vue",
        "src/components/ExportPanel.vue",
        "src/utils/recordsTable.js",
        "src/utils/rExport.js",
        "src/utils/exportMetadata.js",
        "README.md",
        "index.html",
    ]
    leaks = []
    for rel in audited:
        p = repo_root / rel
        if not p.exists():
            continue
        for lineno, line in enumerate(p.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
            if "Wellcome Sanger" in line or "sanger.ac.uk" in line or "ToLQC" in line:
                continue
            if "'Sanger Institute'" in line or '"Sanger Institute"' in line:
                # Ignore internal key comparisons and JSON schema key examples like "source": "Sanger Institute"
                if "===" in line or "!==" in line or "source:" in line or '"source":' in line or "case " in line:
                    continue
            for pat in leak_patterns:
                if pat.search(line):
                    leaks.append(f"{rel}:{lineno}: {line.strip()[:80]}")
    checks["user_facing_sanger_leaks"] = leaks
    if leaks:
        errors.append(f"User-facing 'Sanger' leaks found: {leaks}")

    return {"wave": 3, "passed": len(errors) == 0, "errors": errors, "checks": checks}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify Wings Atlas taxonomy backbone and atlas data.")
    parser.add_argument("--wave", choices=["1", "2", "3", "final"], required=True)
    parser.add_argument("--data-dir", type=Path, default=REPO_ROOT / "public/data")
    default_baseline = Path("/home/manuel/agent-work/ithomiini_maps/public/data")
    parser.add_argument(
        "--baseline-data-dir",
        type=Path,
        default=default_baseline if default_baseline.exists() else None,
        help="Optional baseline public/data directory for per-record mimicry non-regression check",
    )
    parser.add_argument("--taxonomy-dir", type=Path, default=REPO_ROOT / "data/taxonomy")
    parser.add_argument(
        "--boa-json",
        type=Path,
        default=Path("/home/manuel/agent-work/WingsClassificator/reports/taxonomy_v07sep26_proposal/inputs/boa_taxa.json"),
    )
    parser.add_argument("--dore-json", type=Path, default=None)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)

    report: dict[str, object] = {"requested_wave": args.wave, "waves": {}}
    all_passed = True

    w1 = verify_wave1(args.taxonomy_dir, args.data_dir, args.boa_json, args.dore_json)
    report["waves"]["wave1"] = w1
    all_passed = all_passed and w1["passed"]

    if args.wave in ("2", "3", "final"):
        w2 = verify_wave2(
            args.taxonomy_dir,
            args.data_dir,
            REPO_ROOT,
            baseline_data_dir=args.baseline_data_dir,
        )
        report["waves"]["wave2"] = w2
        all_passed = all_passed and w2["passed"]

    if args.wave in ("3", "final"):
        w3 = verify_wave3(args.data_dir, REPO_ROOT)
        report["waves"]["wave3"] = w3
        all_passed = all_passed and w3["passed"]

    report["passed"] = all_passed
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0 if all_passed else 1


if __name__ == "__main__":
    sys.exit(main())
