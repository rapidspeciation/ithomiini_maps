"""Shared deterministic geospatial, thinning, folding, and metric utilities for Wings Atlas SDM v4.

Self-contained module with zero external workspace dependencies.
Uses the 10 active 1-km input rasters (9 CHELSA v2.1 bioclim + WorldClim elevation) plus
derived 1-km Terrain Ruggedness Index (TRI). Retired MODCF_meanannual.tif (cloud cover) is
omitted after formal verification showed 0/79,976 presences and 0/2,340,000 Neotropical
0.05-deg grid centers were uniquely excluded by cloud cover.
"""
from __future__ import annotations

import hashlib
import math
import re
import resource
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import rasterio
from pyproj import Transformer
from scipy.stats import spearmanr
import shapely
from shapely.geometry import MultiPoint
from sklearn.metrics import roc_curve
from sklearn.neighbors import BallTree

STUDY_AREA = {"west": -120.0, "east": -30.0, "south": -40.0, "north": 25.0}
EARTH_RADIUS_KM = 6371.0088
THIN_KM = 1.0
MAX_UNCERTAINTY_M = 10_000.0
N_BG_TARGET = 10_000
SEEDS = [11, 22, 33]
EXPECTED_RECIPE_SHA256 = "7b1c5d6ea387d75fec9a2bb07b5e1e3c98b6fd6890782135a7bf14a05ea3b29c"

NO_LOCALITY_RE = re.compile(r"no specific locality", re.IGNORECASE)
BAD_SPECIES_RE = re.compile(r"^(?:sp\.|cf\.|aff\.|nr\.)|\(|^$", re.IGNORECASE)

SUPPORTED_TRIBES = ("Ithomiini", "Heliconiini", "Haeterini")
TRIBE_FILE_PREFIX = {
    "Ithomiini": "ithomiini",
    "Heliconiini": "heliconiini",
    "Haeterini": "haeterini",
}

UNAM_INSTITUTION_CODES = frozenset({"MZFC-FC-UNAM", "IBUNAM", "FC-UNAM", "FESZ-UNAM"})

SOURCE_FILES = [
    ("sanger", "map_points_sanger.json", 0),
    ("inaturalist", "ithomiini_inaturalist_*.json", 1),
    ("gbif_other", "ithomiini_gbif_other_*.json", 3),
]


def effective_source_priority(
    src_key: str, default_priority: int, institution_code: Any
) -> tuple[str, int]:
    """Preserve UNAM museum thinning tie-break priority (2 vs Other 3) inside merged GBIF shards."""
    if src_key == "gbif_other" and str(institution_code or "").strip() in UNAM_INSTITUTION_CODES:
        return "gbif_unam", 2
    return src_key, default_priority


def source_files_for_tribes(tribes: list[str] | tuple[str, ...]) -> list[tuple[str, str, int]]:
    """Return ordered (source_key, filename_or_glob, priority) tuples for the requested tribes."""
    files: list[tuple[str, str, int]] = [("sanger", "map_points_sanger.json", 0)]
    for tribe in tribes:
        if tribe not in TRIBE_FILE_PREFIX:
            raise ValueError(f"Unsupported tribe '{tribe}'. Supported: {SUPPORTED_TRIBES}")
        prefix = TRIBE_FILE_PREFIX[tribe]
        files.extend(
            [
                ("inaturalist", f"{prefix}_inaturalist_*.json", 1),
                ("gbif_other", f"{prefix}_gbif_other_*.json", 3),
            ]
        )
    return files

# 10 active 1-km raster inputs (9 CHELSA v2.1 bioclim + elevation); TRI is derived from elevation.
V4_ENV_LAYERS = [
    ("bio1", "CHELSA_bio1_1981-2010_V.2.1_neotropics.tif", 0.1, -273.15, "chelsa_temp"),
    ("bio2", "CHELSA_bio2_1981-2010_V.2.1_neotropics.tif", 0.1, 0.0, "chelsa_pos"),
    ("bio4", "CHELSA_bio4_1981-2010_V.2.1_neotropics.tif", 0.1, 0.0, "chelsa_pos"),
    ("bio5", "CHELSA_bio5_1981-2010_V.2.1_neotropics.tif", 0.1, -273.15, "chelsa_temp"),
    ("bio6", "CHELSA_bio6_1981-2010_V.2.1_neotropics.tif", 0.1, -273.15, "chelsa_temp"),
    ("bio12", "CHELSA_bio12_1981-2010_V.2.1_neotropics.tif", 0.1, 0.0, "chelsa_bio12"),
    ("bio13", "CHELSA_bio13_1981-2010_V.2.1_neotropics.tif", 0.1, 0.0, "chelsa_precip"),
    ("bio14", "CHELSA_bio14_1981-2010_V.2.1_neotropics.tif", 0.1, 0.0, "chelsa_precip"),
    ("bio15", "CHELSA_bio15_1981-2010_V.2.1_neotropics.tif", 0.1, 0.0, "chelsa_precip"),
    ("elevation", "elevation_neotropics.tif", 1.0, 0.0, "elev"),
]

V4_PREDICTORS = [
    "bio1", "bio2", "bio4", "bio5", "bio6",
    "bio12", "bio13", "bio14", "bio15",
    "elevation", "TRI",
]

V4_PREDICTOR_META = [
    ("bio1",      "CHELSA_bio1_1981-2010_V.2.1_neotropics",  "Mean Temp.",          "°C"),
    ("bio2",      "CHELSA_bio2_1981-2010_V.2.1_neotropics",  "Diurnal Range",       "°C"),
    ("bio4",      "CHELSA_bio4_1981-2010_V.2.1_neotropics",  "Temp. Seasonality",   ""),
    ("bio5",      "CHELSA_bio5_1981-2010_V.2.1_neotropics",  "Max Temp.",           "°C"),
    ("bio6",      "CHELSA_bio6_1981-2010_V.2.1_neotropics",  "Min Temp.",           "°C"),
    ("bio12",     "CHELSA_bio12_1981-2010_V.2.1_neotropics", "Annual Precip.",      "mm"),
    ("bio13",     "CHELSA_bio13_1981-2010_V.2.1_neotropics", "Wettest Month",       "mm"),
    ("bio14",     "CHELSA_bio14_1981-2010_V.2.1_neotropics", "Driest Month",        "mm"),
    ("bio15",     "CHELSA_bio15_1981-2010_V.2.1_neotropics", "Precip. Seasonality", ""),
    ("elevation", "elevation_neotropics",                    "Elevation",           "m"),
    ("TRI",       "TRI_1km_neotropics",                      "Terrain Ruggedness",  "m"),
]


def peak_rss_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def clean_layer_values(raw: np.ndarray, scale: float, offset: float, kind: str) -> tuple[np.ndarray, int]:
    """Scale raw integer raster values to physical float32, preserving BIO12 6553.5 mm ceiling."""
    arr = raw.astype(np.float64, copy=True)
    n_censored = 0
    if kind == "elev":
        arr[raw == -32768] = np.nan
    elif kind == "chelsa_temp":
        arr[(raw == 0) | (raw == 65535)] = np.nan
    elif kind == "chelsa_pos":
        arr[raw == 65535] = np.nan
    elif kind == "chelsa_bio12":
        cens_mask = raw == 65535
        n_censored = int(np.sum(cens_mask))
        arr[cens_mask] = 65535.0
    elif kind == "chelsa_precip":
        arr[raw == 65535] = np.nan
    out = arr * scale + offset
    return out.astype(np.float32), n_censored


def compute_tri_1km(elev_raw: np.ndarray) -> np.ndarray:
    """Mean absolute elevation difference (m) to valid 8 neighbors on native 1-km DEM."""
    valid = elev_raw != -32768
    z = np.where(valid, elev_raw.astype(np.float32), np.nan)
    z_pad = np.pad(z, 1, mode="constant", constant_values=np.nan)
    h, w = z.shape
    tri_sum = np.zeros((h, w), dtype=np.float32)
    tri_cnt = np.zeros((h, w), dtype=np.uint8)
    for dr in (-1, 0, 1):
        for dc in (-1, 0, 1):
            if dr == 0 and dc == 0:
                continue
            nb = z_pad[1 + dr : 1 + dr + h, 1 + dc : 1 + dc + w]
            ok = valid & np.isfinite(nb)
            tri_sum[ok] += np.abs(z[ok] - nb[ok])
            tri_cnt[ok] += 1
    tri = np.full((h, w), np.nan, dtype=np.float32)
    has_nb = valid & (tri_cnt > 0)
    tri[has_nb] = tri_sum[has_nb] / tri_cnt[has_nb].astype(np.float32)
    tri[valid & (tri_cnt == 0)] = 0.0
    return tri


def sample_1km_with_fallback(
    arr_clean: np.ndarray,
    transform: rasterio.Affine,
    lngs: np.ndarray,
    lats: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, int]:
    """Native 1-km rasterio.transform.rowcol lookup with 1..3-pixel coastal nanmean fallback."""
    h, w = arr_clean.shape
    rows_raw, cols_raw = rasterio.transform.rowcol(transform, lngs, lats)
    rows = np.clip(np.asarray(rows_raw, dtype=np.int32), 0, h - 1)
    cols = np.clip(np.asarray(cols_raw, dtype=np.int32), 0, w - 1)
    vals = arr_clean[rows, cols].astype(np.float32, copy=True)
    exact_finite = np.isfinite(vals)
    bad = ~exact_finite
    n_fb = int(np.sum(bad))
    if n_fb > 0:
        for idx in np.flatnonzero(bad):
            r0, c0 = int(rows[idx]), int(cols[idx])
            found = False
            for rad in (1, 2, 3):
                r_lo, r_hi = max(0, r0 - rad), min(h, r0 + rad + 1)
                c_lo, c_hi = max(0, c0 - rad), min(w, c0 + rad + 1)
                patch = arr_clean[r_lo:r_hi, c_lo:c_hi]
                if np.any(np.isfinite(patch)):
                    vals[idx] = float(np.nanmean(patch))
                    found = True
                    break
            if not found:
                raise RuntimeError(f"Unrecoverable NaN at ({lngs[idx]}, {lats[idx]})")
    return vals, exact_finite, n_fb


def sample_land_and_elevation(
    env_dir: Path, lngs: np.ndarray, lats: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Screen valid land occurrences using elevation and CHELSA BIO1 (MODCF dropped: 0 unique exclusions)."""
    coords = list(zip(lngs.tolist(), lats.tolist()))
    with rasterio.open(env_dir / "elevation_neotropics.tif") as src:
        elev_vals = np.array([float(v[0]) for v in src.sample(coords)], dtype=float)
        elev_nodata = src.nodata
    with rasterio.open(env_dir / "CHELSA_bio1_1981-2010_V.2.1_neotropics.tif") as src:
        bio1_vals = np.array([float(v[0]) for v in src.sample(coords)], dtype=float)

    valid_elev = np.isfinite(elev_vals) & (elev_vals != elev_nodata)
    valid_bio1 = np.isfinite(bio1_vals) & (bio1_vals > 0) & (bio1_vals < 65535)
    is_valid_land = valid_elev & valid_bio1
    elev_clean = np.where(valid_elev, elev_vals, np.nan)
    return is_valid_land, elev_clean


def deterministic_sort_key(df: pd.DataFrame) -> pd.DataFrame:
    """Sort occurrences deterministically so 1-km geodesic thinning prefers highest precision."""
    df = df.copy()
    unc = df["uncertainty_m"].to_numpy(dtype=float)
    src_prio = df["source_priority"].to_numpy(dtype=int)
    prec_rank = np.where(
        (src_prio == 0) | (np.isfinite(unc) & (unc <= 2000.0)),
        0,
        np.where(np.isfinite(unc), 1, 2),
    )
    unc_sort = np.where(np.isfinite(unc), unc, 1e12)
    df["_prec_rank"] = prec_rank
    df["_unc_sort"] = unc_sort
    df["_lat_r"] = df["lat"].round(6)
    df["_lng_r"] = df["lng"].round(6)
    return df.sort_values(
        ["_prec_rank", "_unc_sort", "source_priority", "record_id", "_lat_r", "_lng_r"],
        kind="mergesort",
    ).reset_index(drop=True)


def geodesic_thin_indices(
    lats: np.ndarray, lngs: np.ndarray, distance_km: float = THIN_KM
) -> np.ndarray:
    """Deterministic greedy Haversine thinning preserving input sort order."""
    n = len(lats)
    if n <= 1:
        return np.arange(n, dtype=int)
    coords_rad = np.radians(np.column_stack([lats, lngs]))
    tree = BallTree(coords_rad, metric="haversine")
    neighbors = tree.query_radius(coords_rad, r=distance_km / EARTH_RADIUS_KM)
    keep = np.ones(n, dtype=bool)
    for i in range(n):
        if not keep[i]:
            continue
        for j in neighbors[i]:
            if j > i:
                keep[j] = False
    return np.flatnonzero(keep)


def compute_spatial_blocks_6933(
    lats: np.ndarray, lngs: np.ndarray, transformer: Transformer
) -> tuple[float, float, int, int, list[tuple[int, int]]]:
    """Deterministic EPSG:6933 spatial block grid (20% range diagonal, rounded 10 km, clipped [50, 400] km)."""
    xs, ys = transformer.transform(lngs, lats)
    xs = np.asarray(xs, dtype=float)
    ys = np.asarray(ys, dtype=float)
    range_diag_km = math.hypot(float(xs.max() - xs.min()) / 1000.0, float(ys.max() - ys.min()) / 1000.0)
    block_km = float(np.clip(round((0.20 * range_diag_km) / 10.0) * 10.0, 50.0, 400.0))
    block_m = block_km * 1000.0
    blocks = list(zip(np.floor(xs / block_m).astype(int).tolist(), np.floor(ys / block_m).astype(int).tolist()))
    n_occ = len(set(blocks))
    eligible_k = 5 if n_occ >= 5 else (n_occ if n_occ >= 3 else 0)
    return range_diag_km, block_km, n_occ, eligible_k, blocks


def assign_biogeographic_region(
    lats: np.ndarray, lngs: np.ndarray, elevs: np.ndarray, range_diag_km: float = 0.0
) -> str:
    med_lat = float(np.nanmedian(lats))
    med_lng = float(np.nanmedian(lngs))
    med_elev = float(np.nanmedian(elevs)) if np.any(np.isfinite(elevs)) else 0.0
    if med_lat >= 7.0 and med_lng <= -77.0:
        return "Mesoamerica"
    if med_lat <= -12.0 and med_lng >= -60.0:
        return "Atlantic_South"
    if med_elev >= 750.0 and -82.0 <= med_lng <= -63.0 and -25.0 <= med_lat <= 12.0:
        return "Andes"
    return "Amazon_Lowland_Wide"


def size_tier(n: int) -> str:
    if n < 10:
        return "<10"
    if n <= 19:
        return "10-19"
    if n <= 49:
        return "20-49"
    if n <= 99:
        return "50-99"
    return "100+"


def build_reference_domain_polygon(lngs: np.ndarray, lats: np.ndarray, buffer_deg: float = 3.0):
    pts = MultiPoint(list(zip(lngs.tolist(), lats.tolist())))
    return pts.convex_hull.buffer(buffer_deg)


def compute_hull_mask(
    lon_arr: np.ndarray,
    lat_arr: np.ndarray,
    pts_lng: np.ndarray,
    pts_lat: np.ndarray,
    buffer_deg: float = 3.0,
) -> np.ndarray:
    poly = build_reference_domain_polygon(pts_lng, pts_lat, buffer_deg=buffer_deg)
    minx, miny, maxx, maxy = poly.bounds
    bbox = (lon_arr >= minx) & (lon_arr <= maxx) & (lat_arr >= miny) & (lat_arr <= maxy)
    inside = np.zeros(len(lon_arr), dtype=bool)
    idx_b = np.flatnonzero(bbox)
    if len(idx_b) > 0:
        inside[idx_b] = shapely.contains_xy(poly, lon_arr[idx_b], lat_arr[idx_b])
    return inside


def assign_outer_folds(
    pres_blocks: list[tuple[int, int]],
    bg_blocks: list[tuple[int, int]],
    k: int = 5,
) -> tuple[np.ndarray, np.ndarray]:
    """Deterministic greedy balanced block packing for presences + hash for empty blocks."""
    counts: dict[tuple[int, int], int] = {}
    for b in pres_blocks:
        counts[b] = counts.get(b, 0) + 1
    ordered_blocks = sorted(counts.keys(), key=lambda b: (-counts[b], b[0], b[1]))
    fold_loads = [0] * k
    block_to_fold: dict[tuple[int, int], int] = {}
    for b in ordered_blocks:
        f = int(np.argmin(fold_loads))
        block_to_fold[b] = f
        fold_loads[f] += counts[b]

    pres_folds = np.array([block_to_fold[b] for b in pres_blocks], dtype=int)
    bg_folds = np.empty(len(bg_blocks), dtype=int)
    for i, (bx, by) in enumerate(bg_blocks):
        if (bx, by) in block_to_fold:
            bg_folds[i] = block_to_fold[(bx, by)]
        else:
            bg_folds[i] = ((bx * 73856093) ^ (by * 19349663)) % k
    return pres_folds, bg_folds


def hirzel_cbi(
    obs_pred: np.ndarray,
    bg_pred: np.ndarray,
    bg_weights: np.ndarray | None = None,
    *,
    n_windows: int = 100,
    rm_duplicate: bool = True,
    dedup_tol: float = 1e-12,
) -> float:
    """Exact Hirzel et al. (2006) Continuous Moving-Window Boyce Index."""
    obs = np.asarray(obs_pred, dtype=np.float64).ravel()
    bg = np.asarray(bg_pred, dtype=np.float64).ravel()
    obs = obs[np.isfinite(obs)]
    if bg_weights is not None:
        w = np.asarray(bg_weights, dtype=np.float64).ravel()
        valid_bg = np.isfinite(bg) & np.isfinite(w) & (w > 0)
        bg = bg[valid_bg]
        w = w[valid_bg]
    else:
        bg = bg[np.isfinite(bg)]
        w = np.ones(len(bg), dtype=np.float64)
    if len(obs) == 0 or len(bg) == 0 or n_windows < 2:
        return float("nan")
    w_sum = float(w.sum())
    if not np.isfinite(w_sum) or w_sum <= 0.0:
        return float("nan")
    w = w / w_sum
    min_pred = float(min(obs.min(), bg.min()))
    max_pred = float(max(obs.max(), bg.max()))
    pred_range = max_pred - min_pred
    if not np.isfinite(pred_range) or pred_range <= 0.0:
        return float("nan")
    width = 0.1 * pred_range
    if not np.isfinite(width) or width <= 0.0 or width >= pred_range:
        return float("nan")
    lows = np.linspace(min_pred, max_pred - width, n_windows)
    highs = lows + width
    midpoints = 0.5 * (lows + highs)
    obs_sorted = np.sort(obs)
    obs_lo_idx = np.searchsorted(obs_sorted, lows, side="left")
    obs_hi_idx = np.searchsorted(obs_sorted, highs, side="left")
    obs_hi_idx[-1] = np.searchsorted(obs_sorted, highs[-1], side="right")
    p_freq = (obs_hi_idx - obs_lo_idx) / float(len(obs_sorted))
    if bg_weights is None:
        bg_sorted = np.sort(bg)
        bg_lo_idx = np.searchsorted(bg_sorted, lows, side="left")
        bg_hi_idx = np.searchsorted(bg_sorted, highs, side="left")
        bg_hi_idx[-1] = np.searchsorted(bg_sorted, highs[-1], side="right")
        e_freq = (bg_hi_idx - bg_lo_idx) / float(len(bg_sorted))
    else:
        bg_order = np.argsort(bg, kind="mergesort")
        bg_sorted = bg[bg_order]
        w_cum = np.concatenate(([0.0], np.cumsum(w[bg_order])))
        bg_lo_idx = np.searchsorted(bg_sorted, lows, side="left")
        bg_hi_idx = np.searchsorted(bg_sorted, highs, side="left")
        bg_hi_idx[-1] = np.searchsorted(bg_sorted, highs[-1], side="right")
        e_freq = w_cum[bg_hi_idx] - w_cum[bg_lo_idx]
    valid = e_freq > 0.0
    if int(valid.sum()) < 2:
        return float("nan")
    hs = midpoints[valid]
    pe = np.round(p_freq[valid] / e_freq[valid], 12)
    if rm_duplicate and len(pe) >= 2:
        keep_mask = np.ones(len(pe), dtype=bool)
        keep_mask[:-1] = np.abs(pe[:-1] - pe[1:]) > dedup_tol
        hs = hs[keep_mask]
        pe = pe[keep_mask]
    if len(pe) < 2 or np.all(np.abs(pe - pe[0]) <= dedup_tol):
        return float("nan")
    rho, _ = spearmanr(hs, pe)
    return float(rho) if np.isfinite(rho) else float("nan")


def compute_max_tss(y_true: np.ndarray, y_score: np.ndarray, sample_weight: np.ndarray) -> float:
    fpr, tpr, _ = roc_curve(y_true, y_score, sample_weight=sample_weight)
    return float(np.max(tpr - fpr))
