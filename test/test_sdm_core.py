"""Behavioral parity and unit tests for the unified SDM pipeline (`sdm/sdm_*.py`).

Verifies configuration loading, tier & override resolution, CLI parsing across
`base` and `tuned` modes, accessible-area & background sizing, MaxEnt grid
selection + regression guard, cross-validation, ensemble combination, summary
merging, and `04_run_sdm.py` / `04_run_sdm_tuned.py` entrypoint compatibility
(including `06_tune_weak_species.py` `importlib` exports).
"""

from __future__ import annotations

import importlib.util
import json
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
    """Tiny deterministic model for testing CV and response curves."""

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


# ── Configuration, tiers, overrides, and CLI parity ──────────────────────────


def test_config_loads_expected_sections_and_options():
    cfg = sdm_config.load_config(sdm_config.CONFIG_PATH)
    assert cfg["study_area"] == {"west": -120.0, "east": -30.0, "south": -40.0, "north": 25.0}
    assert cfg["modelling"]["min_records"] == 20
    assert cfg["modelling"]["algorithms"] == ["maxent", "random_forest", "gbm"]
    assert cfg["modelling"]["use_bias_raster"] is True
    assert "Mechanitis polymnia" in cfg["species"]["proof_of_concept"]

    acc = sdm_config.accessible_opts(cfg)
    bg = sdm_config.background_opts(cfg)
    assert acc["strategy"] == "dbscan_clusters"
    assert acc["buffer_strategy"] == "range_scaled"
    assert bg["strategy"] == "density_based"
    assert bg["floor"] == 2000 and bg["ceiling"] == 15000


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


def test_cli_parsing_and_species_resolution_base_vs_tuned(tmp_path):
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

    # Tuned mode: --resume skips overrides, --max-species caps list, --mode switches cleanly
    args_tuned = sdm_config.parse_sdm_args(
        ["--resume", "--max-species", "1", "--full-grid", "--no-tune", "--dry-run"],
        default_mode="tuned",
    )
    assert args_tuned.mode == "tuned"
    assert args_tuned.full_grid is True
    assert args_tuned.no_tune is True
    sp_tuned, skipped = sdm_config.resolve_species_list(args_tuned, overrides, occ_dir=tmp_path)
    assert skipped == 1
    assert sp_tuned == ["Greta oto"]

    args_switched = sdm_config.parse_sdm_args(["--mode", "tuned", "--species", "Greta oto"], default_mode="base")
    assert args_switched.mode == "tuned"
    assert sdm_config.resolve_species_list(args_switched, overrides, occ_dir=tmp_path) == (["Greta oto"], 0)


# ── Accessible area, background sizing, tuning, CV, ensemble, summary ────────


def test_accessible_area_single_hull_and_background_sizing():
    coords = np.array([[-78.0, -1.0], [-77.0, 0.0], [-76.0, -0.5], [-77.5, 0.5]])
    study = {"west": -120.0, "east": -30.0, "south": -40.0, "north": 25.0}

    legacy = sdm_modeling.compute_accessible_area(coords, buffer_deg=3.0, study_area=study)
    extent, poly = sdm_modeling.compute_accessible_area_v2(
        coords,
        {"strategy": "single_hull", "buffer_strategy": "fixed", "buffer_fixed_km": 333.0},
        study_area=study,
    )
    assert poly is None
    assert extent == pytest.approx(legacy)

    assert sdm_modeling.compute_n_background(None, extent, {"strategy": "fixed", "fixed_n": 7500}) == 7500

    # Density-based respects floor and ceiling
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

    # Within BOYCE_TIE_EPSILON (0.01), simpler FC (lower complexity) wins, then lower RM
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

    # Regression guard: reverts when tuned < baseline - 0.01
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

    # Accepts when tuned >= baseline - 0.01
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

    # Jackknife CV
    jk = sdm_modeling.jackknife_cv(
        data, env_cols, "maxent", sdm_config.TIERS["small"], evaluate_fn=_fake_evaluate
    )
    assert jk["cv_method"] == "jackknife"
    assert jk["auc"] > 0.85
    assert 0.0 <= jk["omission_10p"] <= 0.2

    # Spatial block CV with deterministic 2-fold split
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

    # Tuning calls cv_fn across exact rm x fc grid and picks deterministic best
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
    assert best_fc == ["linear", "quadratic"]  # simplicity tiebreak over LQH
    assert best_boyce == pytest.approx(0.82)

    # Ensemble AUC-weighted mean
    preds = {
        "maxent": np.array([0.8, 0.2]),
        "random_forest": np.array([0.4, 0.6]),
    }
    cv_res = {"maxent": {"auc": 0.9}, "random_forest": {"auc": 0.7}}
    weights = sdm_prediction.compute_ensemble_weights(preds, cv_res)
    assert weights == pytest.approx([2 / 3, 1 / 3])
    ensemble = sdm_prediction.combine_ensemble_predictions(preds, cv_res)
    assert ensemble == pytest.approx([0.8 * (2 / 3) + 0.4 * (1 / 3), 0.2 * (2 / 3) + 0.6 * (1 / 3)])


# ── End-to-end base vs tuned parity & entrypoint facade tests ────────────────


def test_run_sdm_base_and_tuned_modes_parity_and_summary_merge(tmp_path, monkeypatch):
    occ_dir = tmp_path / "occurrences"
    pred_dir = tmp_path / "predictions"
    model_dir = tmp_path / "models"
    overrides_path = tmp_path / "species_overrides.json"
    occ_dir.mkdir()

    # Pre-seed summary with an unrelated species to verify merge preservation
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
    monkeypatch.setattr(
        sdm_core, "load_species_data", lambda name, occ_dir=None: fake_species_gdf
    )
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

    # 1. Run BASE mode
    rc_base = sdm_core.run_sdm(
        mode="base",
        argv=["--species", "Mechanitis polymnia"],
        pred_dir=pred_dir,
        model_dir=model_dir,
        occ_dir=occ_dir,
        overrides_path=overrides_path,
    )
    assert rc_base == 0
    assert len(captured_calls) == 1
    base_call = captured_calls[0]
    assert base_call["full_neotropics"] is False
    assert base_call["save_models"] is False
    assert base_call["save_accessible_polygon"] is False
    assert base_call["tier_config"]["maxent_rm"] == 1.5  # tier default (no override yet)
    assert not overrides_path.exists()

    # 2. Run TUNED mode (same species): tunes, saves override, uses full Neotropics + saves models
    rc_tuned = sdm_core.run_sdm(
        mode="tuned",
        argv=["--species", "Mechanitis polymnia"],
        pred_dir=pred_dir,
        model_dir=model_dir,
        occ_dir=occ_dir,
        overrides_path=overrides_path,
    )
    assert rc_tuned == 0
    assert len(captured_calls) == 2
    tuned_call = captured_calls[1]
    assert tuned_call["full_neotropics"] is True
    assert tuned_call["save_models"] is True
    assert tuned_call["save_accessible_polygon"] is True
    assert tuned_call["tier_config"]["maxent_rm"] == 2.5
    assert tuned_call["tier_config"]["maxent_features"] == ["linear", "quadratic"]

    saved_overrides = json.loads(overrides_path.read_text(encoding="utf-8"))
    assert saved_overrides["species"]["mechanitis_polymnia"]["maxent_rm"] == 2.5
    assert saved_overrides["species"]["mechanitis_polymnia"]["tuned_boyce"] == pytest.approx(0.84)

    # Summary preserves unrelated species and updates processed species without duplicates
    merged = json.loads(summary_path.read_text(encoding="utf-8"))
    assert [r["species"] for r in merged] == ["Existing species", "Mechanitis polymnia"]

    # 3. Run TUNED mode with --no-tune: applies saved override without re-running grid search
    def _fail_if_tuned(*_args, **_kwargs):
        raise AssertionError("tune_maxent_params should not run under --no-tune")

    monkeypatch.setattr(sdm_core, "tune_maxent_params", _fail_if_tuned)
    rc_no_tune = sdm_core.run_sdm(
        mode="tuned",
        argv=["--species", "Mechanitis polymnia", "--no-tune"],
        pred_dir=pred_dir,
        model_dir=model_dir,
        occ_dir=occ_dir,
        overrides_path=overrides_path,
    )
    assert rc_no_tune == 0
    assert len(captured_calls) == 3
    assert captured_calls[2]["tier_config"]["maxent_rm"] == 2.5

    # 4. Run TUNED mode when ensemble + accessible polygon outputs already exist -> skipped
    (pred_dir / "mechanitis_polymnia_ensemble.tif").write_bytes(b"fake")
    (pred_dir / "mechanitis_polymnia_accessible.geojson").write_text("{}", encoding="utf-8")
    rc_skip = sdm_core.run_sdm(
        mode="tuned",
        argv=["--species", "Mechanitis polymnia", "--no-tune"],
        pred_dir=pred_dir,
        model_dir=model_dir,
        occ_dir=occ_dir,
        overrides_path=overrides_path,
    )
    assert rc_skip == 0
    assert len(captured_calls) == 3  # no new prediction generated


def test_thin_cli_wrappers_preserve_06_tune_weak_species_exports(tmp_path):
    base_mod = _load_script_module("sdm_v4_test", "04_run_sdm.py")
    tuned_mod = _load_script_module("sdm_v4_tuned_test", "04_run_sdm_tuned.py")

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

    # Tuned wrapper exposes tuning grids & helpers and shares the exact same core objects
    assert tuned_mod.TIERS is base_mod.TIERS
    assert tuned_mod.config is base_mod.config
    assert tuned_mod.run_sdm is base_mod.run_sdm
    assert tuned_mod.TUNE_RM_GRID == sdm_config.TUNE_RM_GRID
    assert tuned_mod.FULL_FC_GRID == sdm_config.FULL_FC_GRID

    # Dry-run works cleanly through the tuned wrapper with zero geospatial deps
    assert tuned_mod.main(["--species", "Mechanitis polymnia", "--dry-run"]) == 0
    assert base_mod.main(["--species", "Mechanitis polymnia", "--dry-run"]) == 0
