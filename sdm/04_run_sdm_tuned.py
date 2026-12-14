#!/usr/bin/env python3
"""Step 4 (tuned): Unified SDM pipeline CLI wrapper (MaxEnt tuning + full prediction).

Delegates to `sdm.sdm_core.run_sdm(mode="tuned")`, preserving existing CLI usage
and re-exporting tuning constants and helpers.
"""

from __future__ import annotations

from sdm.sdm_config import (
    BOYCE_TIE_EPSILON,
    CONFIG_PATH,
    ENV_DIR,
    ENV_LABELS,
    FC_COMPLEXITY,
    FULL_FC_GRID,
    FULL_RM_GRID,
    MODEL_DIR,
    OCC_DIR,
    OVERRIDES_PATH,
    PRED_DIR,
    REGRESSION_GUARD_DELTA,
    TIERS,
    TUNE_FC_GRID,
    TUNE_RM_GRID,
    apply_override,
    config,
    get_env_label,
    get_tier,
    load_overrides_full,
    load_species_overrides,
    save_overrides,
)
from sdm.sdm_config import fmt_duration as _fmt_duration
from sdm.sdm_core import run_sdm
from sdm.sdm_modeling import (
    ALGORITHM_MAP,
    compute_accessible_area_v2,
    compute_n_background,
    cross_validate,
    fit_gbm,
    fit_maxent,
    fit_random_forest,
    get_env_rasters,
    jackknife_cv,
    load_all_occurrences,
    load_species_data,
    prepare_training_data,
    spatial_block_cv_model,
    tune_maxent_params,
)
from sdm.sdm_prediction import (
    apply_land_mask,
    generate_response_curves,
    get_prediction_grid_cache,
    load_land_mask,
)
from sdm.sdm_prediction import generate_predictions as _generate_predictions

__all__ = [
    "ALGORITHM_MAP",
    "BOYCE_TIE_EPSILON",
    "CONFIG_PATH",
    "ENV_DIR",
    "ENV_LABELS",
    "FC_COMPLEXITY",
    "FULL_FC_GRID",
    "FULL_RM_GRID",
    "MODEL_DIR",
    "OCC_DIR",
    "OVERRIDES_PATH",
    "PRED_DIR",
    "REGRESSION_GUARD_DELTA",
    "TIERS",
    "TUNE_FC_GRID",
    "TUNE_RM_GRID",
    "_fmt_duration",
    "apply_land_mask",
    "apply_override",
    "compute_accessible_area_v2",
    "compute_n_background",
    "config",
    "cross_validate",
    "fit_gbm",
    "fit_maxent",
    "fit_random_forest",
    "generate_predictions",
    "generate_response_curves",
    "get_env_label",
    "get_env_rasters",
    "get_prediction_grid_cache",
    "get_tier",
    "jackknife_cv",
    "load_all_occurrences",
    "load_land_mask",
    "load_species_data",
    "load_overrides_full",
    "load_species_overrides",
    "main",
    "prepare_training_data",
    "run_sdm",
    "save_overrides",
    "spatial_block_cv_model",
    "tune_maxent_params",
]


def generate_predictions(
    data,
    env_cols,
    env_rasters,
    species_name,
    tier_name,
    tier_config,
    *,
    full_neotropics: bool = True,
    save_models: bool = True,
    save_accessible_polygon: bool = True,
    **kwargs,
):
    """Tuned-mode facade binding full-Neotropics grid, model, and polygon exports by default."""
    return _generate_predictions(
        data,
        env_cols,
        env_rasters,
        species_name,
        tier_name,
        tier_config,
        full_neotropics=full_neotropics,
        save_models=save_models,
        save_accessible_polygon=save_accessible_polygon,
        **kwargs,
    )


def main(argv: list[str] | None = None) -> int:
    return run_sdm(mode="tuned", argv=argv)


if __name__ == "__main__":
    raise SystemExit(main())
