#!/usr/bin/env python3
"""Elevation bands of the host plants and their butterflies, for the offline host-plant guide.

Samples WorldClim 2.1 elevation (10 arc-minutes, wc2.1_10m_elev.tif, not in this repository) at the published record
coordinates and writes public/data/hostplants_offline/hostplant_elevation.json. Run it again after new records or maps;
build_hostplant_offline_pack.py reads the result, so the site builds without the elevation grid.

Usage: python scripts/host_plants/build_hostplant_elevation.py --dem wc2.1_10m_elev.zip
"""
from __future__ import annotations

import argparse
import io
import json
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from PIL import Image

PUBLIC = Path(__file__).resolve().parents[2] / "public"
DEM_NAME = "wc2.1_10m_elev.tif"
NO_DATA = -32768
BANDS = [
    {"key": "lowland", "label": "Lowland", "min_m": None, "max_m": 500},
    {"key": "premontane", "label": "Premontane", "min_m": 500, "max_m": 1500},
    {"key": "montane", "label": "Montane", "min_m": 1500, "max_m": 2500},
    {"key": "high_andean", "label": "High Andean", "min_m": 2500, "max_m": None},
]
EDGES = [500, 1500, 2500]
BAND_MIN_SHARE = 0.10          # a band is listed when it holds at least this share of the points
MAX_UNCERTAINTY_M = 25_000     # points less certain than this are used only when good ones are few
MIN_PRECISE_POINTS = 5


def load(path: Path):
    return json.loads(path.read_bytes())


class Grid:
    def __init__(self, archive: Path):
        with zipfile.ZipFile(archive) as files:
            self.cells = np.array(Image.open(io.BytesIO(files.read(DEM_NAME))))
        if self.cells.shape != (1080, 2160):
            raise SystemExit(f"Unexpected grid of {self.cells.shape} cells")

    def sample(self, lat: float, lng: float) -> int | None:
        """Metres, or None at sea. A coastal point on a sea cell takes the closest land cell next to it."""
        y, x = (90 - lat) * 6, (lng + 180) * 6
        row, column = min(int(y), 1079), min(int(x), 2159)
        if self.cells[row, column] != NO_DATA:
            return max(int(self.cells[row, column]), 0)
        near = [((i + .5 - y) ** 2 + (j + .5 - x) ** 2, i, j)
                for i in range(max(row - 1, 0), min(row + 2, 1080)) for j in range(max(column - 1, 0), min(column + 2, 2160))
                if self.cells[i, j] != NO_DATA]
        return max(int(self.cells[min(near)[1:]]), 0) if near else None


def is_precise(uncertainty, spatial_check=None) -> bool:
    if "grid centroid" in (spatial_check or ""):
        return False
    try:
        return uncertainty is None or float(uncertainty) <= MAX_UNCERTAINTY_M
    except (TypeError, ValueError):
        return True


def summary(precise: list[int], coarse: list[int]) -> dict | None:
    values = np.asarray(precise if len(precise) >= MIN_PRECISE_POINTS else precise + coarse, dtype=float)
    if not len(values):
        return None
    low, median, high = (int(round(value)) for value in np.percentile(values, [10, 50, 90]))
    share = np.bincount(np.digitize(values, EDGES), minlength=4) / len(values)
    middle = int(np.digitize(median, EDGES))
    return {"p10": low, "med": median, "p90": high, "n": len(values),
            "bands": [band["key"] for i, band in enumerate(BANDS) if share[i] >= BAND_MIN_SHARE or i == middle]}


def butterflies(data: Path, names: set[str], grid: Grid) -> dict[str, dict | None]:
    precise, coarse, seen = defaultdict(list), defaultdict(list), set()
    for path in (data / "map_points_dore.json", data / "map_points_sanger.json", *sorted((data / "occurrences").glob("*.json"))):
        for row in load(path):
            name, key = f"{row.get('genus')} {row.get('species')}", (row.get("source"), row.get("id"))
            if name not in names or key in seen:
                continue
            seen.add(key)
            metres = grid.sample(row["lat"], row["lng"]) if None not in (row.get("lat"), row.get("lng")) else None
            if metres is not None:
                good = is_precise(row.get("coordinate_uncertainty"), row.get("spatial_check"))
                (precise if good else coarse)[name].append(metres)
    return {name: summary(precise[name], coarse[name]) for name in sorted(names)}


def plants(host: Path, refs: dict[str, str], grid: Grid) -> tuple[dict[str, dict | None], dict[str, dict[str, int]]]:
    chunks = {}
    for path in sorted((host / "occurrence_chunks").glob("*.json")):
        chunks[f"occurrence_chunks/{path.name}"] = [
            (row.get("country"), grid.sample(row["lat"], row["lng"]), is_precise(row.get("coordinateUncertaintyInMeters")))
            for row in load(path)["records"]]
    elevation, countries = {}, {}
    for slug, name in sorted(refs.items()):
        points = [chunks[chunk][index] for chunk, indexes in load(host / name)["chunks"].items() for index in indexes]
        elevation[slug] = summary([m for _c, m, good in points if good and m is not None],
                                  [m for _c, m, good in points if not good and m is not None])
        countries[slug] = dict(sorted(Counter(country for country, _m, _good in points if country).items(),
                                      key=lambda entry: (-entry[1], entry[0])))
    return elevation, countries


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dem", type=Path, required=True, help=f"Zip file with {DEM_NAME}")
    parser.add_argument("--public-dir", type=Path, default=PUBLIC)
    args = parser.parse_args()
    data, grid = args.public_dir / "data", Grid(args.dem)
    host = data / "host_plants"
    if not (data / "map_points_dore.json").exists():
        raise SystemExit("public/data/map_points_dore.json is missing: python scripts/process_data.py --build-dore-layer")
    metadata = load(host / "host_plant_layers_manifest.json")["metadata"]
    names = {row["butterfly_taxon"] for row in load(host / "host_plant_associations.json")["associations"]}
    elevation, countries = plants(host, metadata["occurrence_refs_by_taxon"], grid)
    out = data / "hostplants_offline" / "hostplant_elevation.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        "metadata": {"source": "WorldClim 2.1 elevation, 10 arc-minutes", "gbif_download_key": metadata["gbif_download_key"],
                     "plant_points": metadata["unique_occurrence_count"]},
        "bands": BANDS, "butterflies": butterflies(data, names, grid), "plants": elevation, "plant_countries": countries,
    }, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Wrote elevation of {len(names)} butterflies and {len(elevation)} plants to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
