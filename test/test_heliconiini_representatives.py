import json
import re
import sys
from pathlib import Path

import pytest
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import heliconiini_representatives as hr  # noqa: E402

CATALOG = json.loads(hr.CATALOG.read_text())
RING_TRIBES = json.loads(hr.MANIFEST.read_text())["ring_tribes"]
SELECTION = hr.load_selection()
PHOTOS = [(ring, rep) for ring, reps in CATALOG["rings"].items() for rep in reps if rep.get("tribe")]


def test_catalog_covers_every_ring_and_matches_the_selection():
    assert CATALOG["schema_version"] == 1
    assert CATALOG["ring_tribes"] == RING_TRIBES
    assert list(CATALOG["rings"]) == sorted([*RING_TRIBES, "Sex-dependent"])
    assert hr.add_heliconiini(CATALOG["rings"], SELECTION, RING_TRIBES) == CATALOG["rings"]


def test_shared_rings_keep_ithomiini_photos_first():
    for ring, tribes in RING_TRIBES.items():
        added = [rep.get("tribe") == "Heliconiini" for rep in CATALOG["rings"][ring]]
        assert added == sorted(added)
        assert any(added) == ("Heliconiini" in tribes)
        if len(tribes) == 2:
            assert not added[0]


@pytest.mark.parametrize("ring,rep", PHOTOS, ids=lambda v: v if isinstance(v, str) else v["id"])
def test_photo_is_open_and_its_crop_is_square(ring, rep):
    assert rep["license"] in {"CC0", "CC-BY-4.0"}
    assert rep["credit"] and rep["observation_url"].startswith("https://")
    x, y, w, h = rep["crop_box"]
    assert min(x, y) >= 0 and max(x + w, y + h) <= 1.001
    assert w * rep["img_w"] == pytest.approx(h * rep["img_h"], abs=2)
    if rep["photo_type"] == "living":
        assert re.match(r"https://inaturalist-open-data\.s3\.amazonaws\.com/photos/\d+/original\.", rep["image_url"])
    else:
        path = ROOT / "public" / rep["image_url"]
        assert Image.open(path).size == (400, 400)
        assert path.stat().st_size < 30_000


def test_species_and_subspecies_are_listed_once_per_ring():
    for ring, reps in SELECTION.items():
        taxa = [(rep["scientific_name"], rep["subspecies"]) for rep in reps]
        assert len(taxa) == len(set(taxa)), ring
