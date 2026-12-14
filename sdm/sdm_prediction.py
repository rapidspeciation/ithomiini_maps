"""SDM prediction grid caching, land masking, response curves, and raster export.

Shared by both base mode (accessible-area prediction grid) and tuned mode
(cached full-Neotropics grid, accessible-area GeoJSON sidecar, and joblib model
persistence).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np

from sdm.sdm_config import (
    ENV_DIR,
    MODEL_DIR,
    PRED_DIR,
    accessible_opts,
    config,
    get_env_label,
    safe_species_name,
)
from sdm.sdm_modeling import (
    ALGORITHM_MAP,
    compute_accessible_area_v2,
    cross_validate,
)


# Cached full-Neotropics prediction grid + env extraction (reused across species)
_PREDICTION_GRID_CACHE: dict[str, Any] = {}
LAND_MASK_GDF = None


def load_land_mask(env_dir: Path | None = None):
    import geopandas as gpd

    land_dir = (env_dir or ENV_DIR) / "ne_110m_land"
    if not land_dir.exists():
        return None
    try:
        return gpd.read_file(land_dir)
    except Exception:
        return None


def apply_land_mask(grid_gdf, predictions):
    """Set ocean pixels to NaN using Natural Earth land polygons."""
    global LAND_MASK_GDF
    if LAND_MASK_GDF is None:
        LAND_MASK_GDF = load_land_mask()
    if LAND_MASK_GDF is None:
        return predictions

    from shapely.ops import unary_union
    from shapely.prepared import prep

    land_union = unary_union(LAND_MASK_GDF.geometry)
    land_prep = prep(land_union)

    on_land = np.array([land_prep.contains(pt) for pt in grid_gdf.geometry])
    masked = predictions.copy()
    masked[~on_land] = np.nan
    return masked


def generate_response_curves(data, env_cols, fitted_predictions, X, y, tier_config):
    n_steps = 50
    variables = []

    for col_idx, col in enumerate(env_cols):
        label, unit, scale, offset = get_env_label(col)
        col_values = X[:, col_idx]
        pres_values = X[y == 1, col_idx]

        vmin, vmax = np.nanpercentile(col_values, [2, 98])
        gradient = np.linspace(vmin, vmax, n_steps)

        X_partial = np.tile(X[y == 1].mean(axis=0), (n_steps, 1))
        X_partial[:, col_idx] = gradient

        algo_responses = {}
        for algo_name in fitted_predictions:
            fit_fn = ALGORITHM_MAP.get(algo_name)
            if fit_fn is None:
                continue
            model, _ = fit_fn(X, y, tier_config=tier_config)
            if model is None:
                continue
            try:
                if algo_name == "maxent":
                    response = model.predict(X_partial)
                else:
                    response = model.predict_proba(X_partial)[:, 1]
                algo_responses[algo_name] = response.tolist()
            except Exception:
                continue

        if not algo_responses:
            continue

        response_arrays = np.array(list(algo_responses.values()))
        mean_response = response_arrays.mean(axis=0)
        std_response = (
            response_arrays.std(axis=0)
            if len(response_arrays) > 1
            else np.zeros(n_steps)
        )

        display_gradient = (gradient * scale + offset).tolist()
        display_pres = (pres_values * scale + offset).tolist()

        optimal_mask = mean_response >= mean_response.max() * 0.8
        if optimal_mask.any():
            opt_vals = gradient[optimal_mask] * scale + offset
            optimal_min = float(opt_vals.min())
            optimal_max = float(opt_vals.max())
        else:
            optimal_min = optimal_max = float(
                gradient[mean_response.argmax()] * scale + offset
            )

        peak_idx = int(mean_response.argmax())
        peak_confidence = 1.0 - float(
            std_response[peak_idx] / max(mean_response[peak_idx], 0.01)
        )
        peak_confidence = max(0, min(1, peak_confidence))
        importance = float(mean_response.max() - mean_response.min())

        variables.append(
            {
                "variable": col,
                "label": label,
                "unit": unit,
                "gradient": display_gradient,
                "response_mean": mean_response.tolist(),
                "response_std": std_response.tolist(),
                "presence_values": display_pres,
                "optimal_range": [round(optimal_min, 1), round(optimal_max, 1)],
                "importance": round(importance, 4),
                "confidence": round(peak_confidence, 3),
            }
        )

    variables.sort(key=lambda v: -v["importance"])
    return {"variables": variables, "n_steps": n_steps}


def get_prediction_grid_cache(env_rasters):
    """Return the cached full-Neotropics prediction grid + env values."""
    if _PREDICTION_GRID_CACHE.get("ready"):
        return _PREDICTION_GRID_CACHE

    from sdm.utils.spatial import create_prediction_grid, extract_values_at_points

    resolution = config["modelling"]["prediction_resolution"]
    study_area = config["study_area"]
    grid_gdf, grid_shape, transform, lons, lats = create_prediction_grid(
        study_area, resolution
    )
    print(
        f"  Pre-extracting env values at {len(grid_gdf):,} grid points "
        f"(full Neotropics, {resolution}°) — done once, reused for all species..."
    )
    grid_env_all = extract_values_at_points(list(env_rasters), grid_gdf)
    _PREDICTION_GRID_CACHE.update(
        {
            "grid_gdf": grid_gdf,
            "grid_shape": grid_shape,
            "transform": transform,
            "lons": lons,
            "lats": lats,
            "grid_env_all": grid_env_all,
            "ready": True,
        }
    )
    return _PREDICTION_GRID_CACHE


def compute_ensemble_weights(
    predictions: dict[str, np.ndarray],
    cv_results: dict[str, dict[str, Any]],
) -> np.ndarray:
    """Compute normalized AUC-weighted ensemble weights (excluding below-random)."""
    weights = []
    for algo_name in predictions:
        auc = cv_results.get(algo_name, {}).get("auc", 0.5)
        if np.isnan(auc):
            auc = 0.5
        weights.append(max(0.0, float(auc) - 0.5))
    arr = np.array(weights, dtype=float)
    if arr.sum() > 0:
        return arr / arr.sum()
    return np.ones(len(arr), dtype=float) / len(arr)


def combine_ensemble_predictions(
    predictions: dict[str, np.ndarray],
    cv_results: dict[str, dict[str, Any]],
) -> np.ndarray:
    """Combine per-algorithm prediction arrays using AUC-weighted mean."""
    pred_arrays = np.array(list(predictions.values()))
    if len(pred_arrays) == 1:
        return pred_arrays[0]
    weights = compute_ensemble_weights(predictions, cv_results)
    return np.average(pred_arrays, axis=0, weights=weights)


def generate_predictions(
    data,
    env_cols,
    env_rasters,
    species_name: str,
    tier_name: str,
    tier_config: dict[str, Any],
    *,
    full_neotropics: bool = False,
    save_models: bool = False,
    save_accessible_polygon: bool = False,
    pred_dir: Path | None = None,
    model_dir: Path | None = None,
):
    from sdm.utils.spatial import (
        compute_mess,
        create_prediction_grid,
        extract_values_at_points,
        save_prediction_raster,
    )

    out_pred_dir = pred_dir or PRED_DIR
    out_model_dir = model_dir or MODEL_DIR
    out_pred_dir.mkdir(parents=True, exist_ok=True)
    if save_models:
        out_model_dir.mkdir(parents=True, exist_ok=True)

    X = data[env_cols].values
    y = data["presence"].values
    n_pres = int(y.sum())

    algorithms = tier_config["algorithms"]
    resolution = config["modelling"]["prediction_resolution"]

    pres_mask = data["presence"] == 1
    pres_coords = data.loc[pres_mask, ["lon", "lat"]].values
    accessible_extent, accessible_poly = compute_accessible_area_v2(
        pres_coords, accessible_opts()
    )

    safe_name = safe_species_name(species_name)

    if full_neotropics:
        cache = get_prediction_grid_cache(env_rasters)
        grid_gdf = cache["grid_gdf"]
        grid_shape = cache["grid_shape"]
        transform = cache["transform"]
        grid_env_all = cache["grid_env_all"]
        print(f"    Prediction grid: full Neotropics ({resolution}°, cached)...")
    else:
        print(f"    Prediction grid: accessible area ({resolution}°)...")
        grid_gdf, grid_shape, transform, _lons, _lats = create_prediction_grid(
            accessible_extent, resolution
        )
        grid_env_all = extract_values_at_points(list(env_rasters), grid_gdf)

    if save_accessible_polygon and accessible_poly is not None:
        try:
            import geopandas as gpd

            poly_gdf = gpd.GeoDataFrame(
                {"species": [species_name]},
                geometry=[accessible_poly],
                crs="EPSG:4326",
            )
            poly_path = out_pred_dir / f"{safe_name}_accessible.geojson"
            poly_gdf.to_file(poly_path, driver="GeoJSON")
        except Exception as exc:
            print(f"    Warning: failed to save accessible polygon ({exc})")

    grid_env = (
        grid_env_all[env_cols]
        if all(c in grid_env_all.columns for c in env_cols)
        else grid_env_all
    )

    valid_mask = grid_env.notna().all(axis=1)
    X_grid = grid_env.values
    X_grid_valid = X_grid[valid_mask]

    predictions: dict[str, np.ndarray] = {}
    cv_results: dict[str, dict[str, Any]] = {}

    for algo_name in algorithms:
        print(f"    {algo_name}...", end=" ", flush=True)
        fit_fn = ALGORITHM_MAP.get(algo_name)
        if fit_fn is None:
            continue

        cv_metrics = cross_validate(data, env_cols, algo_name, tier_config)
        cv_results[algo_name] = cv_metrics

        auc_str = (
            f"AUC={cv_metrics['auc']:.3f}"
            if not np.isnan(cv_metrics.get("auc", np.nan))
            else "AUC=N/A"
        )
        boyce_str = (
            f"Boyce={cv_metrics.get('boyce', np.nan):.3f}"
            if not np.isnan(cv_metrics.get("boyce", np.nan))
            else ""
        )
        cv_method = cv_metrics.get("cv_method", "?")
        print(f"{auc_str} {boyce_str} [{cv_method}]")

        algo_auc = cv_metrics.get("auc", 0.5)
        if not np.isnan(algo_auc) and algo_auc < 0.5:
            print("      Below random — excluded from ensemble")
            continue

        model, _ = fit_fn(X, y, tier_config=tier_config)
        if model is None:
            continue

        if save_models:
            try:
                import joblib

                model_payload = {
                    "model": model,
                    "algorithm": algo_name,
                    "env_cols": list(env_cols),
                    "tier": tier_name,
                    "tier_config": tier_config,
                    "species": species_name,
                }
                joblib.dump(model_payload, out_model_dir / f"{safe_name}_{algo_name}.joblib")
            except Exception as exc:
                print(f"      Warning: failed to save {algo_name} model ({exc})")

        try:
            if algo_name == "maxent":
                pred_valid = model.predict(X_grid_valid)
            else:
                pred_valid = model.predict_proba(X_grid_valid)[:, 1]
        except Exception as exc:
            print(f"      Prediction failed: {exc}")
            continue

        pred_full = np.full(len(X_grid), np.nan)
        pred_full[valid_mask] = pred_valid
        predictions[algo_name] = pred_full

    if not predictions:
        print(f"    No successful models for {species_name}")
        return None

    ensemble = combine_ensemble_predictions(predictions, cv_results)
    ensemble = apply_land_mask(grid_gdf, ensemble)
    ensemble = np.where(np.isnan(ensemble), -9999.0, ensemble)

    output_path = out_pred_dir / f"{safe_name}_ensemble.tif"
    save_prediction_raster(ensemble, grid_shape, transform, output_path)
    print(f"    Saved: {output_path.name}")

    for algo_name, pred in predictions.items():
        pred = np.where(np.isnan(pred), -9999.0, pred)
        save_prediction_raster(
            pred, grid_shape, transform, out_pred_dir / f"{safe_name}_{algo_name}.tif"
        )

    if config["modelling"].get("generate_mess", False):
        training_env = data[data["presence"] == 1][env_cols].values
        mess_values = compute_mess(training_env, X_grid)
        mess_values = np.where(np.isnan(mess_values), -9999.0, mess_values)
        save_prediction_raster(
            mess_values, grid_shape, transform, out_pred_dir / f"{safe_name}_mess.tif"
        )

    best_auc = max(
        (
            cv.get("auc", 0)
            for cv in cv_results.values()
            if not np.isnan(cv.get("auc", 0))
        ),
        default=0,
    )
    best_boyce = max(
        (
            cv.get("boyce", 0)
            for cv in cv_results.values()
            if cv.get("boyce") is not None and not np.isnan(cv.get("boyce", 0))
        ),
        default=0,
    )

    confidence = tier_config["confidence"]
    if best_auc < 0.5 or (np.isnan(best_auc) and best_boyce <= 0):
        confidence = "exploratory"

    response_data = generate_response_curves(
        data, env_cols, predictions, X, y, tier_config
    )

    response_path = out_pred_dir / f"{safe_name}_response.json"
    response_path.write_text(json.dumps(response_data), encoding="utf-8")

    return {
        "species": species_name,
        "cv_results": cv_results,
        "ensemble_method": "weighted_mean",
        "algorithms_used": list(predictions.keys()),
        "algorithms_excluded": [a for a in algorithms if a not in predictions],
        "n_presences": n_pres,
        "n_background": int(len(y) - y.sum()),
        "n_env_variables": len(env_cols),
        "env_variables": env_cols,
        "tier": tier_name,
        "confidence": confidence,
        "best_auc": best_auc,
        "best_boyce": best_boyce,
        "prediction_file": str(output_path),
        "response_curves": response_data,
    }
