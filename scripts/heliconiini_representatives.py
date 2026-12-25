#!/usr/bin/env python3
"""Add the Heliconiini photos to the Wings Atlas mimicry catalog.

The chosen photos live in mimicry_visual_audit_overrides.json under
"heliconiini_representatives": every one was checked by eye against the
Pérochon et al. (2025) type plate of its ring, and is CC0 or CC BY 4.0.
Ithomiini entries of the catalog are never changed.

  python scripts/heliconiini_representatives.py                    # rewrite the catalog and plates
  python scripts/heliconiini_representatives.py --verify-licenses  # ask iNaturalist again

Plates need the archive cached by scripts/fetch_perochon_public_zenodo.py.
"""
import argparse
import json
import re
import time
import urllib.parse
import urllib.request
import zipfile
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "public/data/mimicry_representatives.json"
MANIFEST = ROOT / "public/data/data_manifest.json"
SELECTION = Path(__file__).with_name("mimicry_visual_audit_overrides.json")
SELECTION_KEY = "heliconiini_representatives"
ARCHIVE = ROOT / ".cache/perochon_public/Heliconiini_Phenotypic_Classification.zip"
TRIBE = "Heliconiini"
PLATE_SIZE = 400
INAT_LICENSES = {"cc0": "CC0", "cc-by": "CC-BY-4.0"}
PLATE_FIELDS = {
    "photo_type": "museum",
    "source": "Pérochon et al. (2025)",
    "license": "CC-BY-4.0",
    "credit": "Chris Jiggins / Pérochon et al. (2025) (CC-BY-4.0)",
    "img_w": PLATE_SIZE,
    "img_h": PLATE_SIZE,
    "crop_box": [0, 0, 1, 1],
}


def load_selection(path=SELECTION):
    return json.loads(Path(path).read_text())[SELECTION_KEY]


def public_entry(rep):
    """Catalog entry of one selected photo. `plate` stays in the selection file."""
    entry = {k: v for k, v in rep.items() if k != "plate"}
    if "plate" in rep:
        entry = {**entry, **PLATE_FIELDS}
    return {**entry, "tribe": TRIBE}


def add_heliconiini(rings, selection, ring_tribes):
    """Append the Heliconiini photos after the Ithomiini ones. Running it twice changes nothing."""
    assert set(selection) == {r for r, tribes in ring_tribes.items() if TRIBE in tribes}
    out = {ring: [r for r in reps if r.get("tribe") != TRIBE] for ring, reps in rings.items()}
    for ring, reps in selection.items():
        out[ring] = out.get(ring, []) + [public_entry(r) for r in reps]
    assert set(out) == set(ring_tribes) | {"Sex-dependent"}
    return dict(sorted(out.items()))


def render_plate(data):
    """Trim a type plate and centre it on a white square."""
    plate = Image.open(BytesIO(data)).convert("RGBA")
    flat = Image.new("RGBA", plate.size, "white")
    flat.alpha_composite(plate)
    # The plates have a faint off-white box around the wings.
    flat = flat.convert("RGB").point(lambda v: 255 if v >= 249 else v)
    flat = flat.crop(ImageChops.difference(flat, Image.new("RGB", flat.size, "white")).getbbox())
    scale = 0.95 * PLATE_SIZE / max(flat.size)
    flat = flat.resize([round(v * scale) for v in flat.size], Image.Resampling.LANCZOS)
    square = Image.new("RGB", (PLATE_SIZE, PLATE_SIZE), "white")
    square.paste(flat, [(PLATE_SIZE - v) // 2 for v in flat.size])
    return square


def write_plates(selection, archive=ARCHIVE):
    with zipfile.ZipFile(archive) as z:
        for reps in selection.values():
            for rep in reps:
                if "plate" in rep:
                    dest = ROOT / "public" / rep["image_url"]
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    render_plate(z.read(rep["plate"])).save(dest, "WEBP", quality=85, method=6)
                    assert dest.stat().st_size < 30_000, dest


def verify_licenses(selection):
    """Compare every selected iNaturalist photo with the licence iNaturalist reports now."""
    photos = {}
    for ring, reps in selection.items():
        for rep in reps:
            if "plate" not in rep:
                observation = rep["observation_url"].rsplit("/", 1)[-1]
                photo = re.search(r"/photos/(\d+)/", rep["image_url"])[1]
                photos[photo] = (observation, rep["license"], ring)
    observations = sorted({o for o, _, _ in photos.values()})
    live = {}
    for i in range(0, len(observations), 100):
        query = urllib.parse.urlencode({"id": ",".join(observations[i:i + 100]), "per_page": 100})
        request = urllib.request.Request(
            f"https://api.inaturalist.org/v1/observations?{query}",
            headers={"User-Agent": "biodiversity-atlas-licence-check/1.0"})
        with urllib.request.urlopen(request, timeout=60) as response:
            for obs in json.load(response)["results"]:
                live.update({(str(obs["id"]), str(p["id"])): p["license_code"] for p in obs["photos"]})
        time.sleep(1)
    bad = [(ring, photo, live.get((obs, photo))) for photo, (obs, license_, ring) in photos.items()
           if INAT_LICENSES.get(live.get((obs, photo))) != license_]
    assert not bad, bad
    return len(photos)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--verify-licenses", action="store_true")
    args = parser.parse_args()
    selection = load_selection()
    if args.verify_licenses:
        print(f"{verify_licenses(selection)} iNaturalist photos are still CC0 or CC BY")
        return
    catalog = json.loads(CATALOG.read_text())
    ring_tribes = json.loads(MANIFEST.read_text())["ring_tribes"]
    updated = {**catalog, "ring_tribes": ring_tribes,
               "rings": add_heliconiini(catalog["rings"], selection, ring_tribes)}
    write_plates(selection)
    if updated != catalog:
        updated["generated_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        CATALOG.write_text(json.dumps(updated, separators=(",", ":"), ensure_ascii=False, allow_nan=False))
    print(f"{len(updated['rings'])} rings, {sum(map(len, updated['rings'].values()))} photos")


if __name__ == "__main__":
    main()
