"""Behavioral parity and unit tests for the unified SDM pipeline (`sdm/sdm_*.py`).

Verifies PyYAML config loading, tier & override resolution, CLI parsing and
cross-mode flag validation across `base` and `tuned` modes, accessible-area &
background sizing (including non-swallowed SciPy ImportError), MaxEnt grid
selection + regression guard, CV, ensemble combination, direct
`sdm_prediction.generate_predictions` base vs tuned exports, `run_sdm`
time-limit / signal-handler / override behavior, `04_run_sdm_tuned.py` 6-arg
facade defaults, `06_tune_weak_species.py` exports, `run_pipeline.py` editable
install guard, and direct CLI execution with `PYTHONPATH` unset.
"""

from __future__ import annotations

import importlib.util
import json
import os
import signal
import subprocess
import sys
import types
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from sdm import sdm_config, sdm_core, sdm_modeling, sdm_prediction


ROOT = Path(__file__).resolve().parents[1]
SDM_DIR = ROOT / "sdm"


def _load_script_module(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, SDM_DIR / filename)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _make_synthetic_dataset(n_pres: int = 35, n_bg: int = 120) -> pd.DataFrame:
    rng = np.random.default_rng(42)
    pres = pd.DataFrame(
        {
            "CHELSA_bio1": rng.normal(2950.0, 40.0, size=n_pres),
            "elevation": rng.normal(800.0, 120.0, size=n_pres),
            "presence": np.ones(n_pres, dtype=int),
            "lon": rng.uniform(-78.5, -76.5, size=n_pres),
            "lat": rng.uniform(-1.5, 0.5, size=n_pres),
        }
    )
    bg = pd.DataFrame(
        {
            "CHELSA_bio1": rng.normal(2820.0, 90.0, size=n_bg),
            "elevation": rng.normal(1900.0, 350.0, size=n_bg),
            "presence": np.zeros(n_bg, dtype=int),
            "lon": rng.uniform(-80.0, -75.0, size=n_bg),
            "lat": rng.uniform(-3.0, 2.0, size=n_bg),
        }
    )
    return pd.concat([pres, bg], ignore_index=True)


def _fake_evaluate(y_true, y_pred):
    """Lightweight deterministic AUC/TSS/Boyce evaluator without sklearn/scipy."""
    y_true = np.asarray(y_true)
    y_pred = np.asarray(y_pred, dtype=float)
    pos = y_pred[y_true == 1]
    neg = y_pred[y_true == 0]
    if len(pos) == 0 or len(neg) == 0:
        return {"auc": np.nan, "tss": np.nan, "boyce": np.nan, "threshold": 0.5}
    wins = (pos[:, None] > neg[None, :]).mean() + 0.5 * (pos[:, None] == neg[None, :]).mean()
    auc = float(wins)
    boyce = float(np.clip((auc - 0.5) * 2.0, -1.0, 1.0))
    return {"auc": auc, "tss": boyce, "boyce": boyce, "threshold": 0.5}


class _LinearScoreModel:
    """Tiny deterministic model for testing CV, prediction, and response curves."""

    def __init__(self, weights: np.ndarray, bias: float, rm: float = 1.5):
        self.weights = weights
        self.bias = bias
        self.rm = rm

    def predict(self, X: np.ndarray) -> np.ndarray:
        z = (X @ self.weights + self.bias) / max(self.rm, 0.5)
        return 1.0 / (1.0 + np.exp(-np.clip(z, -20.0, 20.0)))

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        p = self.predict(X)
        return np.column_stack([1.0 - p, p])


def _fit_fake_model(X_train, y_train, X_test=None, tier_config=None):
    pos_mean = X_train[y_train == 1].mean(axis=0)
    neg_mean = X_train[y_train == 0].mean(axis=0)
    scale = np.where(X_train.std(axis=0) > 0, X_train.std(axis=0), 1.0)
    weights = (pos_mean - neg_mean) / (scale ** 2)
    midpoint = 0.5 * (pos_mean + neg_mean)
    bias = -float(midpoint @ weights)
    rm = (tier_config or {}).get("maxent_rm", 1.5)
    model = _LinearScoreModel(weights=weights, bias=bias, rm=rm)
    if X_test is not None:
        return model, model.predict(X_test)
    return model, None


# ── Configuration, tiers, grids, overrides, and CLI parity ───────────────────


def test_config_loads_via_pyyaml_and_pins_tiers_and_grids(tmp_path):
    # Verify real PyYAML features (inline flow lists & nested mappings) rather than a subset fallback
    sample_yaml = tmp_path / "sample.yaml"
    sample_yaml.write_text(
        "study_area: {west: -90.0, east: -60.0, south: -10.0, north: 10.0}\n"
        "modelling:\n"
        "  algorithms: [maxent, random_forest]\n"
        "  accessible_area_strategy: single_hull\n"
        "  n_background_strategy: fixed\n"
        "  n_background: 5000\n",
        encoding="utf-8",
    )
    parsed = sdm_config.load_config(sample_yaml)
    assert parsed["study_area"] == {"west": -90.0, "east": -60.0, "south": -10.0, "north": 10.0}
    assert parsed["modelling"]["algorithms"] == ["maxent", "random_forest"]
    assert sdm_config.accessible_opts(parsed)["strategy"] == "single_hull"
    assert sdm_config.background_opts(parsed)["fixed_n"] == 5000

    # Real config.yaml loads cleanly with required top-level sections
    repo_cfg = sdm_config.load_config(sdm_config.CONFIG_PATH)
    for key in ("paths", "study_area", "env_data", "modelling", "species", "output"):
        assert key in repo_cfg

    # Pin exact scientific tier & ENMeval tuning grid constants
    assert sdm_config.TIERS["small"]["algorithms"] == ["maxent"]
    assert sdm_config.TIERS["small"]["maxent_rm"] == 2.0
    assert sdm_config.TIERS["small"]["maxent_features"] == ["linear", "quadratic"]
    assert sdm_config.TIERS["small"]["cv_strategy"] == "jackknife"
    assert sdm_config.TIERS["medium"]["algorithms"] == ["maxent", "random_forest", "gbm"]
    assert sdm_config.TIERS["medium"]["maxent_rm"] == 1.5
    assert sdm_config.TIERS["medium"]["maxent_features"] == ["linear", "quadratic", "hinge"]
    assert sdm_config.TIERS["large"]["confidence"] == "high"

    assert sdm_config.TUNE_RM_GRID == [1.0, 1.5, 2.0, 3.0, 4.0]
    assert sdm_config.TUNE_FC_GRID == [
        ["linear", "quadratic"],
        ["linear", "quadratic", "hinge"],
        ["linear", "quadratic", "hinge", "product"],
    ]
    assert sdm_config.FULL_RM_GRID == [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0]
    assert sdm_config.FULL_FC_GRID == [
        ["linear"],
        ["linear", "quadratic"],
        ["linear", "quadratic", "hinge"],
        ["linear", "quadratic", "hinge", "product"],
    ]


def test_tier_boundaries_and_override_application(tmp_path):
    assert sdm_config.get_tier(19) == (None, None)
    assert sdm_config.get_tier(20)[0] == "small"
    assert sdm_config.get_tier(49)[0] == "small"
    assert sdm_config.get_tier(50)[0] == "medium"
    assert sdm_config.get_tier(99)[0] == "medium"
    assert sdm_config.get_tier(100)[0] == "large"

    overrides_path = tmp_path / "species_overrides.json"
    payload = {
        "_meta": {"grid_label": "reduced"},
        "species": {
            "mechanitis_polymnia": {
                "maxent_rm": 3.0,
                "maxent_features": ["linear", "quadratic"],
                "tuned_boyce": 0.742,
            }
        },
    }
    sdm_config.save_overrides(payload, path=overrides_path)
    loaded = sdm_config.load_species_overrides(path=overrides_path)
    assert loaded == payload["species"]

    base_tier = sdm_config.TIERS["large"]
    adjusted, note = sdm_config.apply_override(base_tier, "Mechanitis polymnia", loaded)
    assert adjusted["maxent_rm"] == 3.0
    assert adjusted["maxent_features"] == ["linear", "quadratic"]
    assert base_tier["maxent_rm"] == 1.5  # original TIERS dict not mutated
    assert note == "RM=3.0 FC=linear+quadratic tuned Boyce=+0.742"

    unchanged, no_note = sdm_config.apply_override(base_tier, "Greta oto", loaded)
    assert unchanged is base_tier
    assert no_note is None


def test_cli_parsing_species_resolution_and_cross_mode_rejection(tmp_path, capsys):
    viable = ["Mechanitis polymnia", "Greta oto", "Hypothyris euclea"]
    (tmp_path / "viable_species.json").write_text(json.dumps(viable), encoding="utf-8")
    overrides = {"mechanitis_polymnia": {"maxent_rm": 2.5}}

    # Base mode defaults & presets
    args_base = sdm_config.parse_sdm_args([], default_mode="base")
    assert args_base.mode == "base"
    assert sdm_config.resolve_species_list(args_base, overrides, occ_dir=tmp_path) == (viable, 0)

    args_poc = sdm_config.parse_sdm_args(["--poc"], default_mode="base")
    sp_poc, _ = sdm_config.resolve_species_list(args_poc, overrides, occ_dir=tmp_path)
    assert sp_poc == sdm_config.config["species"]["proof_of_concept"]

    args_pilot = sdm_config.parse_sdm_args(["--pilot"], default_mode="base")
    sp_pilot, _ = sdm_config.resolve_species_list(args_pilot, overrides, occ_dir=tmp_path)
    assert sp_pilot == sdm_config.PILOT_SPECIES

    args_tuned_only = sdm_config.parse_sdm_args(["--tuned-only"], default_mode="base")
    sp_to, _ = sdm_config.resolve_species_list(args_tuned_only, overrides, occ_dir=tmp_path)
    assert sp_to == ["Mechanitis polymnia"]

    with pytest.raises(ValueError, match="--tuned-only"):
        sdm_config.resolve_species_list(args_tuned_only, {}, occ_dir=tmp_path)

    # Tuned mode valid flags & --mode switching
    args_tuned = sdm_config.parse_sdm_args(
        ["--resume", "--max-species", "1", "--full-grid", "--no-tune", "--dry-run"],
        default_mode="tuned",
    )
    assert args_tuned.mode == "tuned"
    sp_tuned, skipped = sdm_config.resolve_species_list(args_tuned, overrides, occ_dir=tmp_path)
    assert skipped == 1
    assert sp_tuned == ["Greta oto"]

    args_switched = sdm_config.parse_sdm_args(
        ["--mode", "tuned", "--no-tune", "--species", "Greta oto"], default_mode="base"
    )
    assert args_switched.mode == "tuned"
    assert sdm_config.resolve_species_list(args_switched, overrides, occ_dir=tmp_path) == (["Greta oto"], 0)

    # Reject base-only flags in tuned mode (both via default_mode="tuned" and --mode tuned)
    for bad_flag in ("--poc", "--pilot", "--tuned-only"):
        with pytest.raises(SystemExit) as exc:
            sdm_config.parse_sdm_args([bad_flag], default_mode="tuned")
        assert exc.value.code == 2
        assert bad_flag in capsys.readouterr().err

        with pytest.raises(SystemExit) as exc2:
            sdm_config.parse_sdm_args(["--mode", "tuned", bad_flag], default_mode="base")
        assert exc2.value.code == 2
        assert bad_flag in capsys.readouterr().err

    # Reject tuned-only flags in base mode (both via default_mode="base" and --mode base)
    for bad_flag in ("--no-tune", "--full-grid", "--resume"):
        with pytest.raises(SystemExit) as exc:
            sdm_config.parse_sdm_args([bad_flag], default_mode="base")
        assert exc.value.code == 2
        assert bad_flag in capsys.readouterr().err

        with pytest.raises(SystemExit) as exc2:
            sdm_config.parse_sdm_args(["--mode", "base", bad_flag], default_mode="tuned")
        assert exc2.value.code == 2
        assert bad_flag in capsys.readouterr().err


# ── Accessible area, SciPy ImportError propagation, background sizing ────────


def test_accessible_area_hull_propagates_scipy_import_error_and_sizes_background(monkeypatch):
    coords = np.array([[-78.0, -1.0], [-77.0, 0.0], [-76.0, -0.5], [-77.0, -0.5]])
    study = {"west": -120.0, "east": -30.0, "south": -40.0, "north": 25.0}

    # 1. Missing scipy MUST raise ImportError rather than silently changing the accessible area
    monkeypatch.setitem(sys.modules, "scipy", None)
    monkeypatch.setitem(sys.modules, "scipy.spatial", None)
    with pytest.raises(ImportError):
        sdm_modeling.compute_accessible_area(coords, buffer_deg=3.0, study_area=study)
    with pytest.raises(ImportError):
        sdm_modeling.compute_accessible_area_v2(
            coords,
            {"strategy": "single_hull", "buffer_strategy": "fixed", "buffer_fixed_km": 333.0},
            study_area=study,
        )

    # 2. Fewer than 3 unique points uses buffered centroid without touching SciPy
    two_pts = np.array([[-78.0, -1.0], [-76.0, 1.0]])
    ext_two, poly_two = sdm_modeling.compute_accessible_area_v2(
        two_pts,
        {"strategy": "single_hull", "buffer_strategy": "fixed", "buffer_fixed_km": 222.0},
        study_area=study,
    )
    assert poly_two is None
    assert ext_two == pytest.approx({"west": -79.0, "east": -75.0, "south": -2.0, "north": 2.0})

    # 3. With ConvexHull available, hull vertices (not degenerate fallback) define the extent
    class _FakeQhullError(Exception):
        pass

    hull_calls = []

    class _FakeConvexHull:
        def __init__(self, pts):
            hull_calls.append(len(pts))
            # Pick outer corners (indices 0, 1, 2) and exclude interior point 3
            self.vertices = np.array([0, 1, 2])

    fake_spatial = types.ModuleType("scipy.spatial")
    fake_spatial.ConvexHull = _FakeConvexHull
    fake_spatial.QhullError = _FakeQhullError
    fake_scipy = types.ModuleType("scipy")
    fake_scipy.spatial = fake_spatial
    monkeypatch.setitem(sys.modules, "scipy", fake_scipy)
    monkeypatch.setitem(sys.modules, "scipy.spatial", fake_spatial)

    legacy = sdm_modeling.compute_accessible_area(coords, buffer_deg=3.0, study_area=study)
    extent, poly = sdm_modeling.compute_accessible_area_v2(
        coords,
        {"strategy": "single_hull", "buffer_strategy": "fixed", "buffer_fixed_km": 333.0},
        study_area=study,
    )
    assert len(hull_calls) == 2
    assert poly is None
    assert extent == pytest.approx(legacy)

    assert sdm_modeling.compute_n_background(None, extent, {"strategy": "fixed", "fixed_n": 7500}) == 7500
    n_small = sdm_modeling.compute_n_background(
        None,
        {"west": -78.0, "east": -77.5, "south": -0.5, "north": 0.0},
        {"strategy": "density_based", "density_per_km2": 0.0005, "floor": 2000, "ceiling": 15000},
    )
    n_huge = sdm_modeling.compute_n_background(
        None,
        study,
        {"strategy": "density_based", "density_per_km2": 0.005, "floor": 2000, "ceiling": 15000},
    )
    assert n_small == 2000
    assert n_huge == 15000


def test_tuning_grid_selection_tiebreak_and_regression_guard():
    rm_reduced, fc_reduced, _ = sdm_config.select_tuning_grid(full_grid=False)
    rm_full, fc_full, _ = sdm_config.select_tuning_grid(full_grid=True)
    assert len(rm_reduced) * len(fc_reduced) == 15
    assert len(rm_full) * len(fc_full) == 32

    grid_results = [
        {"rm": 1.0, "features": ["linear", "quadratic", "hinge"], "boyce": 0.805, "auc": 0.90, "complexity": 7},
        {"rm": 2.0, "features": ["linear", "quadratic"], "boyce": 0.798, "auc": 0.89, "complexity": 3},
        {"rm": 1.5, "features": ["linear", "quadratic"], "boyce": 0.796, "auc": 0.88, "complexity": 3},
        {"rm": 3.0, "features": ["linear"], "boyce": 0.750, "auc": 0.85, "complexity": 1},
    ]
    best_rm, best_fc, best_boyce = sdm_modeling.select_best_tuning_cell(grid_results)
    assert best_rm == 1.5
    assert best_fc == ["linear", "quadratic"]
    assert best_boyce == pytest.approx(0.796)

    tier_cfg = dict(sdm_config.TIERS["medium"])
    reverted_cfg, used = sdm_modeling.apply_regression_guard(
        best_rm=1.5,
        best_features=["linear", "quadratic"],
        best_boyce=0.60,
        baseline_boyce=0.65,
        tier_config=tier_cfg,
    )
    assert used is False
    assert reverted_cfg["maxent_features"] == ["linear", "quadratic", "hinge"]

    accepted_cfg, used_ok = sdm_modeling.apply_regression_guard(
        best_rm=3.0,
        best_features=["linear", "quadratic"],
        best_boyce=0.72,
        baseline_boyce=0.65,
        tier_config=tier_cfg,
    )
    assert used_ok is True
    assert accepted_cfg["maxent_rm"] == 3.0
    assert accepted_cfg["maxent_features"] == ["linear", "quadratic"]


def test_cross_validation_tuning_and_ensemble_determinism(monkeypatch):
    data = _make_synthetic_dataset(n_pres=24, n_bg=80)
    env_cols = ["CHELSA_bio1", "elevation"]
    monkeypatch.setitem(sdm_modeling.ALGORITHM_MAP, "maxent", _fit_fake_model)

    jk = sdm_modeling.jackknife_cv(
        data, env_cols, "maxent", sdm_config.TIERS["small"], evaluate_fn=_fake_evaluate
    )
    assert jk["cv_method"] == "jackknife"
    assert jk["auc"] > 0.85
    assert 0.0 <= jk["omission_10p"] <= 0.2

    def fake_split(coords, n_folds=5):
        n = len(coords)
        idx = np.arange(n)
        return [(idx[::2], idx[1::2]), (idx[1::2], idx[::2])]

    sb = sdm_modeling.spatial_block_cv_model(
        data,
        env_cols,
        "maxent",
        sdm_config.TIERS["medium"],
        evaluate_fn=_fake_evaluate,
        cv_split_fn=fake_split,
    )
    assert sb["cv_method"] == "spatial_block"
    assert sb["auc"] > 0.85

    seen_cells = []

    def fake_cv(_data, _env_cols, algo_name, cell_cfg):
        assert algo_name == "maxent"
        seen_cells.append((cell_cfg["maxent_rm"], tuple(cell_cfg["maxent_features"])))
        score = 0.82 if cell_cfg["maxent_rm"] == 2.0 else 0.70
        return {"auc": 0.90, "boyce": score, "tss": score, "cv_method": "spatial_block"}

    best_rm, best_fc, best_boyce, grid = sdm_modeling.tune_maxent_params(
        data,
        env_cols,
        sdm_config.TIERS["medium"],
        rm_grid=[1.0, 2.0],
        fc_grid=[["linear", "quadratic"], ["linear", "quadratic", "hinge"]],
        cv_fn=fake_cv,
    )
    assert len(seen_cells) == 4
    assert len(grid) == 4
    assert best_rm == 2.0
    assert best_fc == ["linear", "quadratic"]
    assert best_boyce == pytest.approx(0.82)

    preds = {"maxent": np.array([0.8, 0.2]), "random_forest": np.array([0.4, 0.6])}
    cv_res = {"maxent": {"auc": 0.9}, "random_forest": {"auc": 0.7}}
    weights = sdm_prediction.compute_ensemble_weights(preds, cv_res)
    assert weights == pytest.approx([2 / 3, 1 / 3])
    ensemble = sdm_prediction.combine_ensemble_predictions(preds, cv_res)
    assert ensemble == pytest.approx([0.8 * (2 / 3) + 0.4 * (1 / 3), 0.2 * (2 / 3) + 0.6 * (1 / 3)])


# ── Direct generate_predictions tests (base vs tuned grids & exports) ────────


def test_generate_predictions_base_vs_tuned_grids_and_sidecar_exports(tmp_path, monkeypatch):
    data = _make_synthetic_dataset(n_pres=24, n_bg=60)
    env_cols = ["CHELSA_bio1", "elevation"]
    accessible_extent = {"west": -79.0, "east": -76.0, "south": -2.0, "north": 1.0}
    fake_polygon = {"type": "Polygon", "coords": [[-79, -2], [-76, 1]]}

    grid_extents_requested = []
    saved_rasters = []
    saved_polygons = []
    saved_models = []

    fake_spatial = types.ModuleType("sdm.utils.spatial")

    def fake_create_grid(extent, resolution):
        grid_extents_requested.append(dict(extent))
        grid_gdf = pd.DataFrame({"lon": [-78.0, -77.5, -77.0, -76.5], "lat": [-1.0, -0.5, 0.0, 0.5]})
        return grid_gdf, (2, 2), ("transform", extent), np.array([-78.0, -76.5]), np.array([-1.0, 0.5])

    def fake_extract(_rasters, grid_gdf):
        n = len(grid_gdf)
        return pd.DataFrame(
            {"CHELSA_bio1": np.linspace(2850.0, 2960.0, n), "elevation": np.linspace(1800.0, 750.0, n)}
        )

    def fake_save_raster(values, shape, transform, output_path):
        saved_rasters.append(Path(output_path).name)
        Path(output_path).write_bytes(f"{shape}:{len(values)}".encode("utf-8"))

    def fake_compute_mess(_training_env, X_grid):
        return np.zeros(len(X_grid), dtype=float)

    fake_spatial.create_prediction_grid = fake_create_grid
    fake_spatial.extract_values_at_points = fake_extract
    fake_spatial.save_prediction_raster = fake_save_raster
    fake_spatial.compute_mess = fake_compute_mess

    fake_gpd = types.ModuleType("geopandas")

    class _FakeGeoDataFrame:
        def __init__(self, data_dict, geometry=None, crs=None):
            self.data_dict = data_dict
            self.geometry = geometry
            self.crs = crs

        def to_file(self, path, driver="GeoJSON"):
            saved_polygons.append((Path(path).name, driver, self.crs))
            Path(path).write_text(json.dumps({"species": self.data_dict["species"]}), encoding="utf-8")

    fake_gpd.GeoDataFrame = _FakeGeoDataFrame

    fake_joblib = types.ModuleType("joblib")

    def fake_dump(payload, path):
        saved_models.append((Path(path).name, payload["algorithm"], payload["species"]))
        Path(path).write_bytes(b"joblib-stub")

    fake_joblib.dump = fake_dump

    monkeypatch.setitem(sys.modules, "sdm.utils.spatial", fake_spatial)
    monkeypatch.setitem(sys.modules, "geopandas", fake_gpd)
    monkeypatch.setitem(sys.modules, "joblib", fake_joblib)
    monkeypatch.setitem(sdm_modeling.ALGORITHM_MAP, "maxent", _fit_fake_model)
    monkeypatch.setattr(sdm_prediction, "compute_accessible_area_v2", lambda _c, _o: (accessible_extent, fake_polygon))
    monkeypatch.setattr(sdm_prediction, "apply_land_mask", lambda _g, preds: preds)
    monkeypatch.setattr(
        sdm_prediction,
        "cross_validate",
        lambda *_a, **_k: {"auc": 0.92, "boyce": 0.81, "tss": 0.78, "cv_method": "jackknife"},
    )
    sdm_prediction._PREDICTION_GRID_CACHE.clear()

    tier_cfg = dict(sdm_config.TIERS["small"])  # maxent only

    # 1. BASE mode: uses accessible_extent, writes rasters + response JSON, NO geojson or joblib
    base_pred_dir = tmp_path / "base_pred"
    base_model_dir = tmp_path / "base_models"
    res_base = sdm_prediction.generate_predictions(
        data,
        env_cols,
        [Path("CHELSA_bio1.tif")],
        "Oleria fumata",
        "small",
        tier_cfg,
        full_neotropics=False,
        save_models=False,
        save_accessible_polygon=False,
        pred_dir=base_pred_dir,
        model_dir=base_model_dir,
    )
    assert res_base is not None
    assert grid_extents_requested == [accessible_extent]
    assert (base_pred_dir / "oleria_fumata_ensemble.tif").exists()
    assert (base_pred_dir / "oleria_fumata_maxent.tif").exists()
    assert (base_pred_dir / "oleria_fumata_mess.tif").exists()
    assert (base_pred_dir / "oleria_fumata_response.json").exists()
    assert not (base_pred_dir / "oleria_fumata_accessible.geojson").exists()
    assert saved_polygons == []
    assert saved_models == []

    # 2. TUNED mode: uses full-Neotropics cached grid, writes geojson + joblib models
    tuned_pred_dir = tmp_path / "tuned_pred"
    tuned_model_dir = tmp_path / "tuned_models"
    res_tuned_1 = sdm_prediction.generate_predictions(
        data,
        env_cols,
        [Path("CHELSA_bio1.tif")],
        "Oleria fumata",
        "small",
        tier_cfg,
        full_neotropics=True,
        save_models=True,
        save_accessible_polygon=True,
        pred_dir=tuned_pred_dir,
        model_dir=tuned_model_dir,
    )
    res_tuned_2 = sdm_prediction.generate_predictions(
        data,
        env_cols,
        [Path("CHELSA_bio1.tif")],
        "Greta oto",
        "small",
        tier_cfg,
        full_neotropics=True,
        save_models=True,
        save_accessible_polygon=True,
        pred_dir=tuned_pred_dir,
        model_dir=tuned_model_dir,
    )
    assert res_tuned_1 is not None and res_tuned_2 is not None
    # Full-Neotropics grid created ONCE and reused across both tuned species
    assert grid_extents_requested == [accessible_extent, sdm_config.config["study_area"]]
    assert (tuned_pred_dir / "oleria_fumata_accessible.geojson").exists()
    assert (tuned_pred_dir / "greta_oto_accessible.geojson").exists()
    assert (tuned_model_dir / "oleria_fumata_maxent.joblib").exists()
    assert (tuned_model_dir / "greta_oto_maxent.joblib").exists()
    assert [m[0] for m in saved_models] == ["oleria_fumata_maxent.joblib", "greta_oto_maxent.joblib"]
    sdm_prediction._PREDICTION_GRID_CACHE.clear()


# ── End-to-end run_sdm parity, overrides, time-limit, and signal restoration ─


def test_run_sdm_base_and_tuned_modes_parity_overrides_time_limit_and_signals(tmp_path, monkeypatch):
    occ_dir = tmp_path / "occurrences"
    pred_dir = tmp_path / "predictions"
    model_dir = tmp_path / "models"
    overrides_path = tmp_path / "species_overrides.json"
    occ_dir.mkdir()
    pred_dir.mkdir()

    summary_path = pred_dir / "sdm_results_summary.json"
    summary_path.write_text(
        json.dumps([{"species": "Existing species", "best_auc": 0.88}]),
        encoding="utf-8",
    )

    synthetic_df = _make_synthetic_dataset(n_pres=55, n_bg=100)
    fake_species_gdf = synthetic_df[synthetic_df["presence"] == 1].reset_index(drop=True)

    monkeypatch.setattr(sdm_core, "get_env_rasters", lambda: [Path("CHELSA_bio1.tif")])
    monkeypatch.setattr(sdm_core, "load_all_occurrences", lambda occ_dir=None: None)
    monkeypatch.setattr(sdm_core, "load_species_data", lambda name, occ_dir=None: fake_species_gdf)
    monkeypatch.setattr(
        sdm_core,
        "prepare_training_data",
        lambda *_args, **_kwargs: (synthetic_df, ["CHELSA_bio1", "elevation"], {}),
    )
    monkeypatch.setattr(
        sdm_core,
        "tune_maxent_params",
        lambda *_args, **_kwargs: (
            2.5,
            ["linear", "quadratic"],
            0.84,
            [{"rm": 2.5, "features": ["linear", "quadratic"], "boyce": 0.84, "auc": 0.91}],
        ),
    )
    monkeypatch.setattr(
        sdm_core,
        "cross_validate",
        lambda *_args, **_kwargs: {"auc": 0.86, "boyce": 0.72, "tss": 0.70, "cv_method": "spatial_block"},
    )

    captured_calls = []

    def fake_generate_predictions(
        data, env_cols, env_rasters, species_name, tier_name, tier_config, **kwargs
    ):
        captured_calls.append({"species": species_name, "tier_config": dict(tier_config), **kwargs})
        return {
            "species": species_name,
            "algorithms_used": ["maxent"],
            "n_presences": int(data["presence"].sum()),
            "tier": tier_name,
            "best_auc": 0.91,
            "best_boyce": 0.84,
            "confidence": tier_config["confidence"],
        }

    monkeypatch.setattr(sdm_core, "generate_predictions", fake_generate_predictions)

    # 1. BASE mode (no overrides yet): uses tier default RM=1.5 and base export flags
    assert (
        sdm_core.run_sdm(
            mode="base",
            argv=["--species", "Mechanitis polymnia"],
            pred_dir=pred_dir,
            model_dir=model_dir,
            occ_dir=occ_dir,
            overrides_path=overrides_path,
        )
        == 0
    )
    assert captured_calls[-1]["full_neotropics"] is False
    assert captured_calls[-1]["save_models"] is False
    assert captured_calls[-1]["save_accessible_polygon"] is False
    assert captured_calls[-1]["tier_config"]["maxent_rm"] == 1.5
    assert not overrides_path.exists()

    # 2. TUNED mode: tunes, writes species_overrides.json, uses tuned flags, restores signal handlers
    prior_sigterm = signal.getsignal(signal.SIGTERM)
    prior_sigint = signal.getsignal(signal.SIGINT)
    assert (
        sdm_core.run_sdm(
            mode="tuned",
            argv=["--species", "Mechanitis polymnia"],
            pred_dir=pred_dir,
            model_dir=model_dir,
            occ_dir=occ_dir,
            overrides_path=overrides_path,
        )
        == 0
    )
    assert signal.getsignal(signal.SIGTERM) == prior_sigterm
    assert signal.getsignal(signal.SIGINT) == prior_sigint
    assert captured_calls[-1]["full_neotropics"] is True
    assert captured_calls[-1]["save_models"] is True
    assert captured_calls[-1]["save_accessible_polygon"] is True
    assert captured_calls[-1]["tier_config"]["maxent_rm"] == 2.5

    saved_overrides = json.loads(overrides_path.read_text(encoding="utf-8"))
    assert saved_overrides["species"]["mechanitis_polymnia"]["maxent_rm"] == 2.5
    merged = json.loads(summary_path.read_text(encoding="utf-8"))
    assert [r["species"] for r in merged] == ["Existing species", "Mechanitis polymnia"]

    # 3. BASE mode WITH existing species_overrides.json MUST apply saved override (catches override regression)
    assert (
        sdm_core.run_sdm(
            mode="base",
            argv=["--species", "Mechanitis polymnia"],
            pred_dir=pred_dir,
            model_dir=model_dir,
            occ_dir=occ_dir,
            overrides_path=overrides_path,
        )
        == 0
    )
    assert captured_calls[-1]["tier_config"]["maxent_rm"] == 2.5
    assert captured_calls[-1]["tier_config"]["maxent_features"] == ["linear", "quadratic"]
    assert captured_calls[-1]["full_neotropics"] is False

    # 4. TUNED mode with --no-tune applies saved override without invoking tune_maxent_params
    def _fail_if_tuned(*_args, **_kwargs):
        raise AssertionError("tune_maxent_params should not run under --no-tune")

    monkeypatch.setattr(sdm_core, "tune_maxent_params", _fail_if_tuned)
    assert (
        sdm_core.run_sdm(
            mode="tuned",
            argv=["--species", "Mechanitis polymnia", "--no-tune"],
            pred_dir=pred_dir,
            model_dir=model_dir,
            occ_dir=occ_dir,
            overrides_path=overrides_path,
        )
        == 0
    )
    assert captured_calls[-1]["tier_config"]["maxent_rm"] == 2.5

    # 5. TUNED mode skips species when both ensemble + accessible polygon outputs exist
    count_before_skip = len(captured_calls)
    (pred_dir / "mechanitis_polymnia_ensemble.tif").write_bytes(b"fake")
    (pred_dir / "mechanitis_polymnia_accessible.geojson").write_text("{}", encoding="utf-8")
    assert (
        sdm_core.run_sdm(
            mode="tuned",
            argv=["--species", "Mechanitis polymnia", "--no-tune"],
            pred_dir=pred_dir,
            model_dir=model_dir,
            occ_dir=occ_dir,
            overrides_path=overrides_path,
        )
        == 0
    )
    assert len(captured_calls) == count_before_skip

    # 6. --time-limit stops after first species once elapsed wall time exceeds limit
    clock_values = iter([100.0, 100.0, 100.0, 120.0, 125.0, 125.0])
    monkeypatch.setattr(sdm_core.time, "time", lambda: next(clock_values, 125.0))
    count_before_limit = len(captured_calls)
    assert (
        sdm_core.run_sdm(
            mode="tuned",
            argv=["--species", "Greta oto", "Hypothyris euclea", "--no-tune", "--time-limit", "10"],
            pred_dir=pred_dir,
            model_dir=model_dir,
            occ_dir=occ_dir,
            overrides_path=overrides_path,
        )
        == 0
    )
    assert len(captured_calls) == count_before_limit + 1
    assert captured_calls[-1]["species"] == "Greta oto"

    # 7. Signal stop-flag exits after completing the current species and restores handlers
    monkeypatch.setattr(sdm_core.time, "time", lambda: 200.0)
    count_before_stop = len(captured_calls)

    def fake_gen_triggers_sigterm(
        data, env_cols, env_rasters, species_name, tier_name, tier_config, **kwargs
    ):
        sdm_core._handle_signal(signal.SIGTERM, None)
        return fake_generate_predictions(
            data, env_cols, env_rasters, species_name, tier_name, tier_config, **kwargs
        )

    monkeypatch.setattr(sdm_core, "generate_predictions", fake_gen_triggers_sigterm)
    assert (
        sdm_core.run_sdm(
            mode="tuned",
            argv=["--species", "Greta oto", "Hypothyris euclea", "--no-tune"],
            pred_dir=pred_dir,
            model_dir=model_dir,
            occ_dir=occ_dir,
            overrides_path=overrides_path,
        )
        == 0
    )
    assert len(captured_calls) == count_before_stop + 1
    assert captured_calls[-1]["species"] == "Greta oto"
    assert sdm_core._stop_requested is False
    assert signal.getsignal(signal.SIGTERM) == prior_sigterm


# ── Facade defaults, 06_tune_weak_species exports, pipeline guard, CLI smoke ─


def test_facades_tuned_six_arg_defaults_pipeline_guard_and_direct_cli(tmp_path, monkeypatch):
    base_mod = _load_script_module("sdm_v4_test", "04_run_sdm.py")
    tuned_mod = _load_script_module("sdm_v4_tuned_test", "04_run_sdm_tuned.py")
    runner_mod = _load_script_module("sdm_run_pipeline_test", "run_pipeline.py")

    # Exact symbols imported by sdm/06_tune_weak_species.py
    for attr in (
        "config",
        "TIERS",
        "OCC_DIR",
        "PRED_DIR",
        "load_species_data",
        "get_tier",
        "prepare_training_data",
        "cross_validate",
        "get_env_rasters",
        "load_all_occurrences",
        "create_bias_raster",
    ):
        assert hasattr(base_mod, attr), f"04_run_sdm.py missing {attr}"

    assert tuned_mod.TIERS is base_mod.TIERS
    assert tuned_mod.config is base_mod.config
    assert tuned_mod.run_sdm is base_mod.run_sdm

    # Astra F4: 6-positional-argument call on tuned facade binds tuned defaults
    recorded = {}

    def _recording_generate(*args, **kwargs):
        recorded["args"] = args
        recorded["kwargs"] = kwargs
        return {"ok": True}

    monkeypatch.setattr(tuned_mod, "_generate_predictions", _recording_generate)
    out = tuned_mod.generate_predictions(
        "df", ["CHELSA_bio1"], ["r.tif"], "Greta oto", "small", sdm_config.TIERS["small"]
    )
    assert out == {"ok": True}
    assert recorded["kwargs"] == {
        "full_neotropics": True,
        "save_models": True,
        "save_accessible_polygon": True,
    }

    # Dry-run works through both facades without installing geospatial libs or touching signals
    assert tuned_mod.main(["--species", "Mechanitis polymnia", "--dry-run"]) == 0
    assert base_mod.main(["--species", "Mechanitis polymnia", "--dry-run"]) == 0

    # run_pipeline.py early editable-install guard passes for editable venv and fails cleanly when absent
    runner_mod.verify_editable_install(Path(sys.executable))
    with pytest.raises(RuntimeError, match="pip install --no-deps -e \\."):
        runner_mod.verify_editable_install(tmp_path / "missing_python")

    # Direct CLI smoke check with PYTHONPATH unset (proves editable install works outside pytest)
    clean_env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    for script in ("scripts/taxonomic_curation.py", "sdm/04_run_sdm.py", "sdm/04_run_sdm_tuned.py"):
        res = subprocess.run(
            [sys.executable, str(ROOT / script), "--help"],
            cwd=str(ROOT),
            env=clean_env,
            capture_output=True,
            text=True,
        )
        assert res.returncode == 0, f"{script} --help failed without PYTHONPATH: {res.stderr}"
