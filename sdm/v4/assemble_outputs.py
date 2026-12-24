#!/usr/bin/env python3
"""Step 4 (v4 SDM): Merge fitted chunks into an sdm/ directory (sdm_metadata.json + species/*.tif).

Writes to a new directory. Run `verify_outputs.py` on it before replacing `public/data/sdm/`.
"""
from __future__ import annotations

import argparse
import json
import shutil
from collections import Counter
from pathlib import Path

from common import EXPECTED_RECIPE_SHA256, SUPPORTED_TRIBES, sha256_file
from novelty import RASTER_ENCODING


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle-dir", type=Path, required=True, help="Input bundle the chunks were fitted from.")
    parser.add_argument("--chunk-dirs", type=Path, nargs="+", required=True, help="Every chunk's --work-dir.")
    parser.add_argument("--out-dir", type=Path, required=True, help="New sdm/ directory (must not exist).")
    parser.add_argument("--dataset-version", required=True, help="Occurrence dataset label for the metadata.")
    args = parser.parse_args()

    manifest = json.loads((args.bundle_dir / "species_v4_manifest.json").read_text(encoding="utf-8"))
    species_dir = args.out_dir / "species"
    species_dir.mkdir(parents=True, exist_ok=False)

    species = []
    for chunk_dir in args.chunk_dirs:
        for path in sorted(chunk_dir.glob("*_metadata.json")):
            entry = json.loads(path.read_text(encoding="utf-8"))
            assert entry["recipe_sha256"] == EXPECTED_RECIPE_SHA256, path
            for key in ("core_file", "extension_file"):
                target = species_dir / entry[key]
                assert not target.exists(), f"Duplicate raster {target.name}"
                shutil.copyfile(chunk_dir / entry[key], target)
            species.append({k: v for k, v in entry.items() if k not in ("cv_seeds", "diagnostics")})
    species.sort(key=lambda s: s["species"])
    assert [s["species"] for s in species] == sorted(s["species"] for s in manifest["species"])

    tribes = Counter(s["tribe"] for s in species)
    folds = Counter(s["cv_folds"] for s in species)
    fold_text = ", ".join(f"{folds[k]} k={k}" for k in sorted(folds, reverse=True))
    metadata = {
        "type": "sdm_predictions",
        "n_species": len(species),
        "tribes": [t for t in SUPPORTED_TRIBES if tribes[t]],
        "n_species_by_tribe": {t: tribes[t] for t in SUPPORTED_TRIBES if tribes[t]},
        "threshold": 0.5,
        "env_variables": [
            "CHELSA bioclimatic (BIO1,2,4,5,6,12,13,14,15)",
            "Elevation (WorldClim 30s)",
            "Terrain Ruggedness Index (TRI, 1 km)",
        ],
        "raster_encoding": RASTER_ENCODING,
        "dataset": {
            "version": args.dataset_version,
            "input_sha256": {
                name: sha256_file(args.bundle_dir / name)
                for name in ("species_v4_inputs.npz", "species_v4_manifest.json", "grid05_v4.npz")
            },
        },
        "modelling": {
            "algorithms": ["balanced_rf"],
            "label": "Balanced RF (v4, 1 km → 0.05°)",
            "cv_strategy": "spatial_block_epsg6933",
            "cv_folds": f"{min(folds)}-{max(folds)} ({fold_text})",
            "background_strategy": "area_weighted_uniform_3deg",
            "thinning_distance_km": 1,
            "recipe_version": "v4",
            "recipe_sha256": EXPECTED_RECIPE_SHA256,
            "export_grid": "0.05deg_1800x1300_uint8_6x6_land_mean",
        },
        "species": species,
    }
    (args.out_dir / "sdm_metadata.json").write_text(
        json.dumps(metadata, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8"
    )
    print(f"[assemble] {len(species)} species -> {args.out_dir}")


if __name__ == "__main__":
    main()
