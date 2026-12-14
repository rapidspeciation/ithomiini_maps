"""Unified SDM pipeline orchestrator supporting both `base` and `tuned` modes.

Replaces the 86%-duplicated `04_run_sdm.py` and `04_run_sdm_tuned.py` loops with
one parameterized runner (`run_sdm(mode="base" | "tuned")`) while preserving exact
behavior, CLI flags, override persistence, and summary merging for each mode.
"""

from __future__ import annotations

import json
import signal
import sys
import time
import warnings
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

from sdm.sdm_config import (
    BOYCE_TIE_EPSILON,
    MODEL_DIR,
    OCC_DIR,
    OVERRIDES_PATH,
    PRED_DIR,
    REGRESSION_GUARD_DELTA,
    TIERS,
    apply_override,
    config,
    fmt_duration,
    get_tier,
    load_overrides_full,
    load_species_overrides,
    parse_sdm_args,
    resolve_species_list,
    safe_species_name,
    save_overrides,
    select_tuning_grid,
)
from sdm.sdm_modeling import (
    apply_regression_guard,
    cross_validate,
    get_env_rasters,
    load_all_occurrences,
    load_species_data,
    prepare_training_data,
    tune_maxent_params,
)
from sdm.sdm_prediction import generate_predictions


_stop_requested = False


def _handle_signal(signum, _frame):
    global _stop_requested
    if not _stop_requested:
        _stop_requested = True
        name = {signal.SIGINT: "SIGINT", signal.SIGTERM: "SIGTERM"}.get(
            signum, str(signum)
        )
        print(
            f"\n  {name} received — finishing current species then stopping cleanly.",
            flush=True,
        )


def build_override_entry(
    *,
    tier_config: dict[str, Any],
    tier_name: str,
    n_pres: int,
    best_rm: float | None,
    best_features: list[str] | None,
    best_boyce: float,
    baseline_boyce: float,
    grid_results: list[dict[str, Any]],
    use_tuned: bool,
    now_iso: str | None = None,
) -> dict[str, Any]:
    """Build a persisted `species_overrides.json` entry for one tuned species."""
    tuned_auc = (
        next(
            (
                r["auc"]
                for r in grid_results
                if r["rm"] == best_rm and r["features"] == best_features
            ),
            np.nan,
        )
        if best_rm is not None
        else np.nan
    )
    entry: dict[str, Any] = {
        "maxent_rm": tier_config["maxent_rm"],
        "maxent_features": tier_config["maxent_features"],
        "tuned_boyce": best_boyce if best_rm is not None else np.nan,
        "tuned_auc": tuned_auc,
        "baseline_boyce": baseline_boyce,
        "tier": tier_name,
        "n_presences": n_pres,
        "grid_size": len(grid_results),
        "tuned_at": now_iso or datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    if not use_tuned and best_rm is not None:
        entry["reverted_to_baseline"] = True
        entry["revert_reason"] = (
            f"tuned ({best_boyce:+.3f}) < default ({baseline_boyce:+.3f})"
        )
    return entry


def build_overrides_meta(
    *,
    rm_grid: list[float],
    fc_grid: list[list[str]],
    grid_label: str,
    now_iso: str | None = None,
) -> dict[str, Any]:
    return {
        "updated_at": now_iso or datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "grid_rm": rm_grid,
        "grid_features": fc_grid,
        "grid_label": grid_label,
        "selection_criterion": "cv_boyce_with_simplicity_tiebreak",
        "boyce_tie_epsilon": BOYCE_TIE_EPSILON,
        "regression_guard_delta": REGRESSION_GUARD_DELTA,
        "references": [
            "Kass et al. 2021, Methods Ecol Evol 12:1602 (ENMeval 2.0)",
            "Hirzel et al. 2006, Ecol Modell 199:142 (continuous Boyce)",
            "Warren & Seifert 2011, Ecol Appl 21:335 (AICc model selection)",
        ],
    }


def merge_results_summary(
    all_results: list[dict[str, Any]],
    summary_path: Path | None = None,
) -> list[dict[str, Any]]:
    """Merge new species results into `sdm_results_summary.json`, preserving others."""
    target = summary_path or (PRED_DIR / "sdm_results_summary.json")
    target.parent.mkdir(parents=True, exist_ok=True)
    merged: list[dict[str, Any]] = []
    processed_names = {r["species"] for r in all_results}

    if target.exists():
        try:
            existing = json.loads(target.read_text(encoding="utf-8"))
            merged = [r for r in existing if r.get("species") not in processed_names]
            if merged:
                print(
                    f"\n  Summary merge: kept {len(merged)} pre-existing entries, "
                    f"added/replaced {len(all_results)} from this run"
                )
        except (json.JSONDecodeError, OSError) as exc:
            print(f"  Existing summary unreadable ({exc}); overwriting")
            merged = []

    merged.extend(all_results)
    target.write_text(json.dumps(merged, indent=2, default=str), encoding="utf-8")
    return merged


def _run_tuned_step(
    *,
    data,
    env_cols,
    species_name: str,
    tier_name: str,
    tier_config: dict[str, Any],
    n_pres: int,
    rm_grid: list[float],
    fc_grid: list[list[str]],
    grid_label: str,
    overrides_full: dict[str, Any],
    overrides_path: Path,
) -> dict[str, Any]:
    print(f"  Tuning MaxEnt ({grid_label})...")
    tune_start = time.time()
    best_rm, best_features, best_boyce, grid_results = tune_maxent_params(
        data, env_cols, tier_config, rm_grid, fc_grid
    )
    tune_dt = time.time() - tune_start

    tier_default_boyce = np.nan
    if best_rm is not None:
        try:
            default_cv = cross_validate(data, env_cols, "maxent", tier_config)
            tier_default_boyce = float(default_cv.get("boyce", np.nan))
        except Exception:
            tier_default_boyce = np.nan

    updated_config, use_tuned = apply_regression_guard(
        best_rm, best_features, best_boyce, tier_default_boyce, tier_config
    )

    if best_rm is None:
        print("  Tuning: no valid Boyce — using tier defaults")
    elif not use_tuned:
        print(
            f"  Tuning: regression guard triggered "
            f"(tuned Boyce={best_boyce:+.3f} < default {tier_default_boyce:+.3f} - {REGRESSION_GUARD_DELTA}) "
            f"— reverting to tier defaults"
        )

    if use_tuned and best_rm is not None and best_features is not None:
        print(
            f"  Best: RM={best_rm:.1f}, FC={'+'.join(best_features)}, "
            f"Boyce={best_boyce:+.3f}  [{tune_dt:.0f}s]"
        )
    else:
        print(
            f"  Using tier defaults: RM={updated_config['maxent_rm']}, "
            f"FC={'+'.join(updated_config['maxent_features'])}"
        )

    safe_name = safe_species_name(species_name)
    overrides_full.setdefault("species", {})[safe_name] = build_override_entry(
        tier_config=updated_config,
        tier_name=tier_name,
        n_pres=n_pres,
        best_rm=best_rm,
        best_features=best_features,
        best_boyce=best_boyce,
        baseline_boyce=tier_default_boyce,
        grid_results=grid_results,
        use_tuned=use_tuned,
    )
    overrides_full["_meta"] = build_overrides_meta(
        rm_grid=rm_grid, fc_grid=fc_grid, grid_label=grid_label
    )
    save_overrides(overrides_full, path=overrides_path)
    return updated_config


def run_sdm(
    mode: str = "base",
    argv: list[str] | None = None,
    *,
    pred_dir: Path | None = None,
    model_dir: Path | None = None,
    occ_dir: Path | None = None,
    overrides_path: Path | None = None,
) -> int:
    """Run the SDM pipeline in either `'base'` or `'tuned'` mode."""
    global _stop_requested

    args = parse_sdm_args(argv, default_mode=mode)
    is_tuned = args.mode == "tuned"

    active_pred_dir = pred_dir or PRED_DIR
    active_model_dir = model_dir or MODEL_DIR
    active_occ_dir = occ_dir or OCC_DIR
    active_overrides_path = overrides_path or OVERRIDES_PATH

    rm_grid, fc_grid, grid_label = select_tuning_grid(full_grid=args.full_grid)

    print("=" * 70)
    print(
        "STEP 4 (TUNED): UNIFIED SDM PIPELINE"
        if is_tuned
        else "STEP 4: SPECIES DISTRIBUTION MODELS (v3)"
    )
    print("=" * 70)
    print("\nTiered approach:")
    for name, tier in TIERS.items():
        print(
            f"  {name} (n={tier['min_records']}-{tier['max_records']}): "
            f"{tier['algorithms']}, RM={tier.get('maxent_rm', '-')}, CV={tier['cv_strategy']}"
        )

    if is_tuned:
        if args.no_tune:
            print("\nTuning: DISABLED (--no-tune) — applying existing overrides only")
        else:
            print(f"\nTuning: {grid_label}")
            print("  Selection: CV Boyce (primary) | feature-class simplicity (tiebreak)")
            print(
                f"  Regression guard: revert to tier defaults if tuned < default - {REGRESSION_GUARD_DELTA}"
            )

    if is_tuned:
        overrides_full = load_overrides_full(active_overrides_path)
        overrides = overrides_full.get("species", {})
    else:
        overrides_full = {"_meta": {}, "species": {}}
        overrides = load_species_overrides(active_overrides_path)

    try:
        species_list, resume_skipped = resolve_species_list(
            args, overrides, cfg=config, occ_dir=active_occ_dir
        )
    except ValueError as exc:
        print(f"ERROR: {exc}")
        sys.exit(1)

    if resume_skipped:
        print(f"\n  Resume: skipped {resume_skipped} species already in overrides")

    if args.dry_run:
        print(f"\n  {len(overrides)} species in overrides file")
        print(f"\n4. Processing {len(species_list)} species...")
        print("\n(dry run — not fitting)")
        for idx, sp_name in enumerate(species_list[:30], 1):
            in_ov = " [in overrides]" if safe_species_name(sp_name) in overrides else ""
            print(f"  {idx:3d}. {sp_name}{in_ov}")
        if len(species_list) > 30:
            print(f"  ... +{len(species_list) - 30} more")
        return 0

    active_pred_dir.mkdir(parents=True, exist_ok=True)
    prev_sigterm = None
    prev_sigint = None
    signals_installed = False
    if is_tuned:
        active_model_dir.mkdir(parents=True, exist_ok=True)
        _stop_requested = False
        prev_sigterm = signal.getsignal(signal.SIGTERM)
        prev_sigint = signal.getsignal(signal.SIGINT)
        signal.signal(signal.SIGTERM, _handle_signal)
        signal.signal(signal.SIGINT, _handle_signal)
        signals_installed = True

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")

            print("\n1. Loading environmental layers...")
            env_rasters = get_env_rasters()

            print("\n2. Loading target-group background...")
            all_coords = load_all_occurrences(occ_dir=active_occ_dir)
            if all_coords is None:
                print("  WARNING: No target-group data.")
            else:
                print(f"  {len(all_coords)} Ithomiini coordinates")

            bias_weights = None
            bias_grid_coords = None
            if config["modelling"].get("use_bias_raster", False) and all_coords is not None:
                from sdm.utils.spatial import create_bias_raster

                print("\n3. Creating bias raster...")
                bandwidth = config["modelling"].get("bias_bandwidth", 1.0)
                bias_weights, bias_grid_coords, _ = create_bias_raster(
                    all_coords, config["study_area"], resolution=0.1, bandwidth=bandwidth
                )
                print(f"  Bias raster: {len(bias_weights)} cells (bandwidth={bandwidth}°)")
            else:
                print("\n3. Bias raster: disabled")

            if overrides:
                print(f"\n  {len(overrides)} species in overrides file")
            print(f"\n4. {'Processing' if is_tuned else 'Modelling'} {len(species_list)} species...")

            all_results: list[dict[str, Any]] = []
            skipped = {"insufficient": 0, "no_tier": 0, "no_env": 0}
            species_times: list[float] = []
            run_start = time.time()

            for idx, species_name in enumerate(species_list):
                if is_tuned and _stop_requested:
                    print("\n  Stop requested — exiting after current species.")
                    break

                elapsed = time.time() - run_start
                if args.time_limit and elapsed > args.time_limit:
                    print(f"\n  Time limit ({fmt_duration(args.time_limit)}) reached — stopping.")
                    break

                sp_start = time.time()
                if species_times:
                    avg_time = sum(species_times) / len(species_times)
                    remaining = (len(species_list) - idx) * avg_time
                    print(
                        f"\n── [{idx + 1}/{len(species_list)}] {species_name}"
                        f"  [elapsed {fmt_duration(elapsed)} | ETA {fmt_duration(remaining)} | avg {avg_time:.0f}s/sp] ──"
                    )
                else:
                    print(f"\n── [{idx + 1}/{len(species_list)}] {species_name} ──")

                safe_name = safe_species_name(species_name)
                if is_tuned:
                    ensemble_path = active_pred_dir / f"{safe_name}_ensemble.tif"
                    polygon_path = active_pred_dir / f"{safe_name}_accessible.geojson"
                    if ensemble_path.exists() and polygon_path.exists():
                        print(
                            f"  Skip: outputs already present ({ensemble_path.name}, {polygon_path.name})"
                        )
                        continue

                species_gdf = load_species_data(species_name, occ_dir=active_occ_dir)
                if species_gdf is None:
                    print("  Skip: no data file")
                    skipped["insufficient"] += 1
                    continue

                n_records = len(species_gdf)
                tier_name, tier_config = get_tier(n_records)
                if tier_config is None or tier_name is None:
                    print(
                        f"  Skip: {n_records} records (below minimum {TIERS['small']['min_records']})"
                    )
                    skipped["no_tier"] += 1
                    continue

                print(
                    f"  {n_records} records → tier={tier_name}, algorithms={tier_config['algorithms']}, "
                    f"RM={tier_config.get('maxent_rm', '-')}, CV={tier_config['cv_strategy']}"
                )

                if not is_tuned:
                    tier_config, override_note = apply_override(
                        tier_config, species_name, overrides
                    )
                    if override_note:
                        print(f"  Override: {override_note}")

                data, env_cols, _accessible = prepare_training_data(
                    species_gdf,
                    env_rasters,
                    all_coords,
                    tier_config,
                    bias_weights=bias_weights,
                    bias_grid_coords=bias_grid_coords,
                )
                n_pres = int(data["presence"].sum())
                print(
                    f"  Training: {n_pres} presences, {int(len(data) - n_pres)} background, {len(env_cols)} vars"
                )

                if n_pres < 10:
                    print(f"  Skip: too few presences after env extraction ({n_pres})")
                    skipped["no_env"] += 1
                    continue

                if is_tuned:
                    if not args.no_tune:
                        tier_config = _run_tuned_step(
                            data=data,
                            env_cols=env_cols,
                            species_name=species_name,
                            tier_name=tier_name,
                            tier_config=tier_config,
                            n_pres=n_pres,
                            rm_grid=rm_grid,
                            fc_grid=fc_grid,
                            grid_label=grid_label,
                            overrides_full=overrides_full,
                            overrides_path=active_overrides_path,
                        )
                        overrides = overrides_full.get("species", {})
                    else:
                        tier_config, override_note = apply_override(
                            tier_config, species_name, overrides
                        )
                        if override_note:
                            print(f"  Override applied: {override_note}")

                result = generate_predictions(
                    data,
                    env_cols,
                    env_rasters,
                    species_name,
                    tier_name,
                    tier_config,
                    full_neotropics=is_tuned,
                    save_models=is_tuned,
                    save_accessible_polygon=is_tuned,
                    pred_dir=active_pred_dir,
                    model_dir=active_model_dir,
                )
                if result:
                    all_results.append(result)

                sp_elapsed = time.time() - sp_start
                species_times.append(sp_elapsed)
                print(f"  {fmt_duration(sp_elapsed)} ({sp_elapsed:.0f}s)")

            if all_results:
                merge_results_summary(all_results, active_pred_dir / "sdm_results_summary.json")
                print(
                    f"\n\n{'Species':<35} {'N':>5} {'Tier':<7} {'Algos':<15} {'AUC':>7} {'Boyce':>7} {'Conf':<12}"
                )
                print("─" * 95)
                for res in all_results:
                    algos = "+".join(a[:3] for a in res["algorithms_used"]) or "none"
                    print(
                        f"  {res['species']:<33} {res['n_presences']:>5} {res['tier']:<7} {algos:<15} "
                        f"{res['best_auc']:>7.3f} {res['best_boyce']:>7.3f} {res['confidence']:<12}"
                    )

            total_skip = sum(skipped.values())
            total_elapsed = time.time() - run_start
            print(
                f"\n\nDone in {fmt_duration(total_elapsed)}: {len(all_results)} modelled, {total_skip} skipped "
                f"(insufficient={skipped['insufficient']}, below_min={skipped['no_tier']}, no_env={skipped['no_env']})"
            )
            return 0
    finally:
        if signals_installed:
            signal.signal(signal.SIGTERM, prev_sigterm)
            signal.signal(signal.SIGINT, prev_sigint)
            _stop_requested = False
