#!/usr/bin/env python3
"""Step 2 (v4 SDM): Build 0.05-deg Neotropics grid & per-species 1-km input bundle.

Self-contained standalone replacement for build_v4_input_bundle.py + build.py.
Can either build `grid05_v4.npz` directly from the 10 active 1-km rasters (+ derived 1-km TRI)
or reuse a precomputed `grid05_v4.npz` via `--grid-npz`.
"""
from __future__ import annotations

import argparse
import gc
import hashlib
import json
import time
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import rasterio
from pyproj import Transformer
import shapely

from common import (
    EXPECTED_RECIPE_SHA256,
    N_BG_TARGET,
    STUDY_AREA,
    THIN_KM,
    V4_ENV_LAYERS,
    V4_PREDICTORS,
    assign_outer_folds,
    build_reference_domain_polygon,
    clean_layer_values,
    compute_spatial_blocks_6933,
    compute_tri_1km,
    deterministic_sort_key,
    geodesic_thin_indices,
    peak_rss_mb,
    sample_1km_with_fallback,
    sha256_file,
)


def build_grid05_v4(env_dir: Path, out_path: Path) -> Path:
    """Build 0.05-deg (1300x1800) Neotropics grid: 1-km center stack (X_1km) + 6x6 land-mean export stack (pred_X_5km)."""
    t0 = time.perf_counter()
    res = 0.05
    h, w = 1300, 1800
    lons_1d = STUDY_AREA["west"] + (np.arange(w) + 0.5) * res
    lats_1d = STUDY_AREA["north"] - (np.arange(h) + 0.5) * res
    lon_2d, lat_2d = np.meshgrid(lons_1d, lats_1d)
    lon_flat = lon_2d.ravel()
    lat_flat = lat_2d.ravel()

    # Sub-pixel 6x6 offsets inside each 0.05-deg cell (exact 30-arcsec 1-km grid)
    sub_off = (np.arange(6) + 0.5) / 6.0 - 0.5  # [-5/12 .. +5/12] * 0.05
    sub_lon_1d = (lons_1d[:, None] + sub_off[None, :] * res).ravel()  # 10800
    sub_lat_1d = (lats_1d[:, None] - sub_off[None, :] * res).ravel()  # 7800

    n_cells = h * w
    center_stack = np.empty((n_cells, 11), dtype=np.float32)
    mean5_stack = np.empty((h, w, 11), dtype=np.float32)
    valid_center = np.ones(n_cells, dtype=bool)
    n_land_sub = np.zeros((h, w), dtype=np.uint8)
    elev_raw_for_tri = None
    tf_dem = None

    for col_idx, (name, fname, scale, offset_v, kind) in enumerate(V4_ENV_LAYERS):
        with rasterio.open(env_dir / fname) as src:
            raw = src.read(1)
            tf = src.transform
            cleaned = np.empty(raw.shape, dtype=np.float32)
            for j in range(0, len(raw), 256):
                cleaned[j : j + 256], _ = clean_layer_values(raw[j : j + 256], scale, offset_v, kind)

            # 1-km center lookup
            r_c, c_c = rasterio.transform.rowcol(tf, lon_flat, lat_flat)
            r_c = np.clip(np.asarray(r_c, dtype=np.int32), 0, src.height - 1)
            c_c = np.clip(np.asarray(c_c, dtype=np.int32), 0, src.width - 1)
            c_vals = cleaned[r_c, c_c]
            center_stack[:, col_idx] = c_vals
            valid_center &= np.isfinite(c_vals)
            if name == "bio1":
                valid_center &= c_vals > -40.0

            # 6x6 block land-mean on 7800x10800 sub-grid
            r_s, _ = rasterio.transform.rowcol(tf, np.full(len(sub_lat_1d), lons_1d[0]), sub_lat_1d)
            _, c_s = rasterio.transform.rowcol(tf, sub_lon_1d, np.full(len(sub_lon_1d), lats_1d[0]))
            r_s = np.clip(np.asarray(r_s, dtype=np.int32), 0, src.height - 1)
            c_s = np.clip(np.asarray(c_s, dtype=np.int32), 0, src.width - 1)
            sub_grid = cleaned[np.ix_(r_s, c_s)].reshape(h, 6, w, 6)
            fin = np.isfinite(sub_grid)
            if name == "bio1":
                fin &= sub_grid > -40.0
            cnt = fin.sum(axis=(1, 3))
            if col_idx == 0:
                n_land_sub = cnt.astype(np.uint8)
            else:
                n_land_sub = np.minimum(n_land_sub, cnt.astype(np.uint8))
            with np.errstate(invalid="ignore"):
                mean5_stack[:, :, col_idx] = np.where(cnt > 0, np.where(fin, sub_grid, 0.0).sum(axis=(1, 3)) / np.maximum(cnt, 1), np.nan)

            if name == "elevation":
                elev_raw_for_tri = raw
                tf_dem = tf
            else:
                del raw
            del cleaned, sub_grid
            gc.collect()

    assert elev_raw_for_tri is not None and tf_dem is not None
    tri = np.empty(elev_raw_for_tri.shape, dtype=np.float32)
    for j in range(0, len(tri), 256):
        lo = max(0, j - 1)
        tri[j : j + 256] = compute_tri_1km(elev_raw_for_tri[lo : j + 257])[j - lo : j - lo + len(tri[j : j + 256])]
    del elev_raw_for_tri
    gc.collect()

    r_c, c_c = rasterio.transform.rowcol(tf_dem, lon_flat, lat_flat)
    r_c = np.clip(np.asarray(r_c, dtype=np.int32), 0, tri.shape[0] - 1)
    c_c = np.clip(np.asarray(c_c, dtype=np.int32), 0, tri.shape[1] - 1)
    center_stack[:, 10] = tri[r_c, c_c]
    valid_center &= np.isfinite(center_stack[:, 10])

    r_s, _ = rasterio.transform.rowcol(tf_dem, np.full(len(sub_lat_1d), lons_1d[0]), sub_lat_1d)
    _, c_s = rasterio.transform.rowcol(tf_dem, sub_lon_1d, np.full(len(sub_lon_1d), lats_1d[0]))
    r_s = np.clip(np.asarray(r_s, dtype=np.int32), 0, tri.shape[0] - 1)
    c_s = np.clip(np.asarray(c_s, dtype=np.int32), 0, tri.shape[1] - 1)
    sub_tri = tri[np.ix_(r_s, c_s)].reshape(h, 6, w, 6)
    fin_tri = np.isfinite(sub_tri)
    cnt_tri = fin_tri.sum(axis=(1, 3))
    n_land_sub = np.minimum(n_land_sub, cnt_tri.astype(np.uint8))
    mean5_stack[:, :, 10] = np.where(cnt_tri > 0, np.where(fin_tri, sub_tri, 0.0).sum(axis=(1, 3)) / np.maximum(cnt_tri, 1), np.nan)
    del tri, sub_tri
    gc.collect()

    vm = valid_center.reshape(h, w)
    vr, vc = np.nonzero(vm)
    lon_v = lon_2d[vr, vc].astype(np.float64)
    lat_v = lat_2d[vr, vc].astype(np.float64)
    tf6933 = Transformer.from_crs("EPSG:4326", "EPSG:6933", always_xy=True)
    xm, ym = tf6933.transform(lon_v, lat_v)

    pred_mask = np.all(np.isfinite(mean5_stack), axis=-1) & (n_land_sub >= 1)
    pvr, pvc = np.nonzero(pred_mask)
    np.savez_compressed(
        out_path,
        shape=np.array([h, w], dtype=np.int32),
        bounds=np.array([STUDY_AREA["west"], STUDY_AREA["south"], STUDY_AREA["east"], STUDY_AREA["north"]], dtype=np.float64),
        pred_names=np.array(V4_PREDICTORS),
        valid_rows=vr.astype(np.int32),
        valid_cols=vc.astype(np.int32),
        lon_valid=lon_v,
        lat_valid=lat_v,
        x_m=np.asarray(xm, dtype=np.float64),
        y_m=np.asarray(ym, dtype=np.float64),
        cos_lat=np.cos(np.radians(lat_v)).astype(np.float64),
        X_1km=center_stack[valid_center].astype(np.float32),
        pred_valid_rows=pvr.astype(np.int32),
        pred_valid_cols=pvc.astype(np.int32),
        pred_lon_valid=lon_2d[pvr, pvc].astype(np.float64),
        pred_lat_valid=lat_2d[pvr, pvc].astype(np.float64),
        pred_X_5km=mean5_stack[pvr, pvc, :].astype(np.float32),
        pred_n_land_sub=n_land_sub[pvr, pvc].astype(np.uint8),
    )
    print(f"[build_bundle] Built {out_path} (train={len(vr):,}, pred_5km={len(pvr):,}) in {time.perf_counter()-t0:.1f}s")
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Build v4 SDM input bundle (species_v4_inputs.npz + chunks.json).")
    parser.add_argument("--work-dir", type=Path, required=True, help="Directory with species_inventory.csv and records.pkl.")
    parser.add_argument("--env-dir", type=Path, required=True, help="Path to cropped 1-km environmental GeoTIFFs.")
    parser.add_argument("--grid-npz", type=Path, default=None, help="Optional precomputed grid05_v4.npz to reuse.")
    parser.add_argument("--n-chunks", type=int, default=6, help="Number of balanced worker chunks (default 6).")
    args = parser.parse_args()

    t0 = time.perf_counter()
    recipe_path = Path(__file__).parent / "frozen_v4_recipe.json"
    recipe_sha = sha256_file(recipe_path)
    assert recipe_sha == EXPECTED_RECIPE_SHA256, f"Recipe SHA mismatch: {recipe_sha}"

    grid_path = args.grid_npz if args.grid_npz is not None else (args.work_dir / "grid05_v4.npz")
    if not grid_path.exists():
        build_grid05_v4(args.env_dir, grid_path)
    elif args.grid_npz is not None and not (args.work_dir / "grid05_v4.npz").exists():
        (args.work_dir / "grid05_v4.npz").symlink_to(args.grid_npz.resolve())

    g = np.load(grid_path, allow_pickle=False)
    lon_v = g["lon_valid"].astype(np.float64)
    lat_v = g["lat_valid"].astype(np.float64)
    cos_lat_v = g["cos_lat"].astype(np.float64)
    tf6933 = Transformer.from_crs("EPSG:4326", "EPSG:6933", always_xy=True)
    if "x_m" in g.files and "y_m" in g.files:
        x_m_v = g["x_m"].astype(np.float64)
        y_m_v = g["y_m"].astype(np.float64)
    else:
        xm, ym = tf6933.transform(lon_v, lat_v)
        x_m_v = np.asarray(xm, dtype=np.float64)
        y_m_v = np.asarray(ym, dtype=np.float64)

    inv_df = pd.read_csv(args.work_dir / "species_inventory.csv")
    elig_df = inv_df.query("n_thin_1km>=10 and eligible_k>=3").sort_values(["n_thin_1km", "species"], ascending=[False, True])
    elig_species = elig_df["species"].tolist()
    elig_inv_lookup = elig_df.set_index("species").to_dict(orient="index")

    df_all = pd.read_pickle(args.work_dir / "records.pkl").query("status in ['land','environment']").copy()
    land_df = df_all[df_all["status"].eq("land")].copy()

    sp_records: dict[str, dict[str, Any]] = {}
    pres_lon_parts: list[np.ndarray] = []
    pres_lat_parts: list[np.ndarray] = []
    pres_slices: dict[str, tuple[int, int]] = {}
    offset = 0
    for sp in elig_species:
        grp_land = land_df[land_df["species"] == sp]
        sorted_land = deterministic_sort_key(grp_land)
        keep_idx = geodesic_thin_indices(sorted_land["lat"].to_numpy(float), sorted_land["lng"].to_numpy(float), THIN_KM)
        thin_df = sorted_land.iloc[keep_idx].reset_index(drop=True)
        p_lat = np.round(thin_df["lat"].to_numpy(np.float64), 6)
        p_lng = np.round(thin_df["lng"].to_numpy(np.float64), 6)
        _, block_km, _, eligible_k, p_blocks = compute_spatial_blocks_6933(
            thin_df["lat"].to_numpy(np.float64), thin_df["lng"].to_numpy(np.float64), tf6933
        )
        sp_records[sp] = dict(p_lng=p_lng, p_lat=p_lat, p_blocks=p_blocks, eligible_k=eligible_k, block_km=block_km, inv=elig_inv_lookup[sp])
        pres_lon_parts.append(p_lng)
        pres_lat_parts.append(p_lat)
        pres_slices[sp] = (offset, offset + len(p_lng))
        offset += len(p_lng)

    all_pres_lon = np.concatenate(pres_lon_parts)
    all_pres_lat = np.concatenate(pres_lat_parts)
    X_pres_all = np.empty((len(all_pres_lon), len(V4_PREDICTORS)), dtype=np.float32)
    grid05_exact_1km_valid = np.ones(len(lon_v), dtype=bool)
    elev_raw_for_tri = None
    tf_dem = None

    with rasterio.Env(GDAL_CACHEMAX=64_000_000):
        for name, fname, scale, offset_v, kind in V4_ENV_LAYERS:
            with rasterio.open(args.env_dir / fname) as src:
                raw = src.read(1)
                cleaned = np.empty(raw.shape, dtype=np.float32)
                for j in range(0, len(raw), 256):
                    cleaned[j : j + 256], _ = clean_layer_values(raw[j : j + 256], scale, offset_v, kind)
                r_g, c_g = rasterio.transform.rowcol(src.transform, lon_v, lat_v)
                r_g = np.clip(np.asarray(r_g, dtype=np.int32), 0, src.height - 1)
                c_g = np.clip(np.asarray(c_g, dtype=np.int32), 0, src.width - 1)
                grid05_exact_1km_valid &= np.isfinite(cleaned[r_g, c_g])
                col_idx = V4_PREDICTORS.index(name)
                vals, _, _ = sample_1km_with_fallback(cleaned, src.transform, all_pres_lon, all_pres_lat)
                X_pres_all[:, col_idx] = vals
                if name == "elevation":
                    elev_raw_for_tri = raw
                    tf_dem = src.transform
                else:
                    del raw
                del cleaned
                gc.collect()

    assert elev_raw_for_tri is not None and tf_dem is not None
    tri_1km = np.empty(elev_raw_for_tri.shape, dtype=np.float32)
    for j in range(0, len(tri_1km), 256):
        lo = max(0, j - 1)
        tri_1km[j : j + 256] = compute_tri_1km(elev_raw_for_tri[lo : j + 257])[j - lo : j - lo + len(tri_1km[j : j + 256])]
    del elev_raw_for_tri
    gc.collect()
    X_pres_all[:, V4_PREDICTORS.index("TRI")], _, _ = sample_1km_with_fallback(tri_1km, tf_dem, all_pres_lon, all_pres_lat)
    del tri_1km
    gc.collect()
    assert np.all(np.isfinite(X_pres_all))

    species_npz_payload: dict[str, np.ndarray] = {}
    manifest_species: list[dict[str, Any]] = []
    for sp in elig_species:
        safe = sp.replace(" ", "_").lower()
        rec = sp_records[sp]
        p_lng, p_lat, p_blocks = rec["p_lng"], rec["p_lat"], rec["p_blocks"]
        k, block_km, inv_row = rec["eligible_k"], rec["block_km"], rec["inv"]
        block_m = block_km * 1000.0
        s0, s1 = pres_slices[sp]
        p_X = X_pres_all[s0:s1]

        dref_poly = build_reference_domain_polygon(p_lng, p_lat, buffer_deg=3.0)
        minx, miny, maxx, maxy = dref_poly.bounds
        cand_idx = np.flatnonzero((lon_v >= minx) & (lon_v <= maxx) & (lat_v >= miny) & (lat_v <= maxy))
        dref_g05_idx = cand_idx[shapely.contains_xy(dref_poly, lon_v[cand_idx], lat_v[cand_idx])].astype(np.int32)
        n_land_dref = int(len(dref_g05_idx))

        bg_seed = 20261215 + int(hashlib.sha256(sp.encode()).hexdigest()[:8], 16) % 100_000
        bg_rng = np.random.default_rng(bg_seed)
        if n_land_dref > N_BG_TARGET:
            chosen = bg_rng.choice(dref_g05_idx, size=N_BG_TARGET, replace=False)
            chosen.sort()
        else:
            chosen = dref_g05_idx.copy()

        bg_g05_idx = chosen[grid05_exact_1km_valid[chosen]].astype(np.int32)
        bg_weights = cos_lat_v[bg_g05_idx].astype(np.float64)
        bg_blocks = list(zip(np.floor(x_m_v[bg_g05_idx] / block_m).astype(int).tolist(), np.floor(y_m_v[bg_g05_idx] / block_m).astype(int).tolist()))
        pres_folds, bg_folds = assign_outer_folds(p_blocks, bg_blocks, k=k)

        counts: dict[tuple[int, int], int] = {}
        for b in p_blocks:
            counts[b] = counts.get(b, 0) + 1
        fold_loads = [0] * k
        block_to_fold: dict[tuple[int, int], int] = {}
        for b in sorted(counts.keys(), key=lambda x: (-counts[x], x[0], x[1])):
            fi = int(np.argmin(fold_loads))
            block_to_fold[b] = fi
            fold_loads[fi] += counts[b]
        dx_b = np.floor(x_m_v[dref_g05_idx] / block_m).astype(int)
        dy_b = np.floor(y_m_v[dref_g05_idx] / block_m).astype(int)
        dref_g05_folds = np.array(
            [block_to_fold.get((int(dx_b[i]), int(dy_b[i])), ((int(dx_b[i]) * 73856093) ^ (int(dy_b[i]) * 19349663)) % k) for i in range(n_land_dref)],
            dtype=np.int32,
        )

        species_npz_payload[f"{safe}__eval_X"] = p_X.astype(np.float32)
        species_npz_payload[f"{safe}__eval_lng"] = p_lng.astype(np.float64)
        species_npz_payload[f"{safe}__eval_lat"] = p_lat.astype(np.float64)
        species_npz_payload[f"{safe}__eval_folds"] = pres_folds.astype(np.int32)
        species_npz_payload[f"{safe}__bg_g05_idx"] = bg_g05_idx.astype(np.int32)
        species_npz_payload[f"{safe}__bg_weights"] = bg_weights.astype(np.float64)
        species_npz_payload[f"{safe}__bg_folds"] = bg_folds.astype(np.int32)
        species_npz_payload[f"{safe}__dref_g05_idx"] = dref_g05_idx.astype(np.int32)
        species_npz_payload[f"{safe}__dref_g05_folds"] = dref_g05_folds.astype(np.int32)

        n_thin = int(inv_row["n_thin_1km"])
        manifest_species.append(
            {
                "species": sp,
                "tribe": str(inv_row.get("tribe", "Ithomiini")),
                "safe": safe,
                "n_raw": int(inv_row["n_raw"]),
                "n_thin_1km": n_thin,
                "tier": "small" if n_thin <= 19 else ("medium" if n_thin <= 49 else "large"),
                "sample_tier": str(inv_row["tier"]),
                "region": str(inv_row["region"]),
                "eligible_k": k,
                "block_size_km": float(block_km),
                "range_diag_km": float(inv_row["range_diag_km"]),
                "elev_median_m": float(inv_row["elev_median_m"]),
                "n_land_dref_05deg": n_land_dref,
                "n_bg_eval": int(len(bg_g05_idx)),
            }
        )

    np.savez_compressed(args.work_dir / "species_v4_inputs.npz", **species_npz_payload)
    (args.work_dir / "species_v4_manifest.json").write_text(
        json.dumps(
            dict(
                recipe_sha256=recipe_sha,
                species=manifest_species,
                grid05_exact_1km_valid=int(grid05_exact_1km_valid.sum()),
                bio12_cap=int((X_pres_all[:, 5] == 6553.5).sum()),
            ),
            indent=2,
            allow_nan=False,
        )
        + "\n",
        encoding="utf-8",
    )
    chunks = [dict(chunk_id=f"chunk_{i+1:02d}", species=elig_species[i :: args.n_chunks]) for i in range(args.n_chunks)]
    chunks = [c for c in chunks if c["species"]]
    (args.work_dir / "chunks.json").write_text(json.dumps(dict(chunks=chunks), indent=2) + "\n", encoding="utf-8")
    print(f"[build_bundle] Built bundle for {len(elig_species)} species ({len(all_pres_lon):,} presences) in {time.perf_counter()-t0:.1f}s, RSS={peak_rss_mb():.0f} MB")


if __name__ == "__main__":
    main()
