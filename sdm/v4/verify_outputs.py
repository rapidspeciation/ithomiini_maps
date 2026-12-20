#!/usr/bin/env python3
"""Step 4 (v4 SDM): Verify installed sdm_metadata.json and all core/extension uint8 GeoTIFFs."""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import time
from collections import Counter
from pathlib import Path
from typing import Any

import numpy as np
import rasterio

from common import EXPECTED_RECIPE_SHA256, SUPPORTED_TRIBES


def summarize_dist(vals: list[float]) -> dict[str, float]:
    a = np.asarray(vals, dtype=np.float64)
    return {
        "n": int(len(a)),
        "mean": round(float(np.mean(a)), 5),
        "std": round(float(np.std(a, ddof=1)), 5) if len(a) > 1 else 0.0,
        "min": round(float(np.min(a)), 5),
        "median": round(float(np.median(a)), 5),
        "max": round(float(np.max(a)), 5),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify v4 SDM metadata and all core/extension GeoTIFFs.")
    parser.add_argument("--sdm-dir", type=Path, required=True, help="Path to public/data/sdm directory.")
    parser.add_argument("--grid-npz", type=Path, default=None, help="Optional grid05_v4.npz to check exact land mask union.")
    parser.add_argument("--check-node-geotiff", action="store_true", help="Also read every GeoTIFF via Node geotiff.js.")
    parser.add_argument("--out-json", type=Path, default=None, help="Optional verification receipt output path.")
    args = parser.parse_args()

    t0 = time.perf_counter()
    meta_path = args.sdm_dir / "sdm_metadata.json"
    raw_text = meta_path.read_text(encoding="utf-8")
    assert "NaN" not in raw_text and "Infinity" not in raw_text, "Found NaN/Infinity literal in sdm_metadata.json"
    meta = json.loads(raw_text)
    sp_list = meta["species"]
    n_sp = len(sp_list)
    assert meta["n_species"] == n_sp and n_sp > 0
    names = [s["species"] for s in sp_list]
    assert names == sorted(names) and len(set(names)) == n_sp
    valid_tribes = set(SUPPORTED_TRIBES)
    for s in sp_list:
        tr = s.get("tribe")
        if tr is not None:
            assert tr in valid_tribes, f"Unexpected tribe '{tr}' for {s['species']}"

    tif_dir = args.sdm_dir / "species"
    disk_files = sorted(p.name for p in tif_dir.iterdir() if p.is_file())
    expected_files = sorted(s[k] for s in sp_list for k in ("core_file", "extension_file"))
    assert disk_files == expected_files, "Mismatch between metadata file list and species/ directory"

    ref_pred_mask = None
    if args.grid_npz is not None:
        g = np.load(args.grid_npz, allow_pickle=False)
        ref_pred_mask = np.zeros((int(g["shape"][0]), int(g["shape"][1])), dtype=bool)
        ref_pred_mask[g["pred_valid_rows"], g["pred_valid_cols"]] = True

    total_tif_bytes = 0
    boyce_vals, auc_vals, tss_vals, omit_vals = [], [], [], []
    for s in sp_list:
        assert s["recipe_version"] == "v4"
        assert s["recipe_sha256"] == EXPECTED_RECIPE_SHA256
        assert s["algorithms_used"] == ["balanced_rf"]
        for k in ("auc", "boyce", "max_tss", "omit10_oob", "thr_10p_oob", "mean_seed_sd"):
            assert math.isfinite(float(s[k]))
        boyce_vals.append(float(s["boyce"]))
        auc_vals.append(float(s["auc"]))
        tss_vals.append(float(s["max_tss"]))
        omit_vals.append(float(s["omit10_oob"]))

        arrs = {}
        for tag, fn in (("core", s["core_file"]), ("ext", s["extension_file"])):
            p = tif_dir / fn
            total_tif_bytes += int(p.stat().st_size)
            with rasterio.open(p) as src:
                assert src.width == 1800 and src.height == 1300
                assert src.dtypes[0] == "uint8" and src.nodata == 255.0
                assert str(src.crs) == "EPSG:4326"
                assert tuple(round(float(x), 6) for x in src.bounds) == (-120.0, -40.0, -30.0, 25.0)
                assert src.tags().get("AREA_OR_POINT") == "Area"
                assert src.profile.get("tiled") is True and str(src.profile.get("compress")).lower() == "deflate"
                assert src.block_shapes == [(256, 256)] and src.tags(ns="IMAGE_STRUCTURE")["PREDICTOR"] == "2"
                arr = src.read(1)
                valid = arr != 255
                assert int(valid.sum()) > 0
                assert int(arr[valid].min()) >= 0 and int(arr[valid].max()) <= 254
                arrs[tag] = valid
        assert int(np.sum(arrs["core"] & arrs["ext"])) == 0
        if ref_pred_mask is not None:
            assert np.array_equal(arrs["core"] | arrs["ext"], ref_pred_mask)

    node_checked = 0
    if args.check_node_geotiff:
        repo_root = Path(__file__).resolve().parents[2]
        geotiff_mod = repo_root / "node_modules/geotiff/dist-module/geotiff.js"
        js_code = f"""
        const fs = require('fs');
        const paths = JSON.parse(process.argv[1]);
        (async () => {{
          const GeoTIFF = await import({json.dumps(str(geotiff_mod))});
          let ok = 0;
          for (const p of paths) {{
            const buf = fs.readFileSync(p);
            const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
            const tiff = await GeoTIFF.fromArrayBuffer(ab);
            const img = await tiff.getImage();
            const ras = await img.readRasters();
            const vals = ras[0];
            if (!(vals instanceof Uint8Array) || img.getWidth() !== 1800 || img.getHeight() !== 1300 || img.getGDALNoData() !== 255) {{
              throw new Error('Invalid GeoTIFF: ' + p);
            }}
            ok++;
          }}
          console.log(JSON.stringify({{checked: ok}}));
        }})();
        """
        proc = subprocess.run(
            ["node", "-e", js_code, json.dumps([str(tif_dir / fn) for fn in disk_files])],
            capture_output=True, text=True, check=True,
        )
        node_checked = int(json.loads(proc.stdout)["checked"])
        assert node_checked == len(disk_files)

    by_tribe: dict[str, Any] = {}
    for tr in SUPPORTED_TRIBES:
        sub = [s for s in sp_list if s.get("tribe") == tr]
        if sub:
            by_tribe[tr] = {
                "n_species": len(sub),
                "boyce": summarize_dist([float(s["boyce"]) for s in sub]),
                "auc": summarize_dist([float(s["auc"]) for s in sub]),
                "max_tss": summarize_dist([float(s["max_tss"]) for s in sub]),
                "omit10_oob": summarize_dist([float(s["omit10_oob"]) for s in sub]),
            }

    report: dict[str, Any] = {
        "verified_ok": True,
        "verification_sec": round(time.perf_counter() - t0, 2),
        "n_species": n_sp,
        "n_geotiffs": len(disk_files),
        "geotiff_js_checked": node_checked,
        "total_geotiffs_mb": round(total_tif_bytes / 1e6, 3),
        "by_tribe": by_tribe,
        "boyce": summarize_dist(boyce_vals),
        "auc": summarize_dist(auc_vals),
        "max_tss": summarize_dist(tss_vals),
        "omit10_oob": summarize_dist(omit_vals),
        "cv_folds": dict(sorted(Counter(int(s["cv_folds"]) for s in sp_list).items())),
    }
    if args.out_json is not None:
        args.out_json.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
