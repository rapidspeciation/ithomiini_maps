"""Sort the mapped host-plant points into one-degree cells, so the app can list the plants near a place.

Reads the points each plant shows on the map (taxon_occurrence_refs/ and occurrence_chunks/) and writes:
- area_cells/<cell>.json: {"taxa": [slug], "rows": [[taxon index, lat, lng, uncertainty in m or null, gbifID]]}
- area_cells/index.json: the cells that have points, with their row counts, and when the points were built

A cell is named by its south-west corner: N00_W077 covers 0 to 1 degrees north and 77 to 76 degrees west. A circle
of 25 km touches at most four cells in the study area. host_plant_pipeline.py --build-maps runs this after the maps.

    python scripts/host_plants/build_area_cells.py [output folder]
"""
from __future__ import annotations

import json
import math
import shutil
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.host_plants.build_host_plant_taxon_shards import write_json  # noqa: E402

HOST_PLANTS = ROOT / "public" / "data" / "host_plants"
CELL_DEGREES = 1


def cell_name(lat: float, lng: float) -> str:
    south, west = math.floor(lat), math.floor(lng)
    return f"{'S' if south < 0 else 'N'}{abs(south):02d}_{'W' if west < 0 else 'E'}{abs(west):03d}"


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def build_area_cells(folder: Path = HOST_PLANTS) -> dict[str, Any]:
    """Write area_cells/ from the map files in `folder` and return its index."""
    metadata = read_json(folder / "host_plant_layers_manifest.json")["metadata"]
    chunks = {name: read_json(folder / name)["records"] for name in metadata["occurrence_chunks"]}
    cells: dict[str, dict[str, list[tuple]]] = defaultdict(lambda: defaultdict(list))
    for slug, ref in metadata["occurrence_refs_by_taxon"].items():
        for name, indexes in read_json(folder / ref)["chunks"].items():
            for index in indexes:
                record = chunks[name][index]
                cells[cell_name(record["lat"], record["lng"])][slug].append(
                    (record["lat"], record["lng"], record.get("coordinateUncertaintyInMeters"), record["gbifID"]))

    out = folder / "area_cells"
    if out.exists():
        shutil.rmtree(out)
    counts = {}
    for cell, plants in sorted(cells.items()):
        taxa = sorted(plants)
        rows = [[index, *row] for index, slug in enumerate(taxa) for row in sorted(plants[slug], key=lambda row: str(row[3]))]
        write_json(out / f"{cell}.json", {"taxa": taxa, "rows": rows})
        counts[cell] = len(rows)
    index = {
        "metadata": {
            "map_metadata_generated_at": metadata.get("map_metadata_generated_at"),
            "gbif_download_doi": metadata.get("gbif_download_doi"),
            "cell_degrees": CELL_DEGREES,
            "rows": sum(counts.values()),
        },
        "cells": counts,
    }
    write_json(out / "index.json", index)
    return index


if __name__ == "__main__":
    built = build_area_cells(Path(sys.argv[1]) if len(sys.argv) > 1 else HOST_PLANTS)
    print(f"Wrote {built['metadata']['rows']:,} plant points in {len(built['cells'])} cells.")
