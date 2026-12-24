"""The area cells hold exactly the points that the host-plant map shows, plant by plant."""
import json
from collections import defaultdict
from pathlib import Path

from scripts.host_plants.build_area_cells import build_area_cells, cell_name

LIVE = Path(__file__).resolve().parents[1] / "public" / "data" / "host_plants"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def points_on_map(folder):
    metadata = read(folder / "host_plant_layers_manifest.json")["metadata"]
    chunks = {name: read(folder / name)["records"] for name in metadata["occurrence_chunks"]}
    return {
        slug: sorted(str(chunks[name][i]["gbifID"]) for name, indexes in read(folder / ref)["chunks"].items() for i in indexes)
        for slug, ref in metadata["occurrence_refs_by_taxon"].items()}, metadata


def points_in_cells(folder):
    index, points = read(folder / "area_cells" / "index.json"), defaultdict(list)
    files = {path.stem for path in (folder / "area_cells").glob("*.json")} - {"index"}
    assert files == set(index["cells"])
    for cell, count in index["cells"].items():
        data = read(folder / "area_cells" / f"{cell}.json")
        assert len(data["rows"]) == count
        for taxon, lat, lng, _uncertainty, gbif_id in data["rows"]:
            assert cell_name(lat, lng) == cell
            points[data["taxa"][taxon]].append(str(gbif_id))
    return {slug: sorted(ids) for slug, ids in points.items()}, index


def test_live_cells_hold_the_same_gbif_records_as_the_plant_maps():
    on_map, metadata = points_on_map(LIVE)
    in_cells, index = points_in_cells(LIVE)
    assert in_cells == on_map
    assert index["metadata"]["rows"] == sum(map(len, on_map.values()))
    # Cells left over from an older map would pass every check above that reads only their own index.
    assert index["metadata"]["map_metadata_generated_at"] == metadata["map_metadata_generated_at"]


def test_cells_are_named_by_their_south_west_corner():
    assert cell_name(0.0101, -76.2593) == "N00_W077"
    assert cell_name(-0.0001, -77.0) == "S01_W077"
    assert cell_name(-23.46, -46.75) == "S24_W047"
    assert cell_name(5, 0) == "N05_E000"


def test_a_rebuild_replaces_the_old_cells(tmp_path):
    def write(name, data):
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(json.dumps(data))
    write("host_plant_layers_manifest.json", {"metadata": {
        "map_metadata_generated_at": "2026", "occurrence_chunks": {"occurrence_chunks/a.json": {}},
        "occurrence_refs_by_taxon": {"species_x": "refs/x.json", "genus_x": "refs/g.json"}}})
    write("occurrence_chunks/a.json", {"records": [
        {"gbifID": "1", "lat": 0.5, "lng": -76.5, "coordinateUncertaintyInMeters": 30}, {"gbifID": "2", "lat": -0.5, "lng": -76.5}]})
    write("refs/x.json", {"chunks": {"occurrence_chunks/a.json": [0]}})
    write("refs/g.json", {"chunks": {"occurrence_chunks/a.json": [0, 1]}})
    write("area_cells/N99_W099.json", {"taxa": [], "rows": []})
    build_area_cells(tmp_path)
    in_cells, _ = points_in_cells(tmp_path)
    assert in_cells == {"species_x": ["1"], "genus_x": ["1", "2"]}
    assert read(tmp_path / "area_cells" / "N00_W077.json")["rows"] == [[0, 0.5, -76.5, 30, "1"], [1, 0.5, -76.5, 30, "1"]]
