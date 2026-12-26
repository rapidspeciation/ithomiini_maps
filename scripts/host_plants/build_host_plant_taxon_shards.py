"""Build the app's compact host-plant map and photo files from one GBIF download.

host_plant_pipeline.py --build-maps calls build_maps(). It writes:
- occurrence_chunks/: map points, each stored once; a plant's own points are never split over two chunks
- taxon_occurrence_refs/: which points belong to each plant
- gallery_taxa/<slug>/ and host_plant_gallery_preview.json: photos with an open license of their own (media_license.py)

Run as a script, it writes only the photo files again and leaves every map point as it is:
    python scripts/host_plants/build_host_plant_taxon_shards.py --rebuild-galleries --archive DOWNLOAD.zip
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import shutil
import sys
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Iterator

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.host_plants.media_license import (  # noqa: E402
    LICENSE_POLICY, is_private, parse_media_credit, parse_media_license)

HOST_PLANT_DIR = PROJECT_ROOT / "public" / "data" / "host_plants"
MAX_POINTS_PER_SPECIES = 2_000
MAX_PHOTOS_PER_SPECIES = 120
MAX_COORDINATE_UNCERTAINTY_METERS = 100_000
COORDINATE_DECIMALS = 4
# From about 1 km to 500 km. The finest grid that fits the limit is used.
GRID_DEGREES = (0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5)
OCCURRENCE_CHUNK_SIZE = 5_000
GALLERY_PAGE_SIZE = 40
GALLERY_PREVIEW_PER_CATEGORY = 3
GALLERY_PREVIEW_DATASET = "host_plant_gallery_preview.json"
GALLERY_TAXON_KEYS = ("gallery_count", "gallery_total_records", "eligible_photo_count", "commercial_safe_photo_count")

PHOTO_CONTEXTS = {
    "field": {"label": "Field observation", "basis": {"HUMAN_OBSERVATION", "MACHINE_OBSERVATION", "OBSERVATION"}},
    "ambiguous": {"label": "Ambiguous", "basis": {"OCCURRENCE"}},
    "preserved": {"label": "Preserved specimen", "basis": {"PRESERVED_SPECIMEN", "MATERIAL_SAMPLE", "MATERIAL_CITATION"}},
}
# GBIF answers a request for PRESENT records with the newer word DETECTED.
PRESENT = {"PRESENT", "DETECTED"}
PHOTO_CONTEXT_ORDER = ["field", "ambiguous", "preserved"]


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def file_slug(slug: str) -> str:
    return re.sub(r"[^a-z0-9_]+", "_", slug.lower())


def photo_context(basis: str | None) -> str:
    return next((key for key, value in PHOTO_CONTEXTS.items() if basis in value["basis"]), "ambiguous")


# --- reading the archive

def archive_rows(archive: zipfile.ZipFile, name: str, columns: Iterable[str]) -> Iterator[dict[str, str]]:
    """Rows of a tab-separated archive file. GBIF does not quote values, so a lone quote mark is ordinary text."""
    csv.field_size_limit(sys.maxsize)
    with archive.open(name) as raw:
        reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8", newline=""), delimiter="\t", quoting=csv.QUOTE_NONE)
        header = next(reader)
        places = [(column, header.index(column)) for column in columns]
        for row in reader:
            yield {column: row[index] for column, index in places}


OCCURRENCE_COLUMNS = (
    "gbifID", "taxonKey", "acceptedTaxonKey", "speciesKey", "genusKey", "species", "acceptedScientificName",
    "decimalLongitude", "decimalLatitude", "coordinateUncertaintyInMeters", "basisOfRecord", "eventDate",
    "countryCode", "datasetName", "publisher", "occurrenceStatus", "institutionCode",
)
# Fields that only the photo files use, so the map points stay small.
GALLERY_ONLY_FIELDS = {"source", "institutionCode"}


def gallery_fields(row: dict[str, str]) -> dict[str, str | None]:
    return {"source": row["datasetName"] or row["publisher"] or "GBIF",
            "institutionCode": row["institutionCode"].strip() or None}


def read_records(archive: zipfile.ZipFile, keys: set[str], extent: dict[str, float]) -> tuple[dict[str, list[dict]], Counter]:
    """Usable records by the plant key they belong to. A record can belong to a species and to its variety."""
    from scripts.country_utils import standardize_country

    by_key: dict[str, list[dict]] = defaultdict(list)
    counts: Counter[str] = Counter()
    for row in archive_rows(archive, "occurrence.txt", OCCURRENCE_COLUMNS):
        counts["read"] += 1
        belongs_to = keys & {row["taxonKey"], row["acceptedTaxonKey"], row["speciesKey"], row["genusKey"]}
        if not belongs_to:
            counts["no_matching_plant"] += 1
            continue
        lng, lat = float(row["decimalLongitude"]), float(row["decimalLatitude"])
        if not (extent["min_lon"] <= lng <= extent["max_lon"] and extent["min_lat"] <= lat <= extent["max_lat"]):
            counts["outside_extent"] += 1
            continue
        if row["occurrenceStatus"].upper() not in PRESENT:
            counts["not_present"] += 1
            continue
        uncertainty = float(row["coordinateUncertaintyInMeters"]) if row["coordinateUncertaintyInMeters"] else None
        if uncertainty is not None and uncertainty > MAX_COORDINATE_UNCERTAINTY_METERS:
            counts["uncertainty_over_100_km"] += 1
            continue
        counts["usable"] += 1
        record = {
            "gbifID": row["gbifID"],
            "lat": round(lat, COORDINATE_DECIMALS),
            "lng": round(lng, COORDINATE_DECIMALS),
            "eventDate": row["eventDate"][:10] or None,
            "country": standardize_country(row["countryCode"]) or None,
            "coordinateUncertaintyInMeters": round(uncertainty) if uncertainty is not None else None,
            "species": row["species"] or row["acceptedScientificName"] or None,
            "basisOfRecord": row["basisOfRecord"] or None,
            **gallery_fields(row),
        }
        for key in belongs_to:
            by_key[key].append(record)
    return by_key, counts


MEDIA_COLUMNS = ("gbifID", "type", "format", "identifier", "license", "creator", "rightsHolder", "publisher")


def read_photos(archive: zipfile.ZipFile, wanted: set[str]) -> dict[str, list[dict[str, Any]]]:
    """The photos of each record that may be published. License and credit are those of the image, never of the record."""
    photos: dict[str, dict[str, dict[str, Any] | None]] = defaultdict(dict)
    for row in archive_rows(archive, "multimedia.txt", MEDIA_COLUMNS):
        url = row["identifier"].strip()
        if (row["gbifID"] not in wanted or not url.startswith(("http://", "https://"))
                or row["type"].lower() not in {"", "stillimage"}
                or (row["format"] and not row["format"].lower().startswith("image/"))):
            continue
        rights = parse_media_license(row["license"])
        credit = rights and parse_media_credit(row["creator"], row["rightsHolder"], rights["media_license"])
        allowed = credit and not is_private(row["creator"], row["rightsHolder"], row["publisher"])
        own = photos[row["gbifID"]]
        # An image listed twice under different terms has no clear license, so one refusal is enough.
        if not allowed:
            own[url] = None
        else:
            own.setdefault(url, {"image_url": url, **rights, **credit})
    kept = {gbif_id: [photo for photo in own.values() if photo] for gbif_id, own in photos.items()}
    return {gbif_id: own for gbif_id, own in kept.items() if own}


# --- choosing points

def preference(record: dict[str, Any], photos: dict[str, list[dict]]) -> tuple:
    """Sort key: photo first, then a precise position, then a recent date. The GBIF ID settles ties."""
    metres = record["coordinateUncertaintyInMeters"]
    precision = 2 if metres is None else 0 if metres <= 1_000 else 1 if metres <= 10_000 else 3
    year = record["eventDate"][:4] if record["eventDate"] else ""
    return (not photos.get(record["gbifID"]), precision, -int(year) if year.isdigit() else 0, int(record["gbifID"]))


def cell(record: dict[str, Any], degrees: float) -> tuple[int, int]:
    return int(record["lat"] // degrees), int(record["lng"] // degrees)


def thin(records: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    """At most `limit` records, spread over the whole range. `records` must be in order of preference.

    The four outermost records always stay. Then every occupied cell of the finest grid that fits keeps its best
    record, and the remaining places go to cells of the next finer grid, in an order fixed by a hash.
    """
    if len(records) <= limit:
        return records
    chosen: dict[str, dict] = {}
    for field in ("lat", "lng"):
        for pick in (min, max):
            record = pick(records, key=lambda item: item[field])
            chosen[record["gbifID"]] = record

    def best_per_cell(degrees: float) -> dict[tuple[int, int], dict]:
        best: dict[tuple[int, int], dict] = {}
        for record in records:
            best.setdefault(cell(record, degrees), record)
        return best

    level = next((i for i, degrees in enumerate(GRID_DEGREES)
                  if len({cell(record, degrees) for record in records}) <= limit - len(chosen)), None)
    if level is None:
        raise ValueError(f"{len(records)} records cannot be spread over {limit} places.")
    for record in best_per_cell(GRID_DEGREES[level]).values():
        chosen[record["gbifID"]] = record

    def fill(candidates: Iterable[dict]) -> None:
        for record in candidates:
            if len(chosen) >= limit:
                return
            chosen.setdefault(record["gbifID"], record)

    if level:
        finer = GRID_DEGREES[level - 1]
        taken = {cell(record, finer) for record in chosen.values()}
        free = {place: record for place, record in best_per_cell(finer).items() if place not in taken}
        fill(free[place] for place in sorted(free, key=lambda p: hashlib.sha256(f"{p[0]},{p[1]}".encode()).digest()))
    fill(records)
    return [record for record in records if record["gbifID"] in chosen]


def map_points(records: list[dict], photos: dict[str, list[dict]]) -> tuple[list[dict], int]:
    """The points to publish for one plant, and how many distinct places GBIF has for it."""
    places: dict[tuple[float, float], dict] = {}
    for record in sorted(records, key=lambda item: preference(item, photos)):
        places.setdefault((record["lat"], record["lng"]), record)
    return thin(list(places.values()), MAX_POINTS_PER_SPECIES), len(places)


# --- writing

def pack_chunks(groups: list[list[dict]]) -> tuple[list[list[dict]], dict[str, tuple[int, int]]]:
    """Fill chunks with whole groups, so one plant is one file to load. Shared records are stored once."""
    chunks: list[list[dict]] = [[]]
    places: dict[str, tuple[int, int]] = {}
    for group in groups:
        new = [record for record in group if record["gbifID"] not in places]
        if chunks[-1] and len(chunks[-1]) + len(new) > OCCURRENCE_CHUNK_SIZE:
            chunks.append([])
        for record in new:
            places[record["gbifID"]] = (len(chunks) - 1, len(chunks[-1]))
            chunks[-1].append(record)
    return chunks, places


def has_photo(record: dict, photos: dict[str, list[dict]]) -> bool:
    return bool(photos.get(record["gbifID"])) and not is_private(record["institutionCode"])


def gallery_items(records: list[dict], photos: dict[str, list[dict]], taxon: dict[str, Any]) -> list[dict[str, Any]]:
    """Photos of one plant: the first photo of every record, field photos and recent ones first, then second photos."""
    def order(record: dict) -> tuple:
        return (PHOTO_CONTEXT_ORDER.index(photo_context(record["basisOfRecord"])),
                -int(re.sub(r"\D", "", record["eventDate"] or "").ljust(8, "0")), int(record["gbifID"]))

    pictured = sorted((record for record in records if has_photo(record, photos)), key=order)
    seen: set[str] = set()
    chosen = []
    for turn in range(max((len(photos[record["gbifID"]]) for record in pictured), default=0)):
        for record in pictured:
            own = photos[record["gbifID"]]
            if turn < len(own) and own[turn]["image_url"] not in seen and len(chosen) < MAX_PHOTOS_PER_SPECIES:
                seen.add(own[turn]["image_url"])
                chosen.append((order(record), turn, record, own[turn]))
    chosen.sort(key=lambda entry: entry[:2])
    return [{key: value for key, value in {
        "id": record["gbifID"],
        "gallery_id": f"{record['gbifID']}|{photo['image_url']}",
        "gbifID": record["gbifID"],
        **photo,
        "image_is_fallback": False,
        "scientific_name": taxon["canonical_name"],
        "subspecies": record["species"] or taxon["canonical_name"],
        "observation_date": record["eventDate"],
        "basisOfRecord": record["basisOfRecord"],
        "photo_context": photo_context(record["basisOfRecord"]),
        "source": record["source"],
        "institution_code": record["institutionCode"],
        "country": record["country"],
        "lat": record["lat"],
        "lng": record["lng"],
        "observation_url": f"https://www.gbif.org/occurrence/{record['gbifID']}",
        "host_taxon_slug": taxon["slug"],
        "host_taxon_rank": taxon["rank"],
        "host_family": taxon["family"],
        "duplicate_image_record_count": 1,
        "gallery_kind": "host-plants",
    }.items() if value is not None} for _order, _turn, record, photo in chosen]


class GalleryWriter:
    """Writes the photo files of one plant after the other, then the preview and the manifest entries."""

    def __init__(self, output_dir: Path, photos: dict[str, list[dict]]):
        self.output_dir, self.photos = output_dir, photos
        self.indexes: dict[str, str] = {}
        self.preview: list[dict] = []
        self.preview_stats: dict[str, dict] = {}

    def add(self, taxon: dict[str, Any], records: list[dict]) -> None:
        slug = taxon["slug"]
        pictured = sum(1 for record in records if has_photo(record, self.photos))
        items = gallery_items(records, self.photos, taxon)
        counts = {"eligible_photo_count": len(items),
                  "commercial_safe_photo_count": sum(item["media_commercial_safe"] for item in items)}
        taxon.update({"gallery_count": pictured, "gallery_total_records": len(records), **counts})
        if not items:
            return
        folder = f"gallery_taxa/{file_slug(slug)}"
        pages = []
        for start in range(0, len(items), GALLERY_PAGE_SIZE):
            pages.append(f"{folder}/page_{len(pages) + 1:03d}.json")
            write_json(self.output_dir / pages[-1], {"items": items[start:start + GALLERY_PAGE_SIZE]})
        stats = {"total_records": len(records), "records_with_images": pictured,
                 "records_without_images": len(records) - pictured}
        self.indexes[slug] = f"{folder}/index.json"
        write_json(self.output_dir / self.indexes[slug], {
            "stats_by_slug": {slug: stats}, "total_images": len(items), "page_size": GALLERY_PAGE_SIZE, "pages": pages,
            **counts, "license_counts": dict(sorted(Counter(item["media_license"] for item in items).items()))})
        shown: Counter[str] = Counter()
        for item in items:
            if shown[item["photo_context"]] < GALLERY_PREVIEW_PER_CATEGORY:
                shown[item["photo_context"]] += 1
                self.preview.append(item)
        self.preview_stats[slug] = {**stats, "preview_records": sum(shown.values()),
                                    **{f"preview_{context}": shown[context] for context in PHOTO_CONTEXT_ORDER}}

    def finish(self) -> dict[str, Any]:
        """Write the preview and return the photo part of the manifest's metadata."""
        context_labels = {key: {"label": value["label"]} for key, value in PHOTO_CONTEXTS.items()}
        write_json(self.output_dir / GALLERY_PREVIEW_DATASET, {
            "metadata": {"generated_at": utc_now(), "preview_per_category": GALLERY_PREVIEW_PER_CATEGORY,
                         "photo_context_order": PHOTO_CONTEXT_ORDER, "photo_contexts": context_labels,
                         "item_count": len(self.preview)},
            "stats_by_slug": self.preview_stats,
            "items": sorted(self.preview, key=lambda item: item["scientific_name"]),
        })
        return {
            "gallery_limit_per_taxon": MAX_PHOTOS_PER_SPECIES,
            "gallery_license_policy": LICENSE_POLICY,
            "gallery_page_size": GALLERY_PAGE_SIZE,
            "gallery_initial_limit": 10,
            "gallery_preview_dataset": GALLERY_PREVIEW_DATASET,
            "gallery_preview_per_category": GALLERY_PREVIEW_PER_CATEGORY,
            "gallery_photo_context_order": PHOTO_CONTEXT_ORDER,
            "gallery_photo_contexts": context_labels,
            "gallery_indexes_by_taxon": self.indexes,
            "gallery_index_count": len(self.indexes),
        }


def build_maps(
    archive_path: Path,
    download: dict[str, Any],
    taxa: list[dict[str, Any]],
    targets: list[dict[str, Any]],
    kept_genera: set[str],
    output_dir: Path,
) -> dict[str, Any]:
    """Write all map and photo files, set the counts on `taxa`, and return the manifest's map metadata."""
    from scripts.host_plants.host_plant_pipeline import MAP_EXTENT, gbif_key

    key_of = {taxon["slug"]: str(gbif_key(taxon)) for taxon in targets}
    with zipfile.ZipFile(archive_path) as archive:
        by_key, read_counts = read_records(archive, set(key_of.values()), MAP_EXTENT)
        photos = read_photos(archive, {record["gbifID"] for records in by_key.values() for record in records})
    if read_counts["read"] != download["totalRecords"]:
        raise SystemExit(f"The archive has {read_counts['read']} records, GBIF reports {download['totalRecords']}.")
    if not read_counts["usable"]:
        raise SystemExit(f"No usable record in the archive: {dict(read_counts)}")

    points = {key: map_points(records, photos) for key, records in sorted(by_key.items())}
    # Plants of one genus sit next to each other, so a genus map loads few chunks.
    ordered_keys = list(dict.fromkeys(
        key_of[taxon["slug"]] for taxon in sorted(targets, key=lambda t: (t["family"] or "", t["canonical_name"]))
        if key_of[taxon["slug"]] in points))
    chunks, places = pack_chunks([points[key][0] for key in ordered_keys])

    for folder in ("occurrence_chunks", "taxon_occurrence_refs", "gallery_taxa"):
        if (output_dir / folder).exists():
            shutil.rmtree(output_dir / folder)
    chunk_name = "occurrence_chunks/chunk_{:03d}.json".format
    for number, chunk in enumerate(chunks, 1):
        write_json(output_dir / chunk_name(number), {"records": [
            {field: value for field, value in record.items() if value is not None and field not in GALLERY_ONLY_FIELDS}
            for record in chunk]})

    layers: dict[str, list[dict]] = {}
    totals: dict[str, int] = {}
    for taxon in targets:
        if key_of[taxon["slug"]] in points:
            layers[taxon["slug"]], totals[taxon["slug"]] = points[key_of[taxon["slug"]]]
    # A genus map published before keeps its address, but now shows only the points of its named host species.
    for taxon in taxa:
        if taxon["rank"] == "genus" and taxon["slug"] in kept_genera and taxon["slug"] not in key_of:
            members = [t["slug"] for t in targets if t["rank"] == "species" and t["genus"] == taxon["genus"]]
            union = {record["gbifID"]: record for slug in members for record in layers.get(slug, [])}
            if union:
                layers[taxon["slug"]] = list(union.values())

    refs, galleries = {}, GalleryWriter(output_dir, photos)
    for taxon in taxa:
        slug = taxon["slug"]
        records = layers.get(slug, [])
        borrowed = bool(records) and slug not in key_of
        taxon["occurrence_count"] = len(records)
        taxon["occurrence_mode"] = (
            "not_mapped" if not records else "points_of_named_species" if borrowed else "chunked_refs")
        if not records:
            continue
        if slug in totals:
            taxon["gbif_record_count"] = totals[slug]
        by_chunk: dict[str, list[int]] = defaultdict(list)
        for record in records:
            number, index = places[record["gbifID"]]
            by_chunk[chunk_name(number + 1)].append(index)
        refs[slug] = f"taxon_occurrence_refs/{file_slug(slug)}.json"
        write_json(output_dir / refs[slug], {
            "metadata": {"host_taxon_slug": slug, "total_records": len(records)},
            "stats_by_slug": {slug: {"total_records": len(records)}},
            "chunks": {name: sorted(indexes) for name, indexes in sorted(by_chunk.items())},
        })
        galleries.add(taxon, records)
    gallery_metadata = galleries.finish()
    return {
        "map_metadata_generated_at": utc_now(),
        "gbif_method": "download-api",
        "gbif_download_key": download["key"],
        "gbif_download_doi": download["doi"],
        "gbif_download_doi_url": f"https://doi.org/{download['doi']}",
        "gbif_download_created": download["created"],
        "gbif_download_records": download["totalRecords"],
        "gbif_download_license": download["license"],
        "map_point_rules": {
            "records": dict(sorted(read_counts.items())),
            "text": (
                "GBIF records with coordinates and no geospatial issue, uncertainty up to 100 km when given, "
                f"{-MAP_EXTENT['min_lat']}° S to {MAP_EXTENT['max_lat']}° N and {-MAP_EXTENT['min_lon']}° W to "
                f"{-MAP_EXTENT['max_lon']}° W, the area of the butterfly maps. One record per plant and place "
                f"({COORDINATE_DECIMALS} decimals), at most {MAX_POINTS_PER_SPECIES:,} per species, "
                "spread over its range in that area; records with photos, precise positions and recent dates come first. "
                "A genus map shows the points of its named host species, or the whole genus when no species of it is named."
            ),
        },
        "occurrence_limit_per_taxon": MAX_POINTS_PER_SPECIES,
        "occurrence_store_version": 2,
        "occurrence_chunk_size": OCCURRENCE_CHUNK_SIZE,
        "occurrence_chunks": {chunk_name(number): {"records": len(chunk)} for number, chunk in enumerate(chunks, 1)},
        "occurrence_refs_by_taxon": refs,
        "occurrence_ref_count": len(refs),
        "unique_occurrence_count": len(places),
        **gallery_metadata,
    }


# --- photos only

def published_layers(output_dir: Path, refs: dict[str, str]) -> dict[str, list[dict]]:
    """The published map points of every plant, read back from the chunk files."""
    chunks: dict[str, list[dict]] = {}
    empty = dict.fromkeys(("eventDate", "country", "species", "basisOfRecord", "source", "institutionCode"))
    layers = {}
    for slug, name in refs.items():
        records = []
        for chunk, indexes in json.loads((output_dir / name).read_text(encoding="utf-8"))["chunks"].items():
            if chunk not in chunks:
                stored = json.loads((output_dir / chunk).read_text(encoding="utf-8"))["records"]
                chunks[chunk] = [{**empty, **record} for record in stored]
            records += [chunks[chunk][index] for index in indexes]
        layers[slug] = records
    return layers


def rebuild_galleries(archive_path: Path, output_dir: Path) -> dict[str, Any]:
    """Write the photo files again for the map points as published. Points, references and area cells are not touched."""
    manifest_path, taxa_path = output_dir / "host_plant_layers_manifest.json", output_dir / "host_plant_taxa.json"
    manifest, taxa_doc = (json.loads(path.read_text(encoding="utf-8")) for path in (manifest_path, taxa_path))
    metadata = manifest["metadata"]
    if archive_path.stem != metadata["gbif_download_key"]:
        raise SystemExit(f"The maps come from GBIF download {metadata['gbif_download_key']}, not {archive_path.stem}.")

    layers = published_layers(output_dir, metadata["occurrence_refs_by_taxon"])
    by_id = {record["gbifID"]: record for records in layers.values() for record in records}
    if len(by_id) != metadata["unique_occurrence_count"]:
        raise SystemExit(f"{len(by_id)} map points, the manifest says {metadata['unique_occurrence_count']}.")
    found = 0
    with zipfile.ZipFile(archive_path) as archive:
        for row in archive_rows(archive, "occurrence.txt", ("gbifID", "datasetName", "publisher", "institutionCode")):
            if row["gbifID"] in by_id:
                by_id[row["gbifID"]].update(gallery_fields(row))
                found += 1
        photos = read_photos(archive, set(by_id))
    if found != len(by_id):
        raise SystemExit(f"Only {found} of {len(by_id)} map points are in the archive.")

    # Write beside the old folder and swap, so a stopped run leaves the published photos alone.
    fresh = output_dir / ".gallery_build"
    if fresh.exists():
        shutil.rmtree(fresh)
    galleries = GalleryWriter(fresh, photos)
    for taxon in manifest["taxa"]:
        if taxon["slug"] in layers:
            galleries.add(taxon, layers[taxon["slug"]])
    metadata.update(galleries.finish())
    counted = {taxon["slug"]: taxon for taxon in manifest["taxa"]}
    for taxon in taxa_doc["taxa"]:
        taxon.update({key: counted[taxon["slug"]][key] for key in GALLERY_TAXON_KEYS if key in counted[taxon["slug"]]})
    shutil.rmtree(output_dir / "gallery_taxa")
    (fresh / "gallery_taxa").rename(output_dir / "gallery_taxa")
    (fresh / GALLERY_PREVIEW_DATASET).replace(output_dir / GALLERY_PREVIEW_DATASET)
    fresh.rmdir()
    for path, document in ((manifest_path, manifest), (taxa_path, taxa_doc)):
        path.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    pictured = [taxon for taxon in manifest["taxa"] if taxon.get("eligible_photo_count")]
    return {"mapped_plants": len(layers), "plants_with_photos": len(pictured),
            "plants_with_commercial_safe_photos": sum(1 for t in pictured if t["commercial_safe_photo_count"]),
            "photos": sum(t["eligible_photo_count"] for t in pictured),
            "commercial_safe_photos": sum(t["commercial_safe_photo_count"] for t in pictured),
            "without_photos": sorted(slug for slug in layers if not counted[slug]["eligible_photo_count"])}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--rebuild-galleries", action="store_true", required=True,
                        help="Write the photo files again. For new maps use host_plant_pipeline.py --build-maps.")
    parser.add_argument("--archive", type=Path, required=True, help="The GBIF download the published maps come from.")
    parser.add_argument("--output-dir", type=Path, default=HOST_PLANT_DIR)
    args = parser.parse_args()
    print(json.dumps(rebuild_galleries(args.archive, args.output_dir), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
