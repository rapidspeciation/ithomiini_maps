"""Configuration, tier rules, overrides I/O, and CLI parsing for the SDM pipeline.

Shared by both base (`04_run_sdm.py`) and tuned (`04_run_sdm_tuned.py`) modes so
configuration loading, tier definitions, parameter overrides, and species selection
stay in one place with zero duplicated logic.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any


SDM_DIR = Path(__file__).resolve().parent
CONFIG_PATH = SDM_DIR / "config.yaml"


def _strip_yaml_comment(text: str) -> str:
    """Strip an inline `# ...` comment outside quotes."""
    in_single = False
    in_double = False
    for idx, ch in enumerate(text):
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or text[idx - 1].isspace():
                return text[:idx].rstrip()
    return text.rstrip()


def _parse_yaml_scalar(raw: str) -> Any:
    value = raw.strip()
    if not value:
        return None
    if (value.startswith('"') and value.endswith('"')) or (
        value.startswith("'") and value.endswith("'")
    ):
        return value[1:-1]
    lower = value.lower()
    if lower == "true":
        return True
    if lower == "false":
        return False
    if lower in {"null", "none", "~"}:
        return None
    try:
        return int(value)
    except ValueError:
        pass
    try:
        return float(value)
    except ValueError:
        return value


def _parse_simple_yaml(text: str) -> dict[str, Any]:
    """Minimal pure-Python YAML parser for `sdm/config.yaml` when PyYAML is absent."""
    cleaned: list[tuple[int, str]] = []
    for raw_line in text.splitlines():
        line = _strip_yaml_comment(raw_line)
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip(" "))
        cleaned.append((indent, line.strip()))

    def parse_block(index: int, min_indent: int) -> tuple[Any, int]:
        if index >= len(cleaned):
            return {}, index
        is_list = cleaned[index][1].startswith("- ")
        if is_list:
            items: list[Any] = []
            while index < len(cleaned):
                indent, content = cleaned[index]
                if indent < min_indent or not content.startswith("- "):
                    break
                items.append(_parse_yaml_scalar(content[2:]))
                index += 1
            return items, index

        mapping: dict[str, Any] = {}
        while index < len(cleaned):
            indent, content = cleaned[index]
            if indent < min_indent or content.startswith("- "):
                break
            key, sep, rest = content.partition(":")
            if not sep:
                index += 1
                continue
            key = key.strip()
            rest = rest.strip()
            index += 1
            if rest:
                mapping[key] = _parse_yaml_scalar(rest)
            elif index < len(cleaned) and cleaned[index][0] > indent:
                child, index = parse_block(index, cleaned[index][0])
                mapping[key] = child
            else:
                mapping[key] = {}
        return mapping, index

    parsed, _ = parse_block(0, 0)
    return parsed if isinstance(parsed, dict) else {}


def load_config(path: Path = CONFIG_PATH) -> dict[str, Any]:
    """Load `sdm/config.yaml`, using PyYAML when available and a stdlib fallback otherwise."""
    text = Path(path).read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore[import-untyped]

        return yaml.safe_load(text) or {}
    except ImportError:
        return _parse_simple_yaml(text)


config: dict[str, Any] = load_config(CONFIG_PATH)

OCC_DIR = SDM_DIR / config["paths"]["occurrences"]
ENV_DIR = SDM_DIR / config["paths"]["env_variables"]
PRED_DIR = SDM_DIR / config["paths"]["predictions"]
MODEL_DIR = SDM_DIR / "data" / "models"
OVERRIDES_PATH = SDM_DIR / "species_overrides.json"


# ── Tier configuration (Wisz et al. 2008, Morales et al. 2017) ───────────────

TIERS: dict[str, dict[str, Any]] = {
    "small": {
        "min_records": 20,
        "max_records": 49,
        "algorithms": ["maxent"],
        "maxent_rm": 2.0,
        "maxent_features": ["linear", "quadratic"],
        "cv_strategy": "jackknife",
        "confidence": "low",
    },
    "medium": {
        "min_records": 50,
        "max_records": 99,
        "algorithms": ["maxent", "random_forest", "gbm"],
        "maxent_rm": 1.5,
        "maxent_features": ["linear", "quadratic", "hinge"],
        "cv_strategy": "spatial_block",
        "confidence": "medium",
    },
    "large": {
        "min_records": 100,
        "max_records": 99999,
        "algorithms": ["maxent", "random_forest", "gbm"],
        "maxent_rm": 1.5,
        "maxent_features": ["linear", "quadratic", "hinge"],
        "cv_strategy": "spatial_block",
        "confidence": "high",
    },
}

PILOT_SPECIES: list[str] = [
    "Mechanitis polymnia",  # 505 records, large widespread
    "Hypothyris euclea",  # 372 records, large moderate
    "Mechanitis messenoides",  # 154 records, medium good
    "Greta morgane",  # 102 records, medium poor
    "Elzunia pavonii",  # 37 records, small excellent
    "Episcada sulphurea",  # 32 records, small terrible
    "Oleria fumata",  # 21 records, minimum viable
    "Ithomia heraldica",  # 23 records, failed in v1
]


# ── Tuning grids (ENMeval 2.0 — Kass et al. 2021) ────────────────────────────

# Reduced default: 5 RM x 3 FC = 15 cells (Moreno-Arzate & Martinez-Meyer 2024)
TUNE_RM_GRID: list[float] = [1.0, 1.5, 2.0, 3.0, 4.0]
TUNE_FC_GRID: list[list[str]] = [
    ["linear", "quadratic"],
    ["linear", "quadratic", "hinge"],
    ["linear", "quadratic", "hinge", "product"],
]

# Full ENMeval 2.0 grid: 8 RM x 4 FC = 32 cells (Kass et al. 2021)
FULL_RM_GRID: list[float] = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0]
FULL_FC_GRID: list[list[str]] = [
    ["linear"],
    ["linear", "quadratic"],
    ["linear", "quadratic", "hinge"],
    ["linear", "quadratic", "hinge", "product"],
]

# Feature-class complexity weights for tiebreaking (lower = simpler)
FC_COMPLEXITY: dict[str, int] = {
    "linear": 1,
    "quadratic": 2,
    "hinge": 4,
    "product": 8,
}

BOYCE_TIE_EPSILON = 0.01
REGRESSION_GUARD_DELTA = 0.01  # revert to defaults if tuned < default - delta


# ── Environmental display metadata ───────────────────────────────────────────

ENV_LABELS: dict[str, tuple[str, str, float, float]] = {
    "CHELSA_bio1": ("Mean Temp.", "°C", 0.1, -273.15),
    "CHELSA_bio2": ("Diurnal Range", "°C", 0.1, 0),
    "CHELSA_bio4": ("Temp. Seasonality", "", 1, 0),
    "CHELSA_bio5": ("Max Temp.", "°C", 0.1, -273.15),
    "CHELSA_bio6": ("Min Temp.", "°C", 0.1, -273.15),
    "CHELSA_bio12": ("Annual Precip.", "mm", 0.1, 0),
    "CHELSA_bio13": ("Wettest Month", "mm", 0.1, 0),
    "CHELSA_bio14": ("Driest Month", "mm", 0.1, 0),
    "CHELSA_bio15": ("Precip. Seasonality", "", 1, 0),
    "elevation": ("Elevation", "m", 1, 0),
    "cloud_cover": ("Cloud Cover", "", 0.01, 0),
}


def safe_species_name(species_name: str) -> str:
    """Convert a binomial species name into its filesystem-safe override/file key."""
    return species_name.replace(" ", "_").lower()


def get_tier(n_records: int) -> tuple[str | None, dict[str, Any] | None]:
    for tier_name, tier in TIERS.items():
        if tier["min_records"] <= n_records <= tier["max_records"]:
            return tier_name, tier
    return None, None


def select_tuning_grid(full_grid: bool = False) -> tuple[list[float], list[list[str]], str]:
    """Return `(rm_grid, fc_grid, grid_label)` for reduced or full ENMeval tuning."""
    if full_grid:
        rm_grid, fc_grid = FULL_RM_GRID, FULL_FC_GRID
        label = f"full ENMeval ({len(rm_grid)}×{len(fc_grid)}={len(rm_grid) * len(fc_grid)} cells)"
    else:
        rm_grid, fc_grid = TUNE_RM_GRID, TUNE_FC_GRID
        label = f"reduced ({len(rm_grid)}×{len(fc_grid)}={len(rm_grid) * len(fc_grid)} cells)"
    return rm_grid, fc_grid, label


def load_species_overrides(path: Path | None = None) -> dict[str, dict[str, Any]]:
    """Load per-species MaxEnt parameter overrides from `species_overrides.json`."""
    target = path or OVERRIDES_PATH
    if not target.exists():
        return {}
    try:
        return json.loads(target.read_text(encoding="utf-8")).get("species", {})
    except (json.JSONDecodeError, OSError) as exc:
        print(f"  species_overrides.json unreadable ({exc}); ignoring")
        return {}


def load_overrides_full(path: Path | None = None) -> dict[str, Any]:
    """Load the complete overrides file (including `_meta`), or an empty scaffold."""
    target = path or OVERRIDES_PATH
    if target.exists():
        try:
            return json.loads(target.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            pass
    return {"_meta": {}, "species": {}}


def save_overrides(data: dict[str, Any], path: Path | None = None) -> None:
    target = path or OVERRIDES_PATH
    target.write_text(json.dumps(data, indent=2, default=str), encoding="utf-8")


def apply_override(
    tier_config: dict[str, Any],
    species_name: str,
    overrides: dict[str, dict[str, Any]],
) -> tuple[dict[str, Any], str | None]:
    """Return `(adjusted_config, note)` with species-specific MaxEnt params applied."""
    ov = overrides.get(safe_species_name(species_name))
    if not ov:
        return tier_config, None

    adjusted = dict(tier_config)
    if "maxent_rm" in ov:
        adjusted["maxent_rm"] = ov["maxent_rm"]
    if "maxent_features" in ov:
        adjusted["maxent_features"] = list(ov["maxent_features"])

    parts = [
        f"RM={adjusted['maxent_rm']}",
        f"FC={'+'.join(adjusted['maxent_features'])}",
    ]
    if "tuned_boyce" in ov:
        parts.append(f"tuned Boyce={ov['tuned_boyce']:+.3f}")
    return adjusted, " ".join(parts)


def accessible_opts(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Read accessible-area options from config with backward-compatible defaults."""
    m = (cfg or config).get("modelling", {})
    legacy_buffer_deg = m.get("accessible_area_buffer", 3.0)
    return {
        "strategy": m.get("accessible_area_strategy", "single_hull"),
        "dbscan_eps_km": m.get("dbscan_eps_km", 500.0),
        "dbscan_min_samples": m.get("dbscan_min_samples", 3),
        "buffer_strategy": m.get("buffer_strategy", "fixed"),
        "buffer_fixed_km": m.get("buffer_fixed_km", legacy_buffer_deg * 111.0),
        "buffer_fraction": m.get("buffer_fraction_of_diameter", 0.25),
        "buffer_min_km": m.get("buffer_min_km", 50.0),
        "buffer_max_km": m.get("buffer_max_km", 500.0),
    }


def background_opts(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Read background-count options from config with backward-compatible defaults."""
    m = (cfg or config).get("modelling", {})
    return {
        "strategy": m.get("n_background_strategy", "fixed"),
        "fixed_n": m.get("n_background", 10000),
        "density_per_km2": m.get("background_density_per_km2", 0.0005),
        "floor": m.get("background_floor", 2000),
        "ceiling": m.get("background_ceiling", 15000),
    }


def get_prediction_extent(cfg: dict[str, Any] | None = None) -> dict[str, float]:
    study = (cfg or config)["study_area"]
    return {
        "west": study["west"],
        "east": study["east"],
        "south": study["south"],
        "north": study["north"],
    }


def get_env_label(col_name: str) -> tuple[str, str, float, float]:
    best_match = None
    best_len = 0
    for key, val in ENV_LABELS.items():
        if key in col_name and len(key) > best_len:
            best_match = val
            best_len = len(key)
    if best_match:
        return best_match
    return col_name.split("_")[0], "", 1, 0


def fmt_duration(seconds: float) -> str:
    """Format a duration in seconds as '1h23m' or '4m05s'."""
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    if h:
        return f"{h}h{m:02d}m"
    return f"{m}m{s:02d}s"


def build_parser(default_mode: str = "base") -> argparse.ArgumentParser:
    """Build the unified CLI parser supporting both `base` and `tuned` modes."""
    description = (
        "Unified SDM pipeline: per-species MaxEnt tuning + full prediction"
        if default_mode == "tuned"
        else "Run SDM v3 for Ithomiini species (base or tuned mode)"
    )
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument(
        "--mode",
        choices=["base", "tuned"],
        default=default_mode,
        help=f"Pipeline mode: 'base' (accessible-area predictions) or 'tuned' (MaxEnt grid search + full Neotropics). Default: {default_mode}.",
    )
    parser.add_argument(
        "--species",
        nargs="*",
        help="Specific species to model (default: all viable species)",
    )
    # Base-mode species presets
    parser.add_argument(
        "--poc",
        action="store_true",
        help="Run proof-of-concept species (base mode)",
    )
    parser.add_argument(
        "--pilot",
        action="store_true",
        help="Run 8-species diagnostic pilot (base mode)",
    )
    parser.add_argument(
        "--tuned-only",
        action="store_true",
        help="Re-run only species listed in sdm/species_overrides.json (base mode)",
    )
    # Tuned-mode controls
    parser.add_argument(
        "--no-tune",
        action="store_true",
        help="Skip tuning; use existing species_overrides.json (tuned mode)",
    )
    parser.add_argument(
        "--full-grid",
        action="store_true",
        help="Use the full ENMeval 8×4 grid (32 cells) instead of 5×3 (15 cells)",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        help="Skip species already present in species_overrides.json (tuned mode)",
    )
    parser.add_argument(
        "--time-limit",
        type=int,
        default=None,
        metavar="SECONDS",
        help="Stop after N seconds of wall time after finishing the current species",
    )
    parser.add_argument(
        "--max-species",
        type=int,
        default=None,
        metavar="N",
        help="Process at most N species",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="List target species and exit without fitting",
    )
    return parser


def parse_sdm_args(
    argv: list[str] | None = None,
    default_mode: str = "base",
) -> argparse.Namespace:
    return build_parser(default_mode=default_mode).parse_args(argv)


def resolve_species_list(
    args: argparse.Namespace,
    overrides: dict[str, dict[str, Any]],
    *,
    cfg: dict[str, Any] | None = None,
    occ_dir: Path | None = None,
) -> tuple[list[str], int]:
    """Resolve target species for `base` or `tuned` mode.

    Returns `(species_list, resume_skipped_count)`.
    Raises `ValueError` if `--tuned-only` is passed when no overrides exist.
    """
    active_cfg = cfg or config
    active_occ_dir = occ_dir or OCC_DIR

    if args.species:
        species_list = list(args.species)
    elif args.mode == "base" and args.tuned_only:
        if not overrides:
            raise ValueError("--tuned-only requires sdm/species_overrides.json")
        species_list = [k.replace("_", " ").capitalize() for k in overrides.keys()]
    elif args.mode == "base" and args.poc:
        species_list = list(active_cfg["species"]["proof_of_concept"])
    elif args.mode == "base" and args.pilot:
        species_list = list(PILOT_SPECIES)
    else:
        viable_path = active_occ_dir / "viable_species.json"
        species_list = json.loads(viable_path.read_text(encoding="utf-8"))

    resume_skipped = 0
    if args.resume and overrides:
        before = len(species_list)
        species_list = [
            s for s in species_list if safe_species_name(s) not in overrides
        ]
        resume_skipped = before - len(species_list)

    if args.max_species:
        species_list = species_list[: args.max_species]

    return species_list, resume_skipped
