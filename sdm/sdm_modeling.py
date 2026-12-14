"""SDM data preparation, accessible area, model fitting, CV, and MaxEnt tuning.

Heavy geospatial and ML libraries (`geopandas`, `shapely`, `scipy`, `sklearn`,
`elapid`, `xgboost`) are imported lazily inside the functions that need them so
lightweight test and CI environments can import and unit-test core helpers
without installing the full geospatial stack.
"""

from __future__ import annotations

import fnmatch
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from sdm.sdm_config import (
    BOYCE_TIE_EPSILON,
    ENV_DIR,
    FC_COMPLEXITY,
    OCC_DIR,
    REGRESSION_GUARD_DELTA,
    TIERS,
    accessible_opts,
    background_opts,
    config,
    safe_species_name,
)


# ── Environmental & occurrence loaders ───────────────────────────────────────


def get_env_rasters(env_dir: Path | None = None, cfg: dict[str, Any] | None = None):
    cropped_dir = (env_dir or ENV_DIR) / "cropped"
    exclude = (cfg or config)["env_data"].get("exclude_patterns", [])
    rasters = []
    for raster_path in sorted(cropped_dir.glob("*.tif")):
        if not any(fnmatch.fnmatch(raster_path.name, pat) for pat in exclude):
            rasters.append(raster_path)

    if not rasters:
        print("ERROR: No environmental rasters found. Run step 02 first.")
        sys.exit(1)

    print(f"  {len(rasters)} environmental layers:")
    for raster_path in rasters:
        print(f"    - {raster_path.name}")
    return rasters


def load_species_data(species_name: str, occ_dir: Path | None = None):
    import geopandas as gpd

    safe_name = safe_species_name(species_name)
    sp_path = (occ_dir or OCC_DIR) / "species" / f"{safe_name}.parquet"
    if not sp_path.exists():
        return None
    return gpd.read_parquet(sp_path)


def load_all_occurrences(occ_dir: Path | None = None):
    import geopandas as gpd

    all_path = (occ_dir or OCC_DIR) / "all_ithomiini_occurrences.parquet"
    if not all_path.exists():
        return None
    gdf = gpd.read_parquet(all_path)
    return np.array([(g.x, g.y) for g in gdf.geometry])


# ── Accessible area (Barve et al. 2011) & background sizing ──────────────────


def _km_to_deg(km: float) -> float:
    """Approximate degrees per km at mid-latitudes; 1 deg lat ≈ 111 km."""
    return km / 111.0


def _polygon_area_km2(poly) -> float:
    """Approximate polygon area in km^2 from degree-units geometry."""
    if poly is None or poly.is_empty:
        return 0.0
    cy = poly.centroid.y
    km_per_deg_lat = 111.0
    km_per_deg_lon = 111.0 * np.cos(np.radians(cy))
    return float(poly.area * km_per_deg_lat * km_per_deg_lon)


def compute_accessible_area(pres_coords, buffer_deg: float = 3.0, study_area=None):
    """Legacy single-hull accessible area (Barve et al. 2011)."""
    unique = np.unique(pres_coords, axis=0)
    study = study_area or config["study_area"]

    if len(unique) < 3:
        cx, cy = unique.mean(axis=0)
        return {
            "west": max(cx - buffer_deg, study["west"]),
            "east": min(cx + buffer_deg, study["east"]),
            "south": max(cy - buffer_deg, study["south"]),
            "north": min(cy + buffer_deg, study["north"]),
        }

    try:
        from scipy.spatial import ConvexHull

        hull = ConvexHull(unique)
        hull_pts = unique[hull.vertices]
    except Exception:
        hull_pts = unique

    return {
        "west": max(hull_pts[:, 0].min() - buffer_deg, study["west"]),
        "east": min(hull_pts[:, 0].max() + buffer_deg, study["east"]),
        "south": max(hull_pts[:, 1].min() - buffer_deg, study["south"]),
        "north": min(hull_pts[:, 1].max() + buffer_deg, study["north"]),
    }


def _buffer_for_cluster(cluster_pts, opts: dict[str, Any]) -> float:
    """Return buffer distance in degrees for a single cluster of points."""
    strategy = opts.get("buffer_strategy", "fixed")
    if strategy == "fixed":
        return _km_to_deg(opts.get("buffer_fixed_km", 555.0))

    coords = np.asarray(cluster_pts)
    if len(coords) >= 3:
        try:
            from scipy.spatial import ConvexHull

            hull = ConvexHull(coords)
            hull_pts = coords[hull.vertices]
        except Exception:
            hull_pts = coords
    else:
        hull_pts = coords

    if len(hull_pts) < 2:
        return _km_to_deg(opts.get("buffer_min_km", 50.0))

    diffs = hull_pts[:, None, :] - hull_pts[None, :, :]
    diam_deg = float(np.max(np.linalg.norm(diffs, axis=2)))
    diam_km = diam_deg * 111.0
    chosen_km = max(
        opts.get("buffer_min_km", 50.0),
        min(
            opts.get("buffer_max_km", 500.0),
            opts.get("buffer_fraction", 0.25) * diam_km,
        ),
    )
    return _km_to_deg(chosen_km)


def _hull_polygon(cluster_pts, buffer_deg: float):
    """Build a buffered hull polygon for a cluster, with sensible fallbacks."""
    from shapely.geometry import LineString, Point as ShapelyPoint, Polygon as ShapelyPolygon

    pts = np.asarray(cluster_pts)
    if len(pts) >= 3:
        try:
            from scipy.spatial import ConvexHull

            hull = ConvexHull(pts)
            return ShapelyPolygon(pts[hull.vertices]).buffer(buffer_deg)
        except Exception:
            pass
    if len(pts) == 2:
        return LineString(pts).buffer(buffer_deg)
    return ShapelyPoint(pts[0]).buffer(buffer_deg)


def compute_accessible_area_v2(pres_coords, opts: dict[str, Any], study_area=None):
    """Compute the accessible area (Barve et al. 2011) under a configurable strategy.

    Supports `"single_hull"` (returns `(extent, None)`) and `"dbscan_clusters"`
    (returns `(extent, shapely_polygon)`).
    """
    unique = np.unique(pres_coords, axis=0)
    study = study_area or config["study_area"]
    strategy = opts.get("strategy", "single_hull")

    if strategy == "single_hull":
        if opts.get("buffer_strategy", "fixed") == "fixed":
            buf_deg = _km_to_deg(opts.get("buffer_fixed_km", 555.0))
        else:
            buf_deg = _buffer_for_cluster(unique, opts)
        if len(unique) < 3:
            cx, cy = unique.mean(axis=0)
            extent = {
                "west": max(cx - buf_deg, study["west"]),
                "east": min(cx + buf_deg, study["east"]),
                "south": max(cy - buf_deg, study["south"]),
                "north": min(cy + buf_deg, study["north"]),
            }
            return extent, None
        try:
            from scipy.spatial import ConvexHull

            hull = ConvexHull(unique)
            hull_pts = unique[hull.vertices]
        except Exception:
            hull_pts = unique
        extent = {
            "west": max(hull_pts[:, 0].min() - buf_deg, study["west"]),
            "east": min(hull_pts[:, 0].max() + buf_deg, study["east"]),
            "south": max(hull_pts[:, 1].min() - buf_deg, study["south"]),
            "north": min(hull_pts[:, 1].max() + buf_deg, study["north"]),
        }
        return extent, None

    from shapely.geometry import Point as ShapelyPoint
    from shapely.ops import unary_union
    from sklearn.cluster import DBSCAN

    eps_deg = _km_to_deg(opts.get("dbscan_eps_km", 500.0))
    min_samples = max(1, int(opts.get("dbscan_min_samples", 3)))
    if len(unique) >= min_samples:
        labels = DBSCAN(eps=eps_deg, min_samples=min_samples).fit_predict(unique)
    else:
        labels = np.full(len(unique), -1, dtype=int)

    polygons = []
    for label in sorted(set(labels)):
        if label == -1:
            for pt in unique[labels == -1]:
                polygons.append(ShapelyPoint(pt).buffer(_buffer_for_cluster([pt], opts)))
        else:
            cluster_pts = unique[labels == label]
            polygons.append(_hull_polygon(cluster_pts, _buffer_for_cluster(cluster_pts, opts)))

    if not polygons:
        return compute_accessible_area_v2(
            pres_coords, {**opts, "strategy": "single_hull"}, study_area=study
        )

    accessible = unary_union(polygons)
    minx, miny, maxx, maxy = accessible.bounds
    extent = {
        "west": max(minx, study["west"]),
        "east": min(maxx, study["east"]),
        "south": max(miny, study["south"]),
        "north": min(maxy, study["north"]),
    }
    return extent, accessible


def compute_n_background(accessible_polygon, extent: dict[str, float], opts: dict[str, Any]) -> int:
    """Choose number of background points (`"fixed"` or `"density_based"`)."""
    if opts.get("strategy", "fixed") == "fixed":
        return int(opts.get("fixed_n", 10000))

    if accessible_polygon is not None:
        area_km2 = _polygon_area_km2(accessible_polygon)
    else:
        cy = (extent["north"] + extent["south"]) / 2
        km_per_deg_lon = 111.0 * np.cos(np.radians(cy))
        area_deg2 = (extent["east"] - extent["west"]) * (extent["north"] - extent["south"])
        area_km2 = float(area_deg2 * 111.0 * km_per_deg_lon)

    density = float(opts.get("density_per_km2", 0.0005))
    floor = int(opts.get("floor", 2000))
    ceiling = int(opts.get("ceiling", 15000))
    n = int(area_km2 * density)
    return max(floor, min(ceiling, n))


# ── Training data preparation ────────────────────────────────────────────────


def prepare_training_data(
    species_gdf,
    env_rasters,
    all_coords,
    tier_config,
    bias_weights=None,
    bias_grid_coords=None,
):
    from sdm.utils.spatial import (
        extract_values_at_points,
        filter_by_vif,
        generate_background_points,
    )

    modelling = config["modelling"]
    pres_coords = np.array([(g.x, g.y) for g in species_gdf.geometry])

    accessible, accessible_polygon = compute_accessible_area_v2(
        pres_coords, accessible_opts()
    )

    n_bg = compute_n_background(accessible_polygon, accessible, background_opts())
    if (
        "gbm" not in tier_config["algorithms"]
        and "random_forest" not in tier_config["algorithms"]
    ):
        n_bg = min(n_bg, 10000)

    bg_gdf = generate_background_points(
        n_points=n_bg,
        extent=accessible,
        accessible_polygon=accessible_polygon,
        occurrence_coords=pres_coords,
        target_group_coords=all_coords,
        bias_weights=bias_weights,
        bias_grid_coords=bias_grid_coords,
    )

    pres_env = extract_values_at_points(env_rasters, species_gdf)
    bg_env = extract_values_at_points(env_rasters, bg_gdf)

    pres_env["presence"] = 1
    bg_env["presence"] = 0

    data = pd.concat([pres_env, bg_env], ignore_index=True)

    pres_xy = pd.DataFrame(pres_coords, columns=["lon", "lat"])
    bg_xy = pd.DataFrame([(g.x, g.y) for g in bg_gdf.geometry], columns=["lon", "lat"])
    coords_df = pd.concat([pres_xy, bg_xy], ignore_index=True)
    data["lon"] = coords_df["lon"].values
    data["lat"] = coords_df["lat"].values

    env_cols = [c for c in data.columns if c not in ["presence", "lon", "lat"]]
    initial_len = len(data)
    data = data.dropna(subset=env_cols)
    if len(data) < initial_len:
        dropped = initial_len - len(data)
        pres_remaining = int(data["presence"].sum())
        print(f"    Dropped {dropped} NaN rows ({pres_remaining} presences remain)")

    vif_threshold = modelling.get("vif_threshold", 0)
    if vif_threshold > 0 and len(env_cols) > 2:
        X_env = data[env_cols].values
        _, selected_cols, removed_cols = filter_by_vif(
            X_env, env_cols, threshold=vif_threshold
        )
        if removed_cols:
            print(f"    VIF removed: {removed_cols}")
            env_cols = selected_cols
        print(f"    {len(env_cols)} variables after VIF")

    return data, env_cols, accessible


# ── Algorithm fitting (tier-aware) ───────────────────────────────────────────


def fit_maxent(X_train, y_train, X_test=None, tier_config=None):
    try:
        from elapid import MaxentModel

        tc = tier_config or TIERS["medium"]
        model = MaxentModel(
            feature_types=tc["maxent_features"],
            beta_multiplier=tc["maxent_rm"],
            tau=0.5,
            transform="cloglog",
            clamp=True,
            n_hinge_features=10 if "hinge" in tc["maxent_features"] else 0,
            n_threshold_features=0,
        )
        model.fit(X_train, y_train)
        if X_test is not None:
            return model, model.predict(X_test)
        return model, None
    except Exception as exc:
        print(f"    MaxEnt failed: {exc}")
        return None, None


def fit_random_forest(X_train, y_train, X_test=None, tier_config=None):
    """RF with capped depth and down-sampling (Valavi et al. 2021)."""
    from sklearn.ensemble import RandomForestClassifier

    n_pres = int(y_train.sum())
    n_bg = len(y_train) - n_pres
    weight_ratio = n_bg / n_pres if n_pres > 0 else 1

    model = RandomForestClassifier(
        n_estimators=500,
        max_depth=15,
        max_features="sqrt",
        min_samples_leaf=max(5, n_pres // 20),
        class_weight={0: 1, 1: weight_ratio},
        random_state=42,
        n_jobs=-1,
    )
    model.fit(X_train, y_train)
    if X_test is not None:
        return model, model.predict_proba(X_test)[:, 1]
    return model, None


def fit_gbm(X_train, y_train, X_test=None, tier_config=None):
    """XGBoost: depth 2-3, lr 0.01, early stopping (Elith et al. 2008)."""
    import xgboost as xgb

    n_pres = int(y_train.sum())
    n_bg = len(y_train) - n_pres
    scale_pos = n_bg / n_pres if n_pres > 0 else 1

    n_trees = 500 if n_pres < 200 else 1500
    lr = 0.05 if n_pres < 200 else 0.01

    model = xgb.XGBClassifier(
        n_estimators=n_trees,
        max_depth=3,
        learning_rate=lr,
        scale_pos_weight=scale_pos,
        subsample=0.75,
        colsample_bytree=0.75,
        early_stopping_rounds=30,
        random_state=42,
        eval_metric="logloss",
        n_jobs=-1,
        verbosity=0,
    )

    n_total = len(X_train)
    val_size = max(20, int(n_total * 0.15))
    indices = np.arange(n_total)
    np.random.seed(42)
    np.random.shuffle(indices)
    val_idx = indices[:val_size]
    train_idx = indices[val_size:]

    model.fit(
        X_train[train_idx],
        y_train[train_idx],
        eval_set=[(X_train[val_idx], y_train[val_idx])],
        verbose=False,
    )

    if X_test is not None:
        return model, model.predict_proba(X_test)[:, 1]
    return model, None


ALGORITHM_MAP = {
    "maxent": fit_maxent,
    "random_forest": fit_random_forest,
    "gbm": fit_gbm,
}


# ── Cross-validation & MaxEnt grid tuning ────────────────────────────────────


def jackknife_cv(data, env_cols, algorithm_name, tier_config, *, evaluate_fn=None):
    """Leave-one-out CV on presence points only (Pearson et al. 2007)."""
    if evaluate_fn is None:
        from sdm.utils.evaluation import evaluate_model as evaluate_fn

    X = data[env_cols].values
    y = data["presence"].values
    pres_idx = np.where(y == 1)[0]
    bg_idx = np.where(y == 0)[0]

    fit_fn = ALGORITHM_MAP[algorithm_name]
    fold_metrics = []

    for left_out in pres_idx:
        train_idx = np.concatenate([pres_idx[pres_idx != left_out], bg_idx])
        test_idx = np.array([left_out])

        X_train, X_test = X[train_idx], X[test_idx]
        y_train = y[train_idx]

        _, y_pred = fit_fn(X_train, y_train, X_test, tier_config=tier_config)
        if y_pred is not None:
            fold_metrics.append({"pred": y_pred[0], "true": 1})

    if len(fold_metrics) < 3:
        return {
            "auc": np.nan,
            "tss": np.nan,
            "boyce": np.nan,
            "threshold": 0.5,
            "cv_method": "jackknife",
        }

    preds = np.array([m["pred"] for m in fold_metrics])
    threshold_10p = np.percentile(preds, 10)
    omission_rate = np.mean(preds < threshold_10p)

    model_full, _ = fit_fn(X, y, tier_config=tier_config)
    if model_full is not None:
        try:
            if algorithm_name == "maxent":
                all_pred = model_full.predict(X)
            else:
                all_pred = model_full.predict_proba(X)[:, 1]
            metrics = evaluate_fn(y, all_pred)
            metrics["cv_method"] = "jackknife"
            metrics["omission_10p"] = omission_rate
            metrics["jackknife_mean_pred"] = float(np.mean(preds))
            return metrics
        except Exception:
            pass

    return {
        "auc": np.nan,
        "tss": np.nan,
        "boyce": np.nan,
        "threshold": 0.5,
        "cv_method": "jackknife",
        "omission_10p": omission_rate,
    }


def spatial_block_cv_model(
    data,
    env_cols,
    algorithm_name,
    tier_config,
    *,
    evaluate_fn=None,
    cv_split_fn=None,
):
    if evaluate_fn is None or cv_split_fn is None:
        from sdm.utils.evaluation import evaluate_model, spatial_block_cv

        evaluate_fn = evaluate_fn or evaluate_model
        cv_split_fn = cv_split_fn or spatial_block_cv

    coords = data[["lon", "lat"]].values
    X = data[env_cols].values
    y = data["presence"].values

    n_folds = config["modelling"]["cv_folds"]
    folds = cv_split_fn(coords, n_folds=n_folds)

    fold_metrics = []
    fit_fn = ALGORITHM_MAP[algorithm_name]

    for train_idx, test_idx in folds:
        X_train, X_test = X[train_idx], X[test_idx]
        y_train, y_test = y[train_idx], y[test_idx]

        if y_test.sum() == 0 or y_train.sum() == 0:
            continue

        _, y_pred = fit_fn(X_train, y_train, X_test, tier_config=tier_config)
        if y_pred is None:
            continue

        metrics = evaluate_fn(y_test, y_pred)
        fold_metrics.append(metrics)

    if not fold_metrics:
        return {
            "auc": np.nan,
            "tss": np.nan,
            "boyce": np.nan,
            "threshold": 0.5,
            "cv_method": "spatial_block",
        }

    result = {k: np.nanmean([m[k] for m in fold_metrics]) for k in fold_metrics[0]}
    result["cv_method"] = "spatial_block"
    return result


def cross_validate(data, env_cols, algorithm_name, tier_config):
    n_pres = int(data["presence"].sum())
    if tier_config["cv_strategy"] == "jackknife" or n_pres < 30:
        return jackknife_cv(data, env_cols, algorithm_name, tier_config)
    return spatial_block_cv_model(data, env_cols, algorithm_name, tier_config)


def select_best_tuning_cell(
    grid_results: list[dict[str, Any]],
    *,
    tie_epsilon: float = BOYCE_TIE_EPSILON,
) -> tuple[float | None, list[str] | None, float]:
    """Select the winning `(rm, features, boyce)` using CV Boyce + simplicity tiebreak."""
    valid = [r for r in grid_results if not np.isnan(r["boyce"])]
    if not valid:
        return None, None, np.nan

    max_boyce = max(r["boyce"] for r in valid)
    tied = [r for r in valid if r["boyce"] >= max_boyce - tie_epsilon]
    best = min(tied, key=lambda r: (r["complexity"], r["rm"]))
    return best["rm"], best["features"], best["boyce"]


def apply_regression_guard(
    best_rm: float | None,
    best_features: list[str] | None,
    best_boyce: float,
    baseline_boyce: float,
    tier_config: dict[str, Any],
    *,
    delta: float = REGRESSION_GUARD_DELTA,
) -> tuple[dict[str, Any], bool]:
    """Apply regression guard: revert to tier defaults if tuned Boyce regresses beyond `delta`."""
    if best_rm is None or best_features is None:
        return tier_config, False
    if not np.isnan(baseline_boyce) and best_boyce < baseline_boyce - delta:
        return tier_config, False

    updated = dict(tier_config)
    updated["maxent_rm"] = best_rm
    updated["maxent_features"] = list(best_features)
    return updated, True


def tune_maxent_params(data, env_cols, tier_config, rm_grid, fc_grid, *, cv_fn=None):
    """Run MaxEnt-only CV for each `(RM, FC)` combination (ENMeval 2.0 §2.4)."""
    run_cv = cv_fn or cross_validate
    grid_cells = [(rm, fc) for rm in rm_grid for fc in fc_grid]
    results = []
    n_cells = len(grid_cells)

    for i, (rm, fc) in enumerate(grid_cells, 1):
        cell_cfg = dict(tier_config)
        cell_cfg["maxent_rm"] = rm
        cell_cfg["maxent_features"] = fc

        t0 = time.time()
        try:
            cv_metrics = run_cv(data, env_cols, "maxent", cell_cfg)
        except Exception as exc:
            cv_metrics = {
                "auc": np.nan,
                "boyce": np.nan,
                "tss": np.nan,
                "cv_method": "failed",
                "error": str(exc)[:120],
            }
        dt = time.time() - t0

        complexity = sum(FC_COMPLEXITY.get(f, 0) for f in fc)
        entry = {
            "rm": rm,
            "features": fc,
            "boyce": float(cv_metrics.get("boyce", np.nan)),
            "auc": float(cv_metrics.get("auc", np.nan)),
            "tss": float(cv_metrics.get("tss", np.nan)),
            "cv_method": cv_metrics.get("cv_method", "?"),
            "complexity": complexity,
            "fit_seconds": round(dt, 1),
        }
        if "error" in cv_metrics:
            entry["error"] = cv_metrics["error"]
        results.append(entry)

        boyce_s = f"{entry['boyce']:+.3f}" if not np.isnan(entry["boyce"]) else "  N/A "
        auc_s = f"{entry['auc']:.3f}" if not np.isnan(entry["auc"]) else " N/A "
        fc_s = "+".join(fc)
        print(
            f"      [{i:2d}/{n_cells}] RM={rm:.1f} FC={fc_s:<30} "
            f"Boyce={boyce_s} AUC={auc_s}  ({dt:.0f}s)"
        )

    best_rm, best_features, best_boyce = select_best_tuning_cell(results)
    return best_rm, best_features, best_boyce, results
