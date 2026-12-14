#!/usr/bin/env python3
"""Step 4: Species Distribution Models (base mode CLI & compatibility facade).

Delegates all modelling and orchestration logic to `sdm.sdm_config`,
`sdm.sdm_modeling`, `sdm.sdm_prediction`, and `sdm.sdm_core` so base
(`--mode base`) and tuned (`--mode tuned`) modes share one implementation.
Re-exports core symbols for `sdm/06_tune_weak_species.py` compatibility.
"""

from __future__ import annotations

from sdm.sdm_config import (
    CONFIG_PATH,
    ENV_DIR,
    ENV_LABELS,
    OCC_DIR,
    OVERRIDES_PATH,
    PILOT_SPECIES,
    PRED_DIR,
    TIERS,
    apply_override,
    config,
    get_env_label,
    get_prediction_extent,
    get_tier,
    load_species_overrides,
)
from sdm.sdm_config import accessible_opts as _accessible_opts
from sdm.sdm_config import background_opts as _background_opts
from sdm.sdm_core import run_sdm
from sdm.sdm_modeling import (
    ALGORITHM_MAP,
    compute_accessible_area,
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
)
from sdm.sdm_prediction import (
    LAND_MASK_GDF,
    apply_land_mask,
    generate_predictions,
    generate_response_curves,
    load_land_mask,
)

__all__ = [
    "ALGORITHM_MAP",
    "CONFIG_PATH",
    "ENV_DIR",
    "ENV_LABELS",
    "LAND_MASK_GDF",
    "OCC_DIR",
    "OVERRIDES_PATH",
    "PILOT_SPECIES",
    "PRED_DIR",
    "TIERS",
    "_accessible_opts",
    "_background_opts",
    "apply_land_mask",
    "apply_override",
    "compute_accessible_area",
    "compute_accessible_area_v2",
    "compute_n_background",
    "config",
    "create_bias_raster",
    "cross_validate",
    "fit_gbm",
    "fit_maxent",
    "fit_random_forest",
    "generate_predictions",
    "generate_response_curves",
    "get_env_label",
    "get_env_rasters",
    "get_prediction_extent",
    "get_tier",
    "jackknife_cv",
    "load_all_occurrences",
    "load_land_mask",
    "load_species_data",
    "load_species_overrides",
    "main",
    "prepare_training_data",
    "run_sdm",
    "spatial_block_cv_model",
]


def create_bias_raster(*args, **kwargs):
    """Lazy re-export of `sdm.utils.spatial.create_bias_raster` for `06_tune_weak_species.py`."""
    from sdm.utils.spatial import create_bias_raster as _create_bias_raster

    return _create_bias_raster(*args, **kwargs)


def main(argv: list[str] | None = None) -> int:
    return run_sdm(mode="base", argv=argv)


if __name__ == "__main__":
    raise SystemExit(main())
