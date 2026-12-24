#!/usr/bin/env python3
"""Step 1 (v4 SDM): Read prep-time curated occurrences across supported tribes, QC, thin (1 km), and build inventory.

Consumes already-prepared canonical fields (`scientific_name`, `genus`, `species`,
`taxon_status`, `institution_code`) directly from `public/data/` with zero
load-time name mutations, while preserving UNAM thinning tie-break priority (2)
via `institution_code` inside the merged `GBIF (Museums & other)` shards.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import rasterio
from pyproj import Transformer

from common import (
    BAD_SPECIES_RE,
    MAX_UNCERTAINTY_M,
    NO_LOCALITY_RE,
    STUDY_AREA,
    SUPPORTED_TRIBES,
    THIN_KM,
    assign_biogeographic_region,
    compute_spatial_blocks_6933,
    deterministic_sort_key,
    effective_source_priority,
    geodesic_thin_indices,
    sample_land_and_elevation,
    size_tier,
    source_files_for_tribes,
)

EXCLUDED_TAXON_STATUSES = frozenset(
    {
        "provisional",
        "undescribed_morphospecies",
        "unresolved_genus_placeholder",
        "hybrid",
        "geographic_outlier",
        "higher_rank_or_unidentified",
    }
)


def _to_float(v: Any) -> float:
    if v is None or (isinstance(v, str) and v.strip() == ""):
        return float("nan")
    try:
        f = float(v)
        return f if math.isfinite(f) else float("nan")
    except (TypeError, ValueError):
        return float("nan")


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare multi-tribe occurrences and 1-km thinned inventory for SDM v4.")
    parser.add_argument("--data-dir", type=Path, required=True, help="Path to public/data directory.")
    parser.add_argument("--env-dir", type=Path, required=True, help="Path to cropped 1-km environmental GeoTIFFs.")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output directory for species_inventory.csv and records.pkl.")
    parser.add_argument(
        "--tribes",
        nargs="+",
        default=list(SUPPORTED_TRIBES),
        choices=list(SUPPORTED_TRIBES),
        help="Tribes to include (default: Ithomiini Heliconiini Haeterini).",
    )
    args = parser.parse_args()

    tribes = list(dict.fromkeys(args.tribes))
    tribes_set = set(tribes)
    args.out_dir.mkdir(parents=True, exist_ok=True)

    rows: list[tuple[Any, ...]] = []
    prep_renames: dict[str, int] = {}
    for src_key, pattern, default_prio in source_files_for_tribes(tribes):
        if default_prio == 0:
            paths = [args.data_dir / pattern]
        else:
            paths = sorted((args.data_dir / "occurrences").glob(pattern))
        for p in paths:
            for r in json.loads(p.read_text(encoding="utf-8")):
                tribe = r.get("tribe")
                if tribe not in tribes_set:
                    continue
                eff_src_key, prio = effective_source_priority(
                    src_key, default_prio, r.get("institution_code")
                )
                orig_sn = r.get("scientific_name_original")
                if orig_sn and orig_sn != r.get("scientific_name"):
                    chg = f"{orig_sn} -> {r.get('scientific_name')}"
                    prep_renames[chg] = prep_renames.get(chg, 0) + 1
                genus = (r.get("genus") or "").strip()
                ep = (r.get("species") or "").strip()
                sp = f"{genus} {ep}".strip()
                taxon_status = (r.get("taxon_status") or "").strip()
                lat = _to_float(r.get("lat"))
                lng = _to_float(r.get("lng"))
                unc = _to_float(r.get("coordinate_uncertainty"))
                if (
                    taxon_status in EXCLUDED_TAXON_STATUSES
                    or not genus
                    or genus in {"Unknown", "NOT_FOUND"}
                    or BAD_SPECIES_RE.search(ep)
                ):
                    status = "taxon"
                elif not (STUDY_AREA["south"] <= lat <= STUDY_AREA["north"] and STUDY_AREA["west"] <= lng <= STUDY_AREA["east"]):
                    status = "coordinates"
                elif prio and NO_LOCALITY_RE.search(str(r.get("collection_location") or "")):
                    status = "locality"
                elif unc > MAX_UNCERTAINTY_M:
                    status = "uncertainty"
                else:
                    status = "qc"
                rows.append((str(r["id"]), tribe, eff_src_key, prio, sp, lat, lng, unc, status))

    df = pd.DataFrame(rows, columns="record_id tribe source_key source_priority species lat lng uncertainty_m status".split())
    qc = df["status"].eq("qc")
    with rasterio.Env(GDAL_CACHEMAX=64_000_000):
        land, elev = sample_land_and_elevation(args.env_dir, df.loc[qc, "lng"].to_numpy(), df.loc[qc, "lat"].to_numpy())
    df.loc[qc, "elev_m"] = elev
    df.loc[qc, "status"] = np.where(land, "land", "environment")

    df["thin"] = False
    tf = Transformer.from_crs("EPSG:4326", "EPSG:6933", always_xy=True)
    inv_rows: list[dict[str, Any]] = []
    for sp, grp in df[qc].groupby("species"):
        tribes_for_sp = grp["tribe"].value_counts()
        sp_tribe = str(tribes_for_sp.index[0])
        b = deterministic_sort_key(grp[grp["status"] == "land"].reset_index())
        t = b.iloc[geodesic_thin_indices(b["lat"].to_numpy(), b["lng"].to_numpy(), THIN_KM)]
        df.loc[t["index"], "thin"] = True
        diag, bkm, nb, k, reg, med = 0.0, 50.0, 0, 0, "Unknown", None
        if len(t):
            diag, bkm, nb, k, _ = compute_spatial_blocks_6933(t["lat"].to_numpy(), t["lng"].to_numpy(), tf)
            reg = assign_biogeographic_region(t["lat"].to_numpy(), t["lng"].to_numpy(), t["elev_m"].to_numpy(), diag)
            med = float(np.median(t["elev_m"]))
        inv_rows.append(
            dict(
                species=sp,
                tribe=sp_tribe,
                n_raw=len(grp),
                n_land_raw=len(b),
                n_thin_1km=len(t),
                tier=size_tier(len(t)),
                range_diag_km=diag,
                block_size_km=bkm,
                n_occupied_blocks=nb,
                eligible_k=k,
                region=reg,
                elev_median_m=med,
            )
        )

    inv_df = pd.DataFrame(inv_rows)
    inv_df.to_csv(args.out_dir / "species_inventory.csv", index=False)
    df.to_pickle(args.out_dir / "records.pkl")
    (args.out_dir / "name_correction_counts.json").write_text(json.dumps(prep_renames, indent=2) + "\n", encoding="utf-8")

    elig_mask = (inv_df["n_thin_1km"] >= 10) & (inv_df["eligible_k"] >= 3)
    n_elig = int(elig_mask.sum())
    per_tribe = inv_df.loc[elig_mask, "tribe"].value_counts().to_dict()
    print(f"[prep_occurrences] Tribes={tribes} Total={len(df):,}, QC={int(qc.sum()):,}, Land={int((df['status']=='land').sum()):,}, Thinned={int(df['thin'].sum()):,}, Eligible={n_elig} ({per_tribe})")


if __name__ == "__main__":
    main()
