#!/usr/bin/env python3
"""Check that every published host-plant photo has an open license and a credit of its own.

Reads gallery_taxa/ and host_plant_gallery_preview.json. With --archive, every photo is also compared with the
multimedia.txt of the GBIF download, so a license or name taken from the specimen record cannot pass.

The rules are written out here, not imported from the builder, so a change there cannot pass unnoticed.

Usage: python scripts/host_plants/verify_gallery_media_licenses.py [--archive DOWNLOAD.zip] [--data-dir DIR]
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterator

HOST_PLANT_DIR = Path(__file__).resolve().parents[2] / "public" / "data" / "host_plants"
MIN_PLANTS_WITH_PHOTOS = 485

VERSIONS = ("1.0", "2.0", "3.0", "4.0")
# License code: (license page, commercial use allowed)
LICENSES = {
    "CC0 1.0": ("https://creativecommons.org/publicdomain/zero/1.0/", True),
    **{f"CC BY {v}": (f"https://creativecommons.org/licenses/by/{v}/", True) for v in VERSIONS},
    **{f"CC BY-NC {v}": (f"https://creativecommons.org/licenses/by-nc/{v}/", False) for v in VERSIONS},
}
PLACEHOLDER_NAMES = {"", "anon", "anon.", "(anon.)", "anonymous", "unknown", "none", "null", "nan", "na", "n/a", "s.n.", "s. n.",
                     "sn", "not given", "not available", "not provided", "not recorded", "no data", "no name", "no disponible",
                     "sin nombre", "sin datos", "desconocido", "-", "?", "."}
SPECIMEN_CODE = re.compile(r"\b(?:CAM|FS|FD)[-_]?\d{3,}\b")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def same_text(a: str | None, b: str | None) -> bool:
    """Equal apart from spacing and separators at the ends."""
    return re.sub(r"\s+", " ", a or "").strip(" ;,|<>") == re.sub(r"\s+", " ", b or "").strip(" ;,|<>")


def item_errors(item: dict[str, Any]) -> list[str]:
    """What is wrong with one published photo, from the item alone."""
    errors = []
    code = item.get("media_license")
    if code not in LICENSES:
        return [f"license is {code!r}"]
    url, commercial = LICENSES[code]
    if item.get("media_license_url") != url:
        errors.append(f"license page {item.get('media_license_url')!r} is not that of {code}")
    if item.get("media_commercial_safe") is not commercial:
        errors.append(f"media_commercial_safe is {item.get('media_commercial_safe')!r} for {code}")
    creator, basis = item.get("media_creator"), item.get("media_creator_basis")
    if basis == "cc0_uncredited":
        if code != "CC0 1.0" or creator is not None:
            errors.append("only a CC0 photo without a name may be uncredited")
    elif basis not in ("media.creator", "media.rightsHolder"):
        errors.append(f"media_creator_basis is {basis!r}")
    elif not isinstance(creator, str) or creator.strip().lower() in PLACEHOLDER_NAMES:
        errors.append(f"creator is {creator!r}")
    text = json.dumps(item, ensure_ascii=False)
    if SPECIMEN_CODE.search(text):
        errors.append("contains a specimen code")
    if EMAIL.search(text):
        errors.append("contains an email address")
    return errors


def index_errors(index: dict[str, Any], items: list[dict[str, Any]]) -> list[str]:
    """The photo counts of a plant's index.json against its pages."""
    expected = {
        "total_images": len(items), "eligible_photo_count": len(items),
        "commercial_safe_photo_count": sum(item.get("media_commercial_safe") is True for item in items),
        "license_counts": dict(Counter(item.get("media_license") for item in items))}
    return [f"{key} is {index.get(key)!r}, its pages give {value!r}" for key, value in expected.items() if index.get(key) != value]


def read_media(archive_path: Path, wanted: set[str]) -> dict[tuple[str, str], list[dict[str, str]]]:
    media = defaultdict(list)
    for row in archive_rows(archive_path):
        if row["gbifID"] in wanted:
            media[row["gbifID"], row["identifier"].strip()].append(row)
    return media


def archive_rows(archive_path: Path) -> Iterator[dict[str, str]]:
    csv.field_size_limit(sys.maxsize)
    with zipfile.ZipFile(archive_path) as archive, archive.open("multimedia.txt") as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8", newline=""), delimiter="\t",
                                  quoting=csv.QUOTE_NONE)


def archive_errors(item: dict[str, Any], media: dict[tuple[str, str], list[dict[str, str]]]) -> list[str]:
    """The published license and names against GBIF's own entry for this image."""
    rows = media.get((item["gbifID"], item["image_url"]))
    if not rows:
        return ["GBIF lists no such image for this record"]
    errors = []
    page = (item.get("media_license_url") or "").removeprefix("https://").rstrip("/")
    for row in rows:
        listed = re.sub(r"^https?://(www\.)?", "", row["license"].strip().lower())
        listed = re.sub(r"/(legalcode|deed)(\.en)?/?$", "", listed).rstrip("/")
        if listed != page:
            errors.append(f"GBIF gives this image the license {row['license']!r}")
    basis = item.get("media_creator_basis")
    if basis == "cc0_uncredited":
        if any(row[field].strip().lower() not in PLACEHOLDER_NAMES for row in rows for field in ("creator", "rightsHolder")):
            errors.append("GBIF names a creator or rights holder")
    elif basis in ("media.creator", "media.rightsHolder"):
        if not any(same_text(row[basis.removeprefix("media.")], item.get("media_creator")) for row in rows):
            errors.append(f"GBIF's {basis} is not {item.get('media_creator')!r}")
    if item.get("media_rights_holder") and not any(same_text(row["rightsHolder"], item["media_rights_holder"]) for row in rows):
        errors.append(f"GBIF's rightsHolder is not {item['media_rights_holder']!r}")
    return errors


def verify(data_dir: Path, archive_path: Path | None = None) -> tuple[list[str], dict[str, Any]]:
    errors: list[str] = []
    published: list[tuple[str, dict]] = []
    folders = sorted(path for path in (data_dir / "gallery_taxa").iterdir() if path.is_dir())
    with_photos = commercial = 0
    for folder in folders:
        index = json.loads((folder / "index.json").read_text(encoding="utf-8"))
        pages = sorted(folder.glob("page_*.json"))
        if [f"gallery_taxa/{folder.name}/{page.name}" for page in pages] != index["pages"]:
            errors.append(f"{folder.name}: the index does not list exactly the pages in the folder")
        items = [item for page in pages for item in json.loads(page.read_text(encoding="utf-8"))["items"]]
        errors += [f"{folder.name}: {problem}" for problem in index_errors(index, items)]
        with_photos += bool(items)
        commercial += any(item.get("media_commercial_safe") is True for item in items)
        published += [(f"{folder.name} {item.get('gallery_id')}", item) for item in items]
    preview = json.loads((data_dir / "host_plant_gallery_preview.json").read_text(encoding="utf-8"))["items"]
    known = {(item["host_taxon_slug"], item["gallery_id"]): item for _place, item in published}
    for item in preview:
        place = f"preview {item.get('host_taxon_slug')} {item.get('gallery_id')}"
        published.append((place, item))
        if known.get((item.get("host_taxon_slug"), item.get("gallery_id"))) != item:
            errors.append(f"{place}: differs from the gallery pages")

    media = read_media(archive_path, {item["gbifID"] for _place, item in published}) if archive_path else None
    for place, item in published:
        problems = item_errors(item) + (archive_errors(item, media) if media is not None else [])
        errors += [f"{place}: {problem}" for problem in problems]
    photos = [item for place, item in published[:len(published) - len(preview)]]
    return errors, {
        "plants_with_photos": with_photos, "plants_with_commercial_safe_photos": commercial,
        "photos": len(photos), "unique_photos": len({item["gallery_id"] for item in photos}), "preview_photos": len(preview),
        "commercial_safe_photos": sum(item.get("media_commercial_safe") is True for item in photos),
        "licenses": dict(sorted(Counter(str(item.get("media_license")) for item in photos).items())),
        "credit_basis": dict(sorted(Counter(str(item.get("media_creator_basis")) for item in photos).items())),
        "compared_with_archive": media is not None}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-dir", type=Path, default=HOST_PLANT_DIR)
    parser.add_argument("--archive", type=Path, help="GBIF download to compare every photo with.")
    parser.add_argument("--min-plants", type=int, default=MIN_PLANTS_WITH_PHOTOS)
    args = parser.parse_args()
    errors, summary = verify(args.data_dir, args.archive)
    if summary["plants_with_photos"] < args.min_plants:
        errors.append(f"Only {summary['plants_with_photos']} plants have photos, expected at least {args.min_plants}.")
    print(json.dumps(summary, indent=2))
    for error in errors[:50]:
        print(f"ERROR: {error}")
    if errors:
        print(f"{len(errors)} problems.")
        return 1
    print("Every published photo has an open license and a credit of its own.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
