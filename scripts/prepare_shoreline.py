"""Prepare GSHHG 2.3.7 full-resolution level 1 for nearest-land QC."""

import sys
import shapely
import geopandas as gpd
from pathlib import Path

src = f"zip://{Path(sys.argv[1]).resolve()}!GSHHS_shp/f/GSHHS_f_L1.shp"
data = gpd.read_file(src, bbox=(-122, -42, -28, 27), columns=[])
print(len(data), data.crs)
polys = []


def divide(g):
    if g.is_empty:
        return
    if g.geom_type != "Polygon":
        for x in getattr(g, "geoms", []):
            divide(x)
        return
    a, b, c, d = g.bounds
    if shapely.get_num_coordinates(g) < 1500 or max(c - a, d - b) < 0.1:
        polys.append(g)
        return
    if c - a > d - b:
        m = (a + c) / 2
        for k in [(a - 1, b - 1, m, d + 1), (m, b - 1, c + 1, d + 1)]:
            divide(shapely.clip_by_rect(g, *k))
    else:
        m = (b + d) / 2
        for k in [(a - 1, b - 1, c + 1, m), (a - 1, m, c + 1, d + 1)]:
            divide(shapely.clip_by_rect(g, *k))


for g in data.geometry:
    divide(shapely.clip_by_rect(g, -122, -42, -28, 27))
folder = (
    Path(__file__).resolve().parents[1]
    / "sdm/data/env_variables"
    / "gshhs_f_neotropics"
)
folder.mkdir(parents=True, exist_ok=True)
gpd.GeoDataFrame(geometry=polys, crs=4326).to_file(folder / "gshhs_f_neotropics.shp")
print(len(polys))
