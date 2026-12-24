#!/usr/bin/env python3
"""Production worker for the frozen v4 Wings Atlas SDM (CPU).

Executes the frozen `v4` recipe (`frozen_v4_recipe.json`, SHA-256 in `EXPECTED_RECIPE_SHA256`)
for a chunk of species. Needs only `novelty.py` beside it:
  1. Outer `eligible_k`-fold EPSG:6933 spatial CV x 3 seeds ([11, 22, 33]) using exact 1-km training
     & evaluation features (`BalancedDownsampledRFWithOOB`, 500 trees, max_depth=12,
     min_samples_leaf=max(2, n_pres//25), max_features='sqrt', B0_uniform 3.0-deg M_train with
     cos(lat) weights, exact OOB thr_10p).
  2. Full-data 500-tree `BalancedDownsampledRFWithOOB` (deterministic per-species seed) at 1 km -> OOB thr_10p.
  3. `Sidebar.vue`-compatible `env_summary` (11 `climate_elev_tri` variables sorted by descending RF
     feature importance; 50-point marginal partial dependence holding other 10 vars at presence median,
     with between-tree SD across all 500 trees; rounded to 4 decimals).
  4. Full Neotropics 0.05-deg (1800x1300, EPSG:4326, bounds [-120, -40, -30, 25]) prediction evaluated
     on Gate 3.1's nodata-aware 6x6 land-only block-mean predictors (`pred_X_5km`, n_land_subpixels >= 1),
     split by the exact 3.0-deg buffered convex hull `D_ref` into `<safe>_ensemble_core.tif` and
     `<safe>_ensemble_extension.tif` (uint8, 255=nodata, deflate, zlevel=6, predictor=2,
     tiled=256x256, AREA_OR_POINT=Area). Core stores suitability as 0..254. Extension stores it as
     0..126 and sets bit 7 (128..254) where the environment is novel relative to the training
     domain (MESS < 0 or Mahalanobis > p99.9, see `novelty.py`).
  5. Packs all chunk GeoTIFFs + per-species metadata JSONs + chunk summary receipt into ONE `.tar.gz`
     with a matching `.sha256` file (`allow_nan=False` on all JSON writes).
"""

from __future__ import annotations

import argparse
import gc
import hashlib
import json
import math
import os
import resource
import tarfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

import numpy as np
import rasterio
from rasterio.transform import from_bounds
from scipy.stats import spearmanr
import shapely
from shapely.geometry import MultiPoint
from sklearn.metrics import roc_auc_score, roc_curve
from sklearn.tree import DecisionTreeClassifier

from novelty import EXT_SCALE_MAX, NoveltyDomain, decode_extension, encode_extension

SEEDS = [11, 22, 33]
N_BG_TARGET = 10_000
EXPECTED_RECIPE_SHA256 = "f1d518e0b67f8625e4345f43594cf99da331d80a5aaf5f6d5b9f3cff72630d33"
# Input bundles record the recipe they were built under. The December 15 recipe has the same
# occurrence, background, predictor and learner settings, so its bundles stay valid.
COMPATIBLE_BUNDLE_RECIPE_SHA256 = {
    EXPECTED_RECIPE_SHA256,
    "7b1c5d6ea387d75fec9a2bb07b5e1e3c98b6fd6890782135a7bf14a05ea3b29c",
}
SUITABILITY_MIN = 0.05  # Lowest suitability the atlas draws (src/utils/suitabilityRamp.js)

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


def _norm_weights(w: np.ndarray | None, n: int) -> np.ndarray:
    if w is None:
        return np.full(n, 1.0 / max(n, 1), dtype=np.float64)
    p = np.asarray(w, dtype=np.float64)
    p = np.clip(p, 0.0, None)
    s = float(p.sum())
    if s <= 0.0 or not math.isfinite(s):
        return np.full(n, 1.0 / max(n, 1), dtype=np.float64)
    return p / s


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


class BalancedDownsampledRFWithOOB:
    """Exact frozen v4 Valavi down-sampled balanced RF with OOB presence tracking."""

    def __init__(
        self,
        n_estimators: int = 500,
        max_depth: int = 12,
        min_samples_leaf: int | None = None,
        max_features: str | float = "sqrt",
        seed: int = 42,
    ):
        self.n_estimators = int(n_estimators)
        self.max_depth = max_depth
        self.min_samples_leaf = min_samples_leaf
        self.max_features = max_features
        self.seed = int(seed)
        self.trees: list[DecisionTreeClassifier] = []
        self.oob_pres_pred_: np.ndarray | None = None

    def fit(
        self,
        X_p: np.ndarray,
        X_b: np.ndarray,
        bg_weights: np.ndarray | None = None,
        track_oob: bool = True,
    ) -> "BalancedDownsampledRFWithOOB":
        rng = np.random.default_rng(self.seed)
        n_p = len(X_p)
        n_b = len(X_b)
        p_bg = _norm_weights(bg_weights, n_b)

        if self.min_samples_leaf is None:
            min_leaf = max(2, n_p // 25)
        else:
            min_leaf = max(1, min(int(self.min_samples_leaf), max(1, n_p // 2)))

        oob_sum = np.zeros(n_p, dtype=np.float64) if track_oob else None
        oob_cnt = np.zeros(n_p, dtype=np.int32) if track_oob else None
        y_tree = np.concatenate([np.ones(n_p, dtype=np.int32), np.zeros(n_p, dtype=np.int32)])

        self.trees = []
        for _ in range(self.n_estimators):
            p_draw = rng.choice(n_p, size=n_p, replace=True)
            b_draw = rng.choice(n_b, size=n_p, replace=True, p=p_bg)
            X_tree = np.vstack([X_p[p_draw], X_b[b_draw]])
            tree = DecisionTreeClassifier(
                max_depth=self.max_depth,
                max_features=self.max_features,
                min_samples_leaf=min_leaf,
                random_state=int(rng.integers(0, 2**31 - 1)),
            )
            tree.fit(X_tree, y_tree)
            self.trees.append(tree)

            if track_oob:
                in_bag = np.zeros(n_p, dtype=bool)
                in_bag[p_draw] = True
                oob_idx = np.flatnonzero(~in_bag)
                if len(oob_idx) > 0:
                    oob_sum[oob_idx] += tree.predict_proba(X_p[oob_idx])[:, 1]
                    oob_cnt[oob_idx] += 1

        if track_oob:
            assert oob_sum is not None and oob_cnt is not None
            full_pred = self.predict_proba(X_p).astype(np.float64)
            self.oob_pres_pred_ = np.where(
                oob_cnt > 0,
                oob_sum / np.maximum(oob_cnt, 1),
                full_pred,
            )
        return self

    def predict_proba(self, X: np.ndarray, n_threads: int = 1, batch_size: int = 65536) -> np.ndarray:
        n = len(X)
        if n <= batch_size and n_threads <= 1:
            acc = np.zeros(n, dtype=np.float64)
            for tree in self.trees:
                acc += tree.predict_proba(X)[:, 1]
            return (acc / len(self.trees)).astype(np.float64)

        out = np.empty(n, dtype=np.float64)
        n_trees = len(self.trees)
        inv_n = 1.0 / float(n_trees)

        def _predict_slice(X_sub: np.ndarray, tree_slice: list[DecisionTreeClassifier]) -> np.ndarray:
            acc = np.zeros(len(X_sub), dtype=np.float64)
            for t in tree_slice:
                acc += t.predict_proba(X_sub)[:, 1]
            return acc

        if n_threads > 1:
            splits = [self.trees[i::n_threads] for i in range(n_threads)]
            with ThreadPoolExecutor(max_workers=n_threads) as ex:
                for s0 in range(0, n, batch_size):
                    s1 = min(n, s0 + batch_size)
                    X_sub = X[s0:s1]
                    futs = [ex.submit(_predict_slice, X_sub, ts) for ts in splits]
                    acc = np.zeros(s1 - s0, dtype=np.float64)
                    for fut in futs:
                        acc += fut.result()
                    out[s0:s1] = acc * inv_n
        else:
            for s0 in range(0, n, batch_size):
                s1 = min(n, s0 + batch_size)
                out[s0:s1] = _predict_slice(X[s0:s1], self.trees) * inv_n
        return out

    def predict_proba_mean_std(self, X: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        preds = np.empty((len(self.trees), len(X)), dtype=np.float64)
        for i, tree in enumerate(self.trees):
            preds[i] = tree.predict_proba(X)[:, 1]
        return preds.mean(axis=0), preds.std(axis=0)

    def normalized_feature_importances(self, n_features: int) -> np.ndarray:
        imp = np.zeros(n_features, dtype=np.float64)
        for tree in self.trees:
            imp += tree.feature_importances_
        total = float(imp.sum())
        if total <= 0.0 or not math.isfinite(total):
            return np.full(n_features, 1.0 / n_features, dtype=np.float64)
        return imp / total


def compute_hull_mask(
    lon_arr: np.ndarray,
    lat_arr: np.ndarray,
    pts_lng: np.ndarray,
    pts_lat: np.ndarray,
    buffer_deg: float = 3.0,
) -> np.ndarray:
    """Boolean mask over (lon_arr, lat_arr) for pixels inside buffer_deg convex hull of (pts_lng, pts_lat)."""
    pts = MultiPoint(list(zip(pts_lng.tolist(), pts_lat.tolist())))
    poly = pts.convex_hull.buffer(buffer_deg)
    minx, miny, maxx, maxy = poly.bounds
    bbox = (lon_arr >= minx) & (lon_arr <= maxx) & (lat_arr >= miny) & (lat_arr <= maxy)
    inside = np.zeros(len(lon_arr), dtype=bool)
    idx_b = np.flatnonzero(bbox)
    if len(idx_b) > 0:
        inside[idx_b] = shapely.contains_xy(poly, lon_arr[idx_b], lat_arr[idx_b])
    return inside


def compute_env_summary(
    model: BalancedDownsampledRFWithOOB,
    eval_X: np.ndarray,
    bg_X_full: np.ndarray,
) -> list[dict[str, Any]]:
    """Compute Sidebar.vue-compatible env_summary sorted by descending RF feature importance."""
    n_feat = eval_X.shape[1]
    assert n_feat == len(V4_PREDICTOR_META)
    importances = model.normalized_feature_importances(n_feat)
    pres_median = np.median(eval_X, axis=0).astype(np.float32)
    X_comb = np.vstack([eval_X, bg_X_full])

    summary: list[dict[str, Any]] = []
    for j, (_, var_key, label, unit) in enumerate(V4_PREDICTOR_META):
        lo = float(np.min(X_comb[:, j]))
        hi = float(np.max(X_comb[:, j]))
        if not math.isfinite(lo) or not math.isfinite(hi) or hi <= lo:
            lo = float(pres_median[j]) - 1.0
            hi = float(pres_median[j]) + 1.0
        grad = np.linspace(lo, hi, 50, dtype=np.float64)
        X_pd = np.tile(pres_median, (50, 1))
        X_pd[:, j] = grad.astype(np.float32)
        resp_mean, resp_std = model.predict_proba_mean_std(X_pd)

        min_r = float(np.min(resp_mean))
        max_r = float(np.max(resp_mean))
        span_r = max_r - min_r
        if span_r > 1e-6:
            opt_thr = min_r + 0.75 * span_r
            opt_mask = resp_mean >= opt_thr
        else:
            opt_mask = np.ones(50, dtype=bool)
        if np.any(opt_mask):
            opt_idx = np.flatnonzero(opt_mask)
            opt_lo = float(grad[opt_idx[0]])
            opt_hi = float(grad[opt_idx[-1]])
        else:
            best_i = int(np.argmax(resp_mean))
            opt_lo = float(grad[best_i])
            opt_hi = float(grad[best_i])

        conf = float(np.clip(1.0 - float(np.mean(resp_std)), 0.0, 1.0))

        summary.append(
            {
                "variable": var_key,
                "label": label,
                "unit": unit,
                "optimal_range": [round(opt_lo, 1), round(opt_hi, 1)],
                "importance": round(float(importances[j]), 4),
                "confidence": round(conf, 3),
                "gradient": [round(float(v), 4) for v in grad],
                "response_mean": [round(float(v), 4) for v in resp_mean],
                "response_std": [round(float(v), 4) for v in resp_std],
            }
        )

    summary.sort(key=lambda d: (-d["importance"], d["variable"]))
    return summary


def classify_confidence(boyce: float | None, n_records: int) -> str:
    if boyce is None or not math.isfinite(boyce):
        return "low"
    if (boyce >= 0.70 and n_records >= 50) or (boyce >= 0.80 and n_records >= 20):
        return "high"
    if boyce >= 0.50:
        return "medium"
    return "low"


def write_uint8_geotiff(
    path: Path,
    arr: np.ndarray,
    transform: rasterio.Affine,
) -> int:
    h, w = arr.shape
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        height=h,
        width=w,
        count=1,
        dtype="uint8",
        crs="EPSG:4326",
        transform=transform,
        nodata=255,
        compress="deflate",
        zlevel=6,
        predictor=2,
        tiled=True,
        blockxsize=256,
        blockysize=256,
    ) as dst:
        dst.write(arr, 1)
        dst.update_tags(AREA_OR_POINT="Area")
    return int(path.stat().st_size)


def _pct(mask: np.ndarray, within: np.ndarray | None = None) -> float:
    """Percentage of cells in `mask`, optionally among the cells in `within` (0 when there are none)."""
    n = len(mask) if within is None else int(np.sum(within))
    hits = int(np.sum(mask if within is None else mask & within))
    return round(100.0 * hits / n, 4) if n else 0.0


def run_one_species(
    sp_info: dict[str, Any],
    sp_npz: Any,
    grid: dict[str, Any],
    out_dir: Path,
    n_threads: int,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    sp = sp_info["species"]
    safe = sp_info["safe"]
    k = int(sp_info["eligible_k"])

    eval_X = sp_npz[f"{safe}__eval_X"].astype(np.float32)
    eval_lng = sp_npz[f"{safe}__eval_lng"].astype(np.float64)
    eval_lat = sp_npz[f"{safe}__eval_lat"].astype(np.float64)
    eval_folds = sp_npz[f"{safe}__eval_folds"].astype(np.int32)
    bg_g05_idx = sp_npz[f"{safe}__bg_g05_idx"].astype(np.int32)
    bg_weights = sp_npz[f"{safe}__bg_weights"].astype(np.float64)
    bg_folds = sp_npz[f"{safe}__bg_folds"].astype(np.int32)
    dref_g05_idx = sp_npz[f"{safe}__dref_g05_idx"].astype(np.int32)
    dref_g05_folds = sp_npz[f"{safe}__dref_g05_folds"].astype(np.int32)

    # 1-km training/CV arrays
    grid_X = grid["X_1km"]
    lon_v = grid["lon_valid"]
    lat_v = grid["lat_valid"]
    cos_lat = grid["cos_lat"]
    bg_X = grid_X[bg_g05_idx]

    sp_hash = int(hashlib.sha256(sp.encode()).hexdigest()[:8], 16) % 100_000

    # 1. Precompute outer spatial-CV M_train pools
    fold_pools: list[dict[str, Any] | None] = []
    for f in range(k):
        p_te = eval_folds == f
        b_te = bg_folds == f
        p_tr = ~p_te
        if np.sum(p_te) == 0 or np.sum(b_te) == 0 or np.sum(p_tr) < 3:
            fold_pools.append(None)
            continue
        dref_tr_idx = dref_g05_idx[dref_g05_folds != f]
        in_m = compute_hull_mask(lon_v[dref_tr_idx], lat_v[dref_tr_idx], eval_lng[p_tr], eval_lat[p_tr], buffer_deg=3.0)
        cand_idx = dref_tr_idx[in_m] if int(np.sum(in_m)) >= 50 else dref_tr_idx
        fold_pools.append(
            {
                "f": f,
                "p_te": p_te,
                "b_te": b_te,
                "X_p_tr": eval_X[p_tr],
                "X_te": np.vstack([eval_X[p_te], bg_X[b_te]]),
                "n_pte": int(np.sum(p_te)),
                "cand_idx": cand_idx,
            }
        )

    # 2. Outer spatial CV x 3 seeds ([11, 22, 33])
    t_cv0 = time.perf_counter()
    cv_seed_rows: list[dict[str, Any]] = []
    for seed in SEEDS:
        oof_obs = np.full(len(eval_X), np.nan, dtype=np.float64)
        oof_bg = np.full(len(bg_X), np.nan, dtype=np.float64)
        fold_aucs: list[float] = []
        fold_tsss: list[float] = []
        fold_omits_oob: list[float] = []

        for fp in fold_pools:
            if fp is None:
                continue
            f = fp["f"]
            p_te = fp["p_te"]
            b_te = fp["b_te"]
            n_pte = fp["n_pte"]
            cand_idx = fp["cand_idx"]

            n_pool = len(cand_idx)
            cos_w = cos_lat[cand_idx]
            p_u = cos_w / cos_w.sum()
            rng = np.random.default_rng(seed * 10_000 + sp_hash * 10 + f)
            if n_pool > N_BG_TARGET:
                loc = rng.choice(n_pool, size=N_BG_TARGET, replace=False, p=p_u)
                ch_idx = cand_idx[loc]
                bg_w = np.full(N_BG_TARGET, 1.0 / N_BG_TARGET, dtype=np.float64)
            else:
                ch_idx = cand_idx
                bg_w = p_u.copy()
            X_b_tr = grid_X[ch_idx]

            model = BalancedDownsampledRFWithOOB(
                n_estimators=500,
                max_depth=12,
                min_samples_leaf=None,
                max_features="sqrt",
                seed=seed + f * 100,
            )
            model.fit(fp["X_p_tr"], X_b_tr, bg_w, track_oob=True)
            pred_te = model.predict_proba(fp["X_te"], n_threads=1)
            p_pred = pred_te[:n_pte]
            b_pred = pred_te[n_pte:]
            oof_obs[p_te] = p_pred
            oof_bg[b_te] = b_pred

            assert model.oob_pres_pred_ is not None
            thr_oob = float(np.quantile(model.oob_pres_pred_, 0.10))
            fold_omits_oob.append(float(np.mean(p_pred < thr_oob)))

            y_fold = np.concatenate([np.ones(n_pte), np.zeros(len(b_pred))])
            s_fold = np.concatenate([p_pred, b_pred])
            w_te_bg = bg_weights[b_te]
            w_fold = np.concatenate([np.ones(n_pte), w_te_bg / np.mean(w_te_bg)])
            if len(np.unique(s_fold)) > 1:
                fold_aucs.append(float(roc_auc_score(y_fold, s_fold, sample_weight=w_fold)))
                fold_tsss.append(compute_max_tss(y_fold, s_fold, w_fold))

        cbi = hirzel_cbi(oof_obs, oof_bg, bg_weights=bg_weights)
        cv_seed_rows.append(
            {
                "seed": seed,
                "oof_cbi": round(float(cbi), 5) if math.isfinite(cbi) else None,
                "auc_within_fold": round(float(np.mean(fold_aucs)), 5) if fold_aucs else None,
                "max_tss": round(float(np.mean(fold_tsss)), 5) if fold_tsss else None,
                "omit10_oob": round(float(np.mean(fold_omits_oob)), 5) if fold_omits_oob else None,
            }
        )
    cv_sec = time.perf_counter() - t_cv0

    cbis = [r["oof_cbi"] for r in cv_seed_rows if r["oof_cbi"] is not None]
    aucs = [r["auc_within_fold"] for r in cv_seed_rows if r["auc_within_fold"] is not None]
    tsss = [r["max_tss"] for r in cv_seed_rows if r["max_tss"] is not None]
    omits = [r["omit10_oob"] for r in cv_seed_rows if r["omit10_oob"] is not None]

    boyce_mean = round(float(np.mean(cbis)), 5) if cbis else None
    seed_sd = round(float(np.std(cbis, ddof=1)), 5) if len(cbis) > 1 else 0.0
    auc_mean = round(float(np.mean(aucs)), 5) if aucs else None
    tss_mean = round(float(np.mean(tsss)), 5) if tsss else None
    omit10_mean = round(float(np.mean(omits)), 5) if omits else None

    # 3. Full-data 500-tree BalancedDownsampledRFWithOOB at 1 km (deterministic seed)
    t_full0 = time.perf_counter()
    n_dref = len(dref_g05_idx)
    cos_dref = cos_lat[dref_g05_idx]
    p_dref = cos_dref / cos_dref.sum()
    full_bg_rng = np.random.default_rng(20261215 + sp_hash * 37 + 7)
    if n_dref > N_BG_TARGET:
        loc_full = full_bg_rng.choice(n_dref, size=N_BG_TARGET, replace=False, p=p_dref)
        ch_full = dref_g05_idx[loc_full]
        bg_w_full = np.full(N_BG_TARGET, 1.0 / N_BG_TARGET, dtype=np.float64)
    else:
        ch_full = dref_g05_idx
        bg_w_full = p_dref.copy()
    X_b_full = grid_X[ch_full]

    full_model = BalancedDownsampledRFWithOOB(
        n_estimators=500,
        max_depth=12,
        min_samples_leaf=None,
        max_features="sqrt",
        seed=42 + sp_hash,
    )
    full_model.fit(eval_X, X_b_full, bg_w_full, track_oob=True)
    assert full_model.oob_pres_pred_ is not None
    thr_10p_oob = round(float(np.quantile(full_model.oob_pres_pred_, 0.10)), 5)
    full_fit_sec = time.perf_counter() - t_full0

    # 4. env_summary (Sidebar.vue schema, 4-decimal rounding)
    t_env0 = time.perf_counter()
    env_summary = compute_env_summary(full_model, eval_X, X_b_full)
    env_sec = time.perf_counter() - t_env0

    # 5. Predict full Neotropics 0.05-deg (1800x1300) on Gate 3.1 6x6 land-only block-mean X_5km (n_land >= 1)
    t_pred0 = time.perf_counter()
    pred_X = grid["pred_X_5km"]
    pred_vr = grid["pred_valid_rows"]
    pred_vc = grid["pred_valid_cols"]
    pred_lon = grid["pred_lon_valid"]
    pred_lat = grid["pred_lat_valid"]

    preds_valid = full_model.predict_proba(pred_X, n_threads=n_threads, batch_size=65536)
    if not np.all(np.isfinite(preds_valid)):
        raise RuntimeError(f"Non-finite grid predictions for {sp}!")

    h, w = grid["shape"]
    tf = grid["transform"]

    # Exact 3.0-deg buffered convex hull D_ref evaluated on the full n_land >= 1 land mask (coastal recovery!)
    core_mask = compute_hull_mask(pred_lon, pred_lat, eval_lng, eval_lat, buffer_deg=3.0)
    ext_mask = ~core_mask

    core_u8 = np.full((h, w), 255, dtype=np.uint8)
    ext_u8 = np.full((h, w), 255, dtype=np.uint8)
    core_u8[pred_vr[core_mask], pred_vc[core_mask]] = np.rint(
        np.clip(preds_valid[core_mask], 0.0, 1.0) * 254.0
    ).astype(np.uint8)

    # Novelty reference: every 1-km cell centre of the 3-deg hull plus the presences.
    domain = NoveltyDomain(np.vstack([grid_X[dref_g05_idx], eval_X]))
    mess_neg, mahal_hi = domain.flags(pred_X)
    ext_mess, ext_mahal = mess_neg[ext_mask], mahal_hi[ext_mask]
    ext_novel = ext_mess | ext_mahal
    ext_raw = encode_extension(preds_valid[ext_mask], ext_novel)
    ext_u8[pred_vr[ext_mask], pred_vc[ext_mask]] = ext_raw
    ext_displayed = decode_extension(ext_raw)[0] >= SUITABILITY_MIN

    core_path = out_dir / f"{safe}_ensemble_core.tif"
    ext_path = out_dir / f"{safe}_ensemble_extension.tif"
    core_bytes = write_uint8_geotiff(core_path, core_u8, tf)
    ext_bytes = write_uint8_geotiff(ext_path, ext_u8, tf)
    pred_export_sec = time.perf_counter() - t_pred0

    # 6. Build per-species metadata JSON (Sidebar.vue + Paper 1 contract, allow_nan=False)
    n_records = int(sp_info["n_thin_1km"])
    core_suit_mean = round(float(np.mean(preds_valid[core_mask])), 5) if np.any(core_mask) else 0.0
    ext_suit_mean = round(float(np.mean(preds_valid[ext_mask])), 5) if np.any(ext_mask) else 0.0
    sp_meta_out = {
        "species": sp,
        "tribe": str(sp_info.get("tribe", "Ithomiini")),
        "file": core_path.name,
        "core_file": core_path.name,
        "extension_file": ext_path.name,
        "n_records": n_records,
        "n_raw": int(sp_info["n_raw"]),
        "auc": auc_mean,
        "boyce": boyce_mean,
        "max_tss": tss_mean,
        "omit10_oob": omit10_mean,
        "thr_10p_oob": thr_10p_oob,
        "cv_folds": k,
        "mean_seed_sd": seed_sd,
        "tier": str(sp_info["tier"]),
        "sample_tier": str(sp_info["sample_tier"]),
        "region": str(sp_info["region"]),
        "confidence": classify_confidence(boyce_mean, n_records),
        "algorithms_used": ["balanced_rf"],
        "ensemble_method": "balanced_downsampled_rf_oob",
        "recipe_version": "v4",
        "recipe_sha256": EXPECTED_RECIPE_SHA256,
        "extrapolation": {
            "core_pct_mess_neg": _pct(mess_neg[core_mask]),
            "ext_pct_mess_neg": _pct(ext_mess),
            "ext_pct_mahal_p999_only": _pct(ext_mahal & ~ext_mess),
            "ext_pct_novel": _pct(ext_novel),
            "ext_pct_displayed_novel_ge005": _pct(ext_novel, ext_displayed),
        },
        "raster_encoding": {
            "dtype": "uint8",
            "scale_max": 254,
            "extension_scale_max": EXT_SCALE_MAX,
            "extension_novelty_bit7": True,
            "nodata": 255,
            "bounds": [-120.0, -40.0, -30.0, 25.0],
            "width": w,
            "height": h,
            "resolution_deg": 0.05,
            "export_grid": "0.05deg_1800x1300_uint8_6x6_land_mean",
        },
        "env_summary": env_summary,
        "cv_seeds": cv_seed_rows,
        "diagnostics": {
            "n_core_pixels": int(np.sum(core_mask)),
            "n_extension_pixels": int(np.sum(ext_mask)),
            "core_tif_bytes": core_bytes,
            "extension_tif_bytes": ext_bytes,
            "core_suit_mean": core_suit_mean,
            "ext_suit_mean": ext_suit_mean,
            "n_m_train": int(len(domain.ref)),
            "mahal_p999": round(domain.mahal_p999, 5),
            "mahal_ridge": domain.ridge,
            "n_core_mess_neg": int(np.sum(mess_neg[core_mask])),
            "n_core_novel": int(np.sum((mess_neg | mahal_hi)[core_mask])),
            "n_ext_mess_neg": int(np.sum(ext_mess)),
            "n_ext_mahal_p999_only": int(np.sum(ext_mahal & ~ext_mess)),
            "n_ext_novel": int(np.sum(ext_novel)),
            "n_ext_displayed": int(np.sum(ext_displayed)),
            "n_ext_displayed_novel": int(np.sum(ext_displayed & ext_novel)),
            "cv_sec": round(cv_sec, 2),
            "full_fit_sec": round(full_fit_sec, 2),
            "env_sec": round(env_sec, 2),
            "pred_export_sec": round(pred_export_sec, 2),
            "total_sec": round(time.perf_counter() - t0, 2),
            "peak_rss_mb": round(peak_rss_mb(), 1),
        },
    }

    meta_path = out_dir / f"{safe}_metadata.json"
    meta_path.write_text(json.dumps(sp_meta_out, indent=2, allow_nan=False), encoding="utf-8")

    del full_model, preds_valid, core_u8, ext_u8
    gc.collect()
    return sp_meta_out


def main() -> None:
    parser = argparse.ArgumentParser(description="Run one frozen v4 SDM production chunk.")
    parser.add_argument("--bundle-dir", required=True, help="Unpacked node-local input bundle directory.")
    parser.add_argument("--chunks-json", required=True, help="Path to chunk manifest JSON.")
    parser.add_argument("--chunk-id", required=True, help="Chunk ID to execute (e.g., pilot3 or chunk_01).")
    parser.add_argument("--work-dir", required=True, help="Node-local staging dir for per-species outputs.")
    parser.add_argument("--out-tar", required=True, help="Final output .tar.gz path (e.g. on Lustre).")
    parser.add_argument("--threads", type=int, default=1, help="Threads for grid prediction (default 1).")
    args = parser.parse_args()

    t_job0 = time.perf_counter()
    bundle_dir = Path(args.bundle_dir)
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    out_tar = Path(args.out_tar)
    out_tar.parent.mkdir(parents=True, exist_ok=True)

    # 1. Load chunk manifest & species list
    chunks_cfg = json.loads(Path(args.chunks_json).read_text(encoding="utf-8"))
    chunk_map = {str(c["chunk_id"]): c for c in chunks_cfg["chunks"]}
    if str(args.chunk_id) not in chunk_map:
        raise KeyError(f"Chunk ID '{args.chunk_id}' not found in {args.chunks_json}")
    chunk_species: list[str] = chunk_map[str(args.chunk_id)]["species"]

    # 2. Load unpacked input bundle
    manifest = json.loads((bundle_dir / "species_v4_manifest.json").read_text(encoding="utf-8"))
    assert manifest["recipe_sha256"] in COMPATIBLE_BUNDLE_RECIPE_SHA256, (
        f"Bundle recipe SHA mismatch: {manifest['recipe_sha256']}"
    )
    sp_lookup = {s["species"]: s for s in manifest["species"]}

    g = np.load(bundle_dir / "grid05_v4.npz", allow_pickle=False)
    h, w = int(g["shape"][0]), int(g["shape"][1])
    bounds = g["bounds"].astype(np.float64)
    assert "pred_X_5km" in g.files, "grid05_v4.npz missing Gate 3.3 pred_X_5km arrays!"
    grid = {
        "shape": (h, w),
        "transform": from_bounds(bounds[0], bounds[1], bounds[2], bounds[3], w, h),
        "valid_rows": g["valid_rows"].astype(np.int32),
        "valid_cols": g["valid_cols"].astype(np.int32),
        "lon_valid": g["lon_valid"].astype(np.float64),
        "lat_valid": g["lat_valid"].astype(np.float64),
        "cos_lat": g["cos_lat"].astype(np.float64),
        "X_1km": g["X_1km"].astype(np.float32),
        "pred_valid_rows": g["pred_valid_rows"].astype(np.int32),
        "pred_valid_cols": g["pred_valid_cols"].astype(np.int32),
        "pred_lon_valid": g["pred_lon_valid"].astype(np.float64),
        "pred_lat_valid": g["pred_lat_valid"].astype(np.float64),
        "pred_X_5km": g["pred_X_5km"].astype(np.float32),
    }
    sp_npz = np.load(bundle_dir / "species_v4_inputs.npz", allow_pickle=False)

    print(
        f"[v4_worker] chunk={args.chunk_id} n_species={len(chunk_species)} threads={args.threads} "
        f"grid={w}x{h} (train={len(grid['X_1km']):,}, pred_5km={len(grid['pred_X_5km']):,} land cells) "
        f"RSS={peak_rss_mb():.1f} MB",
        flush=True,
    )

    # 3. Process every species in this chunk
    results: list[dict[str, Any]] = []
    for idx, sp in enumerate(chunk_species, start=1):
        sp_info = sp_lookup[sp]
        res = run_one_species(sp_info, sp_npz, grid, work_dir, n_threads=args.threads)
        results.append(res)
        d = res["diagnostics"]
        print(
            f"  [{idx:2d}/{len(chunk_species)}] {sp:28s} | n={res['n_records']:4d} k={res['cv_folds']} | "
            f"CBI={res['boyce']:.4f} (sd={res['mean_seed_sd']:.4f}) AUC={res['auc']:.4f} "
            f"TSS={res['max_tss']:.4f} Omit10={res['omit10_oob']:.4f} thr={res['thr_10p_oob']:.4f} | "
            f"core={d['core_tif_bytes']/1024:.1f}KB ext={d['extension_tif_bytes']/1024:.1f}KB | "
            f"{d['total_sec']:.1f}s RSS={d['peak_rss_mb']:.0f}MB",
            flush=True,
        )

    # 4. Write chunk summary receipt inside work_dir
    chunk_summary = {
        "chunk_id": str(args.chunk_id),
        "recipe_version": "v4",
        "recipe_sha256": EXPECTED_RECIPE_SHA256,
        "export_grid": "0.05deg_1800x1300_uint8_6x6_land_mean",
        "n_species": len(results),
        "species": [r["species"] for r in results],
        "wall_sec": round(time.perf_counter() - t_job0, 2),
        "peak_rss_mb": round(peak_rss_mb(), 1),
        "per_species_summary": [
            {
                "species": r["species"],
                "tribe": r.get("tribe", "Ithomiini"),
                "n_records": r["n_records"],
                "boyce": r["boyce"],
                "auc": r["auc"],
                "max_tss": r["max_tss"],
                "omit10_oob": r["omit10_oob"],
                "thr_10p_oob": r["thr_10p_oob"],
                "mean_seed_sd": r["mean_seed_sd"],
                "confidence": r["confidence"],
                "total_sec": r["diagnostics"]["total_sec"],
                "core_tif_bytes": r["diagnostics"]["core_tif_bytes"],
                "extension_tif_bytes": r["diagnostics"]["extension_tif_bytes"],
            }
            for r in results
        ],
    }
    summary_name = f"{args.chunk_id}_summary.json" if str(args.chunk_id).startswith("chunk_") else f"chunk_{args.chunk_id}_summary.json"
    summary_path = work_dir / summary_name
    summary_path.write_text(json.dumps(chunk_summary, indent=2, allow_nan=False), encoding="utf-8")

    # 5. Pack all chunk outputs into ONE atomic .tar.gz + .sha256 receipt
    tmp_tar = Path(f"{out_tar}.tmp")
    files_to_pack = sorted(work_dir.iterdir())
    with tarfile.open(tmp_tar, "w:gz", compresslevel=5) as tf:
        for fp in files_to_pack:
            if fp.is_file():
                tf.add(fp, arcname=fp.name)
    os.replace(tmp_tar, out_tar)
    tar_sha = sha256_file(out_tar)
    sha_path = Path(f"{out_tar}.sha256")
    sha_path.write_text(f"{tar_sha}  {out_tar.name}\n", encoding="utf-8")

    print(
        f"[v4_worker] DONE chunk={args.chunk_id} in {time.perf_counter() - t_job0:.1f}s "
        f"(peak RSS={peak_rss_mb():.1f} MB) -> {out_tar} ({out_tar.stat().st_size / 1e6:.2f} MB, "
        f"n_members={len(files_to_pack)}, sha256={tar_sha})",
        flush=True,
    )


if __name__ == "__main__":
    main()
