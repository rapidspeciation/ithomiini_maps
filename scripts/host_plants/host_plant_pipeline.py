#!/usr/bin/env python3
"""Build the app's host-plant files from the canonical ledger.

Inputs: host_plant_ledger.json (records), source_registry.json (citations and links) and tombstones.json
(records that must stay out). Metadata only, without touching the live files or the network:

    python3 scripts/host_plants/host_plant_pipeline.py --staging-dir <new folder> \\
        --preserve-manifest-from public/data/host_plants/host_plant_layers_manifest.json
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests


csv.field_size_limit(sys.maxsize)

PROJECT_ROOT = Path(__file__).resolve().parents[2]
HOST_PLANT_SCRIPTS = PROJECT_ROOT / "scripts" / "host_plants"
DEFAULT_LEDGER_PATH = HOST_PLANT_SCRIPTS / "host_plant_ledger.json"
DEFAULT_REGISTRY_PATH = HOST_PLANT_SCRIPTS / "source_registry.json"
DEFAULT_TOMBSTONES_PATH = HOST_PLANT_SCRIPTS / "tombstones.json"
DEFAULT_OUTPUT_DIR = PROJECT_ROOT / "public" / "data" / "host_plants"
DEFAULT_CACHE_PATH = PROJECT_ROOT / "scripts" / "host_plants" / "gbif_host_plant_taxa_cache.json"
OCCURRENCE_DATASET_NAME = "host_plant_occurrences.json"
OCCURRENCE_CORE_DATASET_NAME = "host_plant_occurrence_core.json"
GALLERY_DATASET_NAME = "host_plant_gallery.json"
GBIF_SPECIES_URL = "https://api.gbif.org/v1/species"
GBIF_SPECIES_MATCH_URL = f"{GBIF_SPECIES_URL}/match"
GBIF_OCCURRENCE_SEARCH_URL = "https://api.gbif.org/v1/occurrence/search"
GBIF_PLANT_KINGDOM_KEY = 6
REQUEST_DELAY_SECONDS = 0.2
MAX_COORDINATE_UNCERTAINTY_METERS = 100_000
STUDY_EXTENT = {
    "min_lon": -120,
    "max_lon": -30,
    "min_lat": -60,
    "max_lat": 35,
}

CONFIDENCE_BY_EVIDENCE = {"direct": "high", "literature": "medium", "needs_check": "low"}
EVIDENCE_TYPE_TEXT = {
    "direct": "Eggs or caterpillars observed on the plant",
    "literature": "Reported by a catalogue or paper",
    "needs_check": "Needs checking",
}
# Manifest entries that describe the plant occurrence maps and photos, not the host records.
MAP_METADATA_KEYS = (
    "gbif_download_doi", "gbif_download_doi_note", "occurrence_limit_per_taxon", "gbif_method", "occurrence_dataset",
    "occurrence_core_dataset", "gallery_dataset", "occurrence_store_version", "occurrence_chunk_size",
    "occurrence_chunks", "unique_occurrence_count", "gallery_page_size", "gallery_initial_limit",
    "occurrence_core_shards_by_taxon", "occurrence_core_shard_strategy", "gallery_shards_by_taxon",
    "gallery_shard_strategy", "gallery_preview_dataset", "gallery_preview_per_category",
    "gallery_photo_context_order", "gallery_photo_contexts",
)
MAP_TAXON_KEYS = ("gbif_resolution", "gbif_taxon_key", "gbif_status", "occurrence_count", "occurrence_mode",
                  "occurrence_cap", "download_request", "occurrence_file")

def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", value.lower()).strip("_")
    return slug or "unknown"


def clean_text(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def clean_scientific_name(value: Any) -> str | None:
    text = clean_text(value)
    if not text:
        return None
    text = re.sub(r"\s*\([A-Z][a-zA-Z&\s.\-]+,?\s*\d{4}\)", "", text)
    text = re.sub(r"\s+[A-Z][a-zA-Z&\s.\-]+,\s*\d{4}$", "", text)
    text = re.sub(r"\s+[A-Z][a-zA-Z]+\s+\d{4}$", "", text)
    text = " ".join(text.split())
    parts = text.split()
    if len(parts) < 2:
        return text
    return f"{parts[0]} {parts[1]}"


def lower_name(value: Any) -> str | None:
    text = clean_scientific_name(value)
    return text.lower() if text else None


def confidence_allows_default_download(value: Any) -> bool:
    return (clean_text(value) or "").lower() in {"high", "medium"}


def host_taxon_slug(record: dict[str, Any]) -> str:
    return slugify(f"{record['host_taxon_rank']}-{record['host_taxon_name']}")


def tombstone_index(tombstones: list[dict[str, Any]]) -> tuple[set[str], set[tuple[str, str]]]:
    """Blocked record IDs, and butterfly + plant pairs blocked whatever the source."""
    pairs = {
        (stone["butterfly_taxon"], stone["host_taxon_name"])
        for stone in tombstones
        if stone.get("blocks_pair")
    }
    return {stone["record_id"] for stone in tombstones}, pairs


def join_distinct(values: list[str | None], separator: str) -> str | None:
    return separator.join(dict.fromkeys(value for value in values if value)) or None


def public_records(
    records: list[dict[str, Any]],
    tombstones: list[dict[str, Any]],
) -> list[tuple[dict[str, Any], list[dict[str, Any]]]]:
    """Each record to publish, with the repeats filed under it. Order in the ledger never matters."""
    blocked_ids, blocked_pairs = tombstone_index(tombstones)
    by_id = {record["record_id"]: record for record in records}
    if len(by_id) != len(records):
        raise ValueError("The ledger repeats a record_id.")
    repeats: dict[str, list[dict[str, Any]]] = {}
    published = []
    for record_id in sorted(by_id):
        record = by_id[record_id]
        if record["evidence_level"] == "exclude":
            continue
        if record_id in blocked_ids or (record["butterfly_taxon"], record["host_taxon_name"]) in blocked_pairs:
            raise ValueError(f"{record_id} repeats a tombstoned host record: "
                             f"{record['butterfly_taxon']} on {record['host_taxon_name']}.")
        if record["evidence_level"] not in CONFIDENCE_BY_EVIDENCE:
            raise ValueError(f"{record_id} has an unknown evidence level: {record['evidence_level']}")
        target = record.get("merged_into")
        if target:
            if target not in by_id or by_id[target].get("merged_into") or by_id[target]["evidence_level"] == "exclude":
                raise ValueError(f"{record_id} is merged into {target}, which is not published.")
            repeats.setdefault(target, []).append(record)
        else:
            published.append(record)
    return [(record, repeats.get(record["record_id"], [])) for record in published]


def association_from_record(
    record: dict[str, Any],
    repeats: list[dict[str, Any]],
    sources: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """One app row. Citation text and link come only from the record's own source in the registry."""
    source = sources[record["source_id"]]
    level = record["evidence_level"]
    confidence = CONFIDENCE_BY_EVIDENCE[level]
    # Weaker repeats must not lend their countries or references to a stronger record.
    same_level = [record, *(repeat for repeat in repeats if repeat["evidence_level"] == level)]
    regions = [region for item in same_level for region in (item["country_or_region"] or "").split("; ")]
    detail = record["evidence_detail"]
    if repeats:
        count = len(repeats)
        detail += f" The same source has {count} further entr{'y' if count == 1 else 'ies'} for this plant."
    return {
        "id": record["record_id"],
        "source_id": record["source_id"],
        "original_source_id": list(dict.fromkeys(
            original for item in same_level for original in item["original_source_id"])),
        "also_reported_by": record.get("also_reported_by") or [],
        "merged_record_ids": [repeat["record_id"] for repeat in repeats],
        "butterfly_taxon": record["butterfly_taxon"],
        "butterfly_name_verbatim": record["butterfly_name_verbatim"],
        "butterfly_tribe": record["butterfly_tribe"],
        "butterfly_rank_used": "species",
        "host_taxon_name": record["host_taxon_name"],
        "host_taxon_rank": record["host_taxon_rank"],
        "host_taxon_slug": host_taxon_slug(record),
        "host_plant_family": record["host_plant_family"],
        "host_plant_genus": record["host_plant_genus"],
        "host_plant_species": record["host_plant_species"],
        "host_plant_name_verbatim": join_distinct([item["host_plant_name_verbatim"] for item in same_level], "; "),
        "country_or_region": join_distinct(regions, "; "),
        "life_stage": record["life_stage"],
        "interaction_type": record["interaction_type"],
        "record_setting": record["record_setting"],
        "evidence_type": EVIDENCE_TYPE_TEXT[level],
        "beccaloni_marker": record["beccaloni_marker"],
        "source_citation": source["full_citation"],
        "source_refs": join_distinct([item["source_refs"] for item in same_level], " | "),
        "doi_or_url": source["url"],
        "confidence": confidence,
        "confidence_bucket": confidence,
        "host_id_level": record["host_id_level"],
        "evidence_level": level,
        "evidence_detail": detail,
        "evidence_context": record["record_setting"],
        "curated_confidence": confidence,
        "curation_action": None,
        "evidence_basis": None,
        "source_checked": None,
        "citation_for_ui": source["short_citation"],
        "notes_for_web_app": record["notes_for_web_app"],
        "caveats": None,
        "claim_check": record["claim_check"],
        "page_or_table": record["page_or_table"],
        "use_for_default_download": (
            record["host_taxon_rank"] in {"species", "genus"} and confidence_allows_default_download(confidence)
        ),
    }


def build_association_outputs(
    records: list[dict[str, Any]],
    sources: dict[str, dict[str, Any]],
    tombstones: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    associations = [
        association_from_record(record, repeats, sources)
        for record, repeats in public_records(records, tombstones or [])
    ]
    associations.sort(key=lambda item: (
        item["butterfly_taxon"], item["host_taxon_rank"], item["host_taxon_name"], item["id"],
    ))
    taxa_by_slug: dict[str, dict[str, Any]] = {}
    for association in associations:
        rank = association["host_taxon_rank"]
        entry = taxa_by_slug.setdefault(association["host_taxon_slug"], {
            "canonical_name": association["host_taxon_name"],
            "rank": rank,
            "family": association["host_plant_family"],
            "genus": association["host_plant_genus"],
            "species": association["host_plant_species"],
            "slug": association["host_taxon_slug"],
            "resolvable_to_gbif": rank in {"species", "genus"},
            "use_for_default_download": False,
            "association_count": 0,
            "butterfly_taxa": [],
            "confidence_counts": {},
            "host_id_level_counts": {},
            "evidence_counts": {},
            "occurrence_file": None,
        })
        entry["association_count"] += 1
        entry["use_for_default_download"] |= association["use_for_default_download"]
        if association["butterfly_taxon"] not in entry["butterfly_taxa"]:
            entry["butterfly_taxa"].append(association["butterfly_taxon"])
        for field, value in (
            ("confidence_counts", association["confidence"]),
            ("host_id_level_counts", association["host_id_level"]),
            ("evidence_counts", association["evidence_level"]),
        ):
            entry[field][value] = entry[field].get(value, 0) + 1
    taxa = sorted(taxa_by_slug.values(), key=lambda item: (item["rank"], item["canonical_name"]))
    for taxon in taxa:
        taxon["butterfly_taxa"].sort()
    return associations, taxa


def preserve_map_metadata(taxa: list[dict[str, Any]], old_manifest: dict[str, Any]) -> dict[str, Any]:
    """Carry the plant map points and photo indexes of an existing manifest over to rebuilt taxa.

    Taxa are matched by slug. Layers whose plant is no longer in the data are listed, never dropped silently.
    """
    old_metadata = old_manifest.get("metadata", {})
    old_taxa = {taxon["slug"]: taxon for taxon in old_manifest.get("taxa", [])}
    slugs = {taxon["slug"] for taxon in taxa}
    for taxon in taxa:
        old = old_taxa.get(taxon["slug"])
        if old:
            taxon.update({key: old[key] for key in MAP_TAXON_KEYS if key in old})
        else:
            taxon.update({
                "gbif_resolution": {"query": taxon["canonical_name"], "rank": taxon["rank"], "status": "not_queried"},
                "gbif_taxon_key": None, "gbif_status": "not_queried",
                "occurrence_count": 0, "occurrence_mode": "not_generated",
            })
    refs = {s: path for s, path in (old_metadata.get("occurrence_refs_by_taxon") or {}).items() if s in slugs}
    galleries = {s: path for s, path in (old_metadata.get("gallery_indexes_by_taxon") or {}).items() if s in slugs}
    metadata = {key: old_metadata[key] for key in MAP_METADATA_KEYS if key in old_metadata}
    metadata.update({
        "occurrence_refs_by_taxon": refs,
        "occurrence_ref_count": len(refs),
        "gallery_indexes_by_taxon": galleries,
        "gallery_index_count": len(galleries),
        "map_metadata_generated_at": old_metadata.get("map_metadata_generated_at") or old_metadata.get("generated_at"),
        "removed_map_layers": sorted(
            s for s, taxon in old_taxa.items() if taxon.get("occurrence_count") and s not in slugs),
    })
    return metadata


def load_json(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2, ensure_ascii=False)
        handle.write("\n")


def load_cache(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {"metadata": {"created_at": utc_now()}, "taxa": {}}
    return load_json(path)


def enrich_accepted_usage(resolution: dict[str, Any], cache: dict[str, Any]) -> dict[str, Any]:
    """Attach accepted canonical/scientific names for GBIF synonym matches."""
    accepted_key = resolution.get("accepted_usage_key")
    if not accepted_key or resolution.get("accepted_canonical_name"):
        return resolution
    accepted_cache = cache.setdefault("accepted_taxa", {})
    cache_key = str(accepted_key)
    data = accepted_cache.get(cache_key)
    if data is None:
        response = requests.get(f"{GBIF_SPECIES_URL}/{accepted_key}", timeout=30)
        response.raise_for_status()
        data = response.json()
        accepted_cache[cache_key] = data
        time.sleep(REQUEST_DELAY_SECONDS)
    resolution["accepted_scientific_name"] = data.get("scientificName")
    resolution["accepted_canonical_name"] = data.get("canonicalName") or clean_scientific_name(data.get("scientificName"))
    resolution["accepted_rank"] = data.get("rank")
    return resolution


def resolve_taxon(taxon: dict[str, Any], cache: dict[str, Any], *, refresh: bool = False) -> dict[str, Any]:
    cache_key = f"{taxon['rank']}:{taxon['canonical_name'].lower()}"
    if not refresh and cache_key in cache.get("taxa", {}):
        cached = cache["taxa"][cache_key]
        requested_rank = (clean_text(taxon.get("rank")) or "").lower()
        gbif_rank = (clean_text(cached.get("gbif_rank")) or "").lower()
        if cached.get("status") == "resolved" and requested_rank in {"species", "genus"} and gbif_rank != requested_rank:
            cached = {
                "query": taxon["canonical_name"],
                "rank": taxon["rank"],
                "status": "not_resolved",
                "match_type": cached.get("match_type"),
                "note": (
                    f"GBIF matched {taxon['canonical_name']} to {cached.get('gbif_rank')} "
                    f"({cached.get('scientific_name')}); refusing higher-rank occurrence layer."
                ),
                "gbif_response": cached,
            }
            cache["taxa"][cache_key] = cached
        return enrich_accepted_usage(cached, cache)

    if not taxon["resolvable_to_gbif"]:
        resolution = {
            "query": taxon["canonical_name"],
            "rank": taxon["rank"],
            "status": "not_resolved",
            "note": "Family-level or unknown host association is retained as metadata only.",
        }
        cache.setdefault("taxa", {})[cache_key] = resolution
        return resolution

    params = {
        "name": taxon["canonical_name"],
        "rank": taxon["rank"].upper(),
        "kingdom": "Plantae",
        "verbose": "true",
        "strict": "false",
    }
    response = requests.get(GBIF_SPECIES_MATCH_URL, params=params, timeout=30)
    response.raise_for_status()
    data = response.json()
    usage_key = data.get("usageKey") or data.get("acceptedUsageKey")
    kingdom = data.get("kingdom")
    match_type = data.get("matchType")
    gbif_rank = clean_text(data.get("rank")).lower()
    requested_rank = clean_text(taxon.get("rank")).lower()
    rank_mismatch = requested_rank in {"species", "genus"} and gbif_rank != requested_rank

    if not usage_key or match_type == "NONE" or rank_mismatch or (kingdom and kingdom != "Plantae"):
        resolution = {
            "query": taxon["canonical_name"],
            "rank": taxon["rank"],
            "status": "not_resolved",
            "match_type": match_type,
            "gbif_response": data,
        }
        if rank_mismatch:
            resolution["note"] = (
                f"GBIF matched {taxon['canonical_name']} to {data.get('rank')} "
                f"({data.get('scientificName')}); refusing higher-rank occurrence layer."
            )
    else:
        resolution = {
            "query": taxon["canonical_name"],
            "rank": taxon["rank"],
            "status": "resolved",
            "gbif_taxon_key": usage_key,
            "accepted_usage_key": data.get("acceptedUsageKey"),
            "scientific_name": data.get("scientificName"),
            "canonical_name": data.get("canonicalName") or taxon["canonical_name"],
            "gbif_rank": data.get("rank"),
            "taxonomic_status": data.get("status"),
            "match_type": match_type,
            "confidence": data.get("confidence"),
            "kingdom": kingdom,
            "family": data.get("family") or taxon.get("family"),
            "genus": data.get("genus") or taxon.get("genus"),
            "resolved_at": utc_now(),
        }

    resolution = enrich_accepted_usage(resolution, cache)
    cache.setdefault("taxa", {})[cache_key] = resolution
    time.sleep(REQUEST_DELAY_SECONDS)
    return resolution


def within_study_extent(lon: float, lat: float) -> bool:
    return (
        STUDY_EXTENT["min_lon"] <= lon <= STUDY_EXTENT["max_lon"]
        and STUDY_EXTENT["min_lat"] <= lat <= STUDY_EXTENT["max_lat"]
    )


def occurrence_is_usable(record: dict[str, Any]) -> bool:
    lon = record.get("decimalLongitude")
    lat = record.get("decimalLatitude")
    if lon is None or lat is None:
        return False
    if record.get("occurrenceStatus") and str(record["occurrenceStatus"]).upper() != "PRESENT":
        return False
    if "COORDINATE_INVALID" in record.get("issues", []):
        return False
    return within_study_extent(float(lon), float(lat))


def fetch_occurrences(taxon_key: int, *, limit: int) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    records: list[dict[str, Any]] = []
    offset = 0
    page_limit = min(300, limit)
    seen_coordinates: set[tuple[float, float]] = set()
    query = {
        "taxonKey": taxon_key,
        "kingdomKey": GBIF_PLANT_KINGDOM_KEY,
        "hasCoordinate": "true",
        "occurrenceStatus": "PRESENT",
        "decimalLongitude": f"{STUDY_EXTENT['min_lon']},{STUDY_EXTENT['max_lon']}",
        "decimalLatitude": f"{STUDY_EXTENT['min_lat']},{STUDY_EXTENT['max_lat']}",
    }

    while len(records) < limit:
        params = {**query, "limit": page_limit, "offset": offset}
        response = requests.get(GBIF_OCCURRENCE_SEARCH_URL, params=params, timeout=45)
        response.raise_for_status()
        data = response.json()
        for item in data.get("results", []):
            if not occurrence_is_usable(item):
                continue
            lon = round(float(item["decimalLongitude"]), 6)
            lat = round(float(item["decimalLatitude"]), 6)
            coord = (lon, lat)
            if coord in seen_coordinates:
                continue
            seen_coordinates.add(coord)
            records.append({
                "gbifID": item.get("gbifID"),
                "species": item.get("species"),
                "genus": item.get("genus"),
                "family": item.get("family"),
                "scientificName": item.get("scientificName"),
                "decimalLongitude": lon,
                "decimalLatitude": lat,
                "coordinateUncertaintyInMeters": item.get("coordinateUncertaintyInMeters"),
                "basisOfRecord": item.get("basisOfRecord"),
                "eventDate": item.get("eventDate"),
                "country": item.get("country"),
                "datasetName": item.get("datasetName"),
                "publisher": item.get("publisher"),
                "license": item.get("license"),
                "issues": item.get("issues", []),
            })
            if len(records) >= limit:
                break
        if data.get("endOfRecords") or not data.get("results"):
            break
        offset += page_limit
        time.sleep(REQUEST_DELAY_SECONDS)

    meta = {
        "query": query,
        "limit": limit,
        "returned_unique_coordinate_records": len(records),
        "dedupe": "Exact duplicate coordinates removed per taxon.",
        "download_doi": None,
        "download_doi_note": "GBIF occurrence/search API was used; no formal GBIF download DOI was minted.",
    }
    return records, meta


def submit_host_plant_download_request(credentials: dict[str, str], taxa: list[dict[str, Any]]) -> str:
    """Submit a host-plant occurrence request through GBIF's async Download API.

    This intentionally mirrors the app's update-database GBIF path in
    scripts/gbif_download_api.py instead of using occurrence/search for normal
    production data generation.
    """
    taxon_keys = taxon_key_map(taxa)
    if not taxon_keys:
        raise ValueError("No resolved GBIF taxon keys available for host plant download.")

    from scripts.gbif_download_api import submit_download_request as submit_ithomiini_download_request

    # Reuse the update database helper for the actual request submission.
    # It builds the same core predicates: TAXON_KEY, HAS_COORDINATE,
    # HAS_GEOSPATIAL_ISSUE=false, OCCURRENCE_STATUS=PRESENT, DWCA output.
    return submit_ithomiini_download_request(credentials, taxon_keys)


def taxon_key_map(taxa: list[dict[str, Any]]) -> dict[str, int]:
    return {
        taxon["slug"]: int(taxon["gbif_taxon_key"])
        for taxon in taxa
        if taxon.get("gbif_taxon_key")
    }


def accepted_genus(taxon: dict[str, Any]) -> str | None:
    resolution = taxon.get("gbif_resolution") or {}
    return clean_text(resolution.get("genus")) or clean_text(taxon.get("genus"))


def selected_taxa_for_download_request(taxa: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Avoid redundant species predicates when an accepted genus is already requested."""
    selected_genera = {
        accepted_genus(taxon)
        for taxon in taxa
        if taxon.get("rank") == "genus" and taxon.get("gbif_taxon_key")
    }
    selected_genera = {genus for genus in selected_genera if genus}
    suppressed: dict[str, str] = {}
    targets = []
    for taxon in taxa:
        if not taxon.get("gbif_taxon_key"):
            continue
        if taxon.get("rank") == "species":
            genus = accepted_genus(taxon)
            literal_genus = clean_text(taxon.get("genus"))
            if genus and genus in selected_genera and genus == literal_genus:
                suppressed[taxon["slug"]] = f"covered_by_genus:{genus}"
                continue
        targets.append(taxon)
    return targets, suppressed


def _dwca_row_to_occurrence(row: dict[str, str]) -> dict[str, Any] | None:
    lon = row.get("decimalLongitude")
    lat = row.get("decimalLatitude")
    if not lon or not lat:
        return None
    try:
        lon_float = round(float(lon), 6)
        lat_float = round(float(lat), 6)
    except (TypeError, ValueError):
        return None
    if not within_study_extent(lon_float, lat_float):
        return None
    if row.get("occurrenceStatus") and row["occurrenceStatus"].upper() != "PRESENT":
        return None
    uncertainty = clean_text(row.get("coordinateUncertaintyInMeters"))
    if uncertainty:
        try:
            if float(uncertainty) > MAX_COORDINATE_UNCERTAINTY_METERS:
                return None
        except ValueError:
            pass

    return {
        "gbifID": row.get("gbifID"),
        "taxonKey": row.get("taxonKey"),
        "acceptedTaxonKey": row.get("acceptedTaxonKey"),
        "speciesKey": row.get("speciesKey"),
        "taxonRank": row.get("taxonRank"),
        "taxonomicStatus": row.get("taxonomicStatus"),
        "acceptedScientificName": row.get("acceptedScientificName"),
        "species": row.get("species"),
        "genus": row.get("genus"),
        "family": row.get("family"),
        "scientificName": row.get("scientificName"),
        "decimalLongitude": lon_float,
        "decimalLatitude": lat_float,
        "coordinateUncertaintyInMeters": row.get("coordinateUncertaintyInMeters"),
        "basisOfRecord": row.get("basisOfRecord"),
        "eventDate": row.get("eventDate"),
        "country": row.get("country"),
        "datasetName": row.get("datasetName"),
        "publisher": row.get("publisher"),
        "license": row.get("license"),
        "issues": [issue for issue in (row.get("issue") or row.get("issues") or "").split(";") if issue],
    }


def occurrence_species_name(record: dict[str, Any]) -> str | None:
    species = clean_scientific_name(record.get("species"))
    if species:
        return species
    genus = clean_text(record.get("genus"))
    scientific = clean_scientific_name(record.get("scientificName"))
    if scientific and genus and scientific.split()[0] == genus and len(scientific.split()) >= 2:
        return scientific
    return None


def species_match_names(taxon: dict[str, Any]) -> set[str]:
    resolution = taxon.get("gbif_resolution") or {}
    names = {
        lower_name(taxon.get("canonical_name")),
        lower_name(taxon.get("species")),
        lower_name(resolution.get("canonical_name")),
        lower_name(resolution.get("scientific_name")),
        lower_name(resolution.get("accepted_canonical_name")),
        lower_name(resolution.get("accepted_scientific_name")),
    }
    return {name for name in names if name}


def occurrence_matches_taxon(record: dict[str, Any], taxon: dict[str, Any]) -> bool:
    rank = taxon.get("rank")
    if rank == "species":
        record_species = lower_name(occurrence_species_name(record))
        if not record_species:
            return False
        return record_species in species_match_names(taxon)
    if rank == "genus":
        record_genus = clean_text(record.get("genus"))
        target_genus = accepted_genus(taxon)
        return bool(record_genus and target_genus and record_genus.lower() == target_genus.lower())
    return False


def process_download_api_occurrences(
    extract_dir: Path,
    taxa: list[dict[str, Any]],
    *,
    limit: int,
    download_info: dict[str, Any],
) -> dict[str, tuple[list[dict[str, Any]], dict[str, Any]]]:
    effective_limit = limit if limit and limit > 0 else None
    occurrence_path = extract_dir / "occurrence.txt"
    records_by_slug: dict[str, list[dict[str, Any]]] = {taxon["slug"]: [] for taxon in taxa}
    seen_by_slug: dict[str, set[tuple[float, float]]] = {taxon["slug"]: set() for taxon in taxa}
    taxa_by_slug = {taxon["slug"]: taxon for taxon in taxa}

    species_slugs_by_name: dict[str, set[str]] = {}
    species_slugs_by_key: dict[str, set[str]] = {}
    genus_slugs_by_name: dict[str, set[str]] = {}
    for taxon in taxa:
        if taxon.get("rank") == "species":
            for name in species_match_names(taxon):
                species_slugs_by_name.setdefault(name, set()).add(taxon["slug"])
            resolution = taxon.get("gbif_resolution") or {}
            for key in (taxon.get("gbif_taxon_key"), resolution.get("accepted_usage_key")):
                key_text = clean_text(key)
                if key_text:
                    species_slugs_by_key.setdefault(key_text, set()).add(taxon["slug"])
        elif taxon.get("rank") == "genus":
            genus = accepted_genus(taxon)
            if genus:
                genus_slugs_by_name.setdefault(genus.lower(), set()).add(taxon["slug"])

    with occurrence_path.open(encoding="utf-8") as handle:
        reader = csv.DictReader(handle, delimiter="\t")
        for row in reader:
            record = _dwca_row_to_occurrence(row)
            if not record:
                continue
            candidate_slugs: set[str] = set()
            record_species = lower_name(occurrence_species_name(record))
            if record_species:
                candidate_slugs.update(species_slugs_by_name.get(record_species, set()))
            for key in (record.get("taxonKey"), record.get("acceptedTaxonKey"), record.get("speciesKey")):
                key_text = clean_text(key)
                if key_text:
                    candidate_slugs.update(species_slugs_by_key.get(key_text, set()))
            record_genus = clean_text(record.get("genus"))
            if record_genus:
                candidate_slugs.update(genus_slugs_by_name.get(record_genus.lower(), set()))

            for slug in candidate_slugs:
                taxon = taxa_by_slug[slug]
                if effective_limit is not None and len(records_by_slug[slug]) >= effective_limit:
                    continue
                coord = (record["decimalLongitude"], record["decimalLatitude"])
                if coord in seen_by_slug[slug]:
                    continue
                seen_by_slug[slug].add(coord)
                records_by_slug[slug].append({
                    **record,
                    "host_taxon_slug": slug,
                    "host_taxon_rank": taxon["rank"],
                    "host_taxon_name": taxon["canonical_name"],
                    "resolved_taxon_key": taxon.get("gbif_taxon_key"),
                })

    doi = download_info.get("doi")
    query_meta = {
        "method": "gbif_download_api",
        "download_key": download_info.get("key"),
        "download_doi": doi,
        "download_doi_url": f"https://doi.org/{doi}" if doi else None,
        "limit": effective_limit,
        "dedupe": "Exact duplicate coordinates removed per taxon after DWCA download.",
        "filters": (
            "GBIF Download API DWCA with TAXON_KEY, HAS_COORDINATE=true, "
            "HAS_GEOSPATIAL_ISSUE=false, OCCURRENCE_STATUS=PRESENT; app study extent and "
            "coordinate uncertainty <=100km applied locally."
        ),
    }
    return {
        slug: (records, {**query_meta, "returned_unique_coordinate_records": len(records)})
        for slug, records in records_by_slug.items()
    }


def to_occurrence_feature_collection(
    occurrence_results: dict[str, tuple[list[dict[str, Any]], dict[str, Any]]],
    *,
    download_info: dict[str, Any] | None,
) -> dict[str, Any]:
    features = []
    for records, _meta in occurrence_results.values():
        for record in records:
            features.append({
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [record["decimalLongitude"], record["decimalLatitude"]],
                },
                "properties": {
                    key: value
                    for key, value in record.items()
                    if key not in {"decimalLongitude", "decimalLatitude"}
                },
            })
    doi = (download_info or {}).get("doi")
    return {
        "type": "FeatureCollection",
        "metadata": {
            "generated_at": utc_now(),
            "method": "gbif_download_api",
            "download_key": (download_info or {}).get("key"),
            "download_doi": doi,
            "download_doi_url": f"https://doi.org/{doi}" if doi else None,
            "feature_count": len(features),
            "filters": (
                "GBIF Download API DWCA with TAXON_KEY, HAS_COORDINATE=true, "
                "HAS_GEOSPATIAL_ISSUE=false, OCCURRENCE_STATUS=PRESENT; app study extent and "
                "coordinate uncertainty <=100km applied locally. Species/genus assignment uses "
                "each occurrence row's own taxonomy."
            ),
        },
        "features": features,
    }


def _dwca_media_row_to_image(row: dict[str, str]) -> dict[str, Any] | None:
    identifier = clean_text(row.get("identifier"))
    if not identifier or not identifier.startswith(("http://", "https://")):
        return None
    media_type = (clean_text(row.get("type")) or "").lower()
    media_format = (clean_text(row.get("format")) or "").lower()
    if media_type and media_type != "stillimage":
        return None
    if media_format and not media_format.startswith("image/"):
        return None
    return {
        "url": identifier,
        "references": clean_text(row.get("references")),
        "title": clean_text(row.get("title")),
        "creator": clean_text(row.get("creator")),
        "publisher": clean_text(row.get("publisher")),
        "license": clean_text(row.get("license")),
        "rightsHolder": clean_text(row.get("rightsHolder")),
    }


def attach_multimedia_to_occurrences(
    extract_dir: Path,
    occurrence_results: dict[str, tuple[list[dict[str, Any]], dict[str, Any]]],
) -> None:
    multimedia_path = extract_dir / "multimedia.txt"
    if not multimedia_path.exists():
        return

    records_by_id: dict[str, list[dict[str, Any]]] = {}
    for records, _meta in occurrence_results.values():
        for record in records:
            gbif_id = clean_text(record.get("gbifID"))
            if not gbif_id:
                continue
            records_by_id.setdefault(gbif_id, []).append(record)

    representative_by_species: dict[str, dict[str, Any]] = {}
    with multimedia_path.open(encoding="utf-8") as handle:
        reader = csv.DictReader(handle, delimiter="\t")
        for row in reader:
            records = records_by_id.get(str(row.get("gbifID") or ""))
            if not records:
                continue
            image = _dwca_media_row_to_image(row)
            if not image:
                continue
            for record in records:
                record.setdefault("media", []).append(image)
                species_key = clean_text(record.get("species")) or clean_text(record.get("scientificName"))
                if species_key and species_key not in representative_by_species:
                    representative_by_species[species_key] = image

    for records, _meta in occurrence_results.values():
        for record in records:
            if record.get("media"):
                continue
            species_key = clean_text(record.get("species")) or clean_text(record.get("scientificName"))
            fallback = representative_by_species.get(species_key) if species_key else None
            if fallback:
                record["fallback_media"] = fallback


def fetch_occurrences_via_download_api(
    taxa: list[dict[str, Any]],
    *,
    limit: int,
    reuse_download_hours: int,
    download_key: str | None,
) -> tuple[dict[str, tuple[list[dict[str, Any]], dict[str, Any]]], dict[str, Any], dict[str, str]]:
    from scripts.gbif_download_api import (
        download_and_extract,
        find_recent_download,
        load_credentials,
        wait_for_download,
    )

    download_targets, suppressed = selected_taxa_for_download_request(taxa)
    if not download_targets:
        raise ValueError("No resolved GBIF taxon keys available for host plant download.")

    local_extract_dir = PROJECT_ROOT / "temp_gbif_download" / "extracted"
    if download_key and (local_extract_dir / "occurrence.txt").exists():
        download_info = {
            "key": download_key,
            "doi": "10.15468/dl.3464gs" if download_key == "0009656-260519110011954" else None,
            "downloadLink": None,
            "local_extract_dir": str(local_extract_dir),
        }
        extract_dir = local_extract_dir
    else:
        credentials = load_credentials()
        if download_key:
            download_info = wait_for_download(download_key, credentials)
        else:
            download_info = find_recent_download(
                credentials,
                taxon_key_map(download_targets),
                max_age_hours=reuse_download_hours,
            )
        if not download_info and not download_key:
            download_key = submit_host_plant_download_request(credentials, download_targets)
            download_info = wait_for_download(download_key, credentials)
        extract_dir = download_and_extract(download_info)
    results = process_download_api_occurrences(
        extract_dir,
        taxa,
        limit=limit,
        download_info=download_info,
    )
    attach_multimedia_to_occurrences(extract_dir, results)
    return results, download_info, suppressed


def to_geojson(taxon: dict[str, Any], resolution: dict[str, Any], records: list[dict[str, Any]], meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "FeatureCollection",
        "metadata": {
            "host_taxon": taxon,
            "gbif_resolution": resolution,
            "occurrence_query": meta,
            "scientific_caveat": (
                "GBIF plant occurrences are sampling-biased context records and do not prove "
                "local host use or ecological availability for the butterfly."
            ),
            "generated_at": utc_now(),
        },
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [record["decimalLongitude"], record["decimalLatitude"]],
                },
                "properties": {
                    key: value
                    for key, value in record.items()
                    if key not in {"decimalLongitude", "decimalLatitude"}
                },
            }
            for record in records
        ],
    }


def relative_name(path: Path) -> str:
    """Repository-relative path, so published files do not carry a machine's folder names."""
    path = path.resolve()
    return str(path.relative_to(PROJECT_ROOT)) if path.is_relative_to(PROJECT_ROOT) else path.name


def input_metadata(args: argparse.Namespace) -> dict[str, Any]:
    return {
        "generated_at": utc_now(),
        "source_ledger": relative_name(args.ledger),
        "source_registry": relative_name(args.registry),
        "tombstones": relative_name(args.tombstones),
    }


def build_manifest(
    taxa: list[dict[str, Any]],
    args: argparse.Namespace,
    map_metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "metadata": {
            **input_metadata(args),
            "study_extent": STUDY_EXTENT,
            "confidence_policy": {
                "association_metadata": "Observed, reported and needs-check records are published; excluded records are not.",
                "ui_thresholds": (
                    "High shows observed host use only; Medium adds hosts reported by a catalogue or paper; "
                    "Low adds records that need checking."
                ),
                "default_occurrence_downloads": "High and medium only; records that need checking are not default GBIF targets.",
            },
            "scientific_caveat": (
                "Host-plant GBIF layers are optional context overlays. They are not SDM predictors "
                "and do not demonstrate local host use."
            ),
            **(map_metadata or {
                "gbif_download_doi": getattr(args, "gbif_download_doi", None),
                "gbif_download_doi_note": (
                    "Host plant occurrences are generated through the same GBIF Download API "
                    "method as the database update pipeline when GBIF credentials are available."
                ),
                "occurrence_limit_per_taxon": args.occurrence_limit if args.occurrence_limit > 0 else None,
                "gbif_method": args.gbif_method,
                "occurrence_dataset": OCCURRENCE_DATASET_NAME,
                "occurrence_core_dataset": OCCURRENCE_CORE_DATASET_NAME,
                "gallery_dataset": GALLERY_DATASET_NAME,
            }),
        },
        "taxa": taxa,
    }


def write_metadata_files(
    args: argparse.Namespace,
    associations: list[dict[str, Any]],
    taxa: list[dict[str, Any]],
    map_metadata: dict[str, Any] | None = None,
) -> None:
    write_json(args.output / "host_plant_associations.json", {
        "metadata": {
            **input_metadata(args),
            "record_count": len(associations),
            "host_filter_schema": {
                "host_id_level": ["species", "genus", "family"],
                "evidence_level": ["direct", "literature", "needs_check"],
                "defaults": {"host_id_level": ["species"], "evidence_level": ["direct", "literature"]},
            },
            "excluded_policy": "Records marked as errors or refuted are omitted; repeats from one source are shown once.",
        },
        "associations": associations,
    })
    write_json(args.output / "host_plant_taxa.json", {
        "metadata": {**input_metadata(args), "taxon_count": len(taxa)},
        "taxa": taxa,
    })
    write_json(args.output / "host_plant_layers_manifest.json", build_manifest(taxa, args, map_metadata))


def select_taxa_for_occurrence_download(
    taxa: list[dict[str, Any]],
    *,
    taxon_filters: list[str],
    rank_filters: list[str],
    max_taxa: int | None,
    include_low_confidence: bool,
) -> list[dict[str, Any]]:
    filters = {value.lower() for value in taxon_filters}
    ranks = {value.lower() for value in rank_filters}
    selected = []
    for taxon in taxa:
        if filters and taxon["canonical_name"].lower() not in filters and taxon["slug"].lower() not in filters:
            continue
        if ranks and taxon["rank"].lower() not in ranks:
            continue
        if not taxon["resolvable_to_gbif"]:
            continue
        if not include_low_confidence and not taxon["use_for_default_download"]:
            continue
        selected.append(taxon)
    if max_taxa is not None:
        selected = selected[:max_taxa]
    return selected


def run_pipeline(args: argparse.Namespace) -> dict[str, Any]:
    ledger = load_json(args.ledger)
    registry = load_json(args.registry)
    tombstones = load_json(args.tombstones)
    associations, taxa = build_association_outputs(
        ledger["records"], registry["sources"], tombstones["tombstones"])

    if args.staging_dir:
        args.output = args.staging_dir
        if args.output.resolve().is_relative_to((PROJECT_ROOT / "public").resolve()):
            raise SystemExit("--staging-dir must be outside public/, so a trial build cannot replace the live files.")
    if args.staging_dir or args.preserve_manifest_from:
        if not args.preserve_manifest_from:
            raise SystemExit("--staging-dir needs --preserve-manifest-from, or every plant map would be set to 0 points.")
        map_metadata = preserve_map_metadata(taxa, load_json(args.preserve_manifest_from))
        write_metadata_files(args, associations, taxa, map_metadata)
        return {"associations": associations, "taxa": taxa, "selected": [], "map_metadata": map_metadata}

    live_manifest = args.output / "host_plant_layers_manifest.json"
    if args.dry_run and live_manifest.exists() and load_json(live_manifest)["metadata"].get("occurrence_refs_by_taxon"):
        raise SystemExit("A dry run here would set every mapped plant to 0 points. "
                         "Use --staging-dir with --preserve-manifest-from instead.")
    cache = load_cache(args.cache)

    selected = select_taxa_for_occurrence_download(
        taxa,
        taxon_filters=args.taxon,
        rank_filters=args.host_rank,
        max_taxa=args.max_taxa,
        include_low_confidence=args.include_low_confidence,
    )

    occurrence_dir = args.output / "occurrences"
    selected_slugs = {taxon["slug"] for taxon in selected}
    for index, taxon in enumerate(taxa, 1):
        if selected_slugs and taxon["slug"] in selected_slugs:
            if index == 1 or index % 25 == 0:
                print(f"Resolving host plant taxa [{index}/{len(taxa)}]...", flush=True)
            resolution = resolve_taxon(taxon, cache, refresh=args.refresh_taxa)
            write_json(args.cache, cache)
        else:
            resolution = {
                "query": taxon["canonical_name"],
                "rank": taxon["rank"],
                "status": "not_queried",
                "note": "Resolution deferred until this host taxon is selected for occurrence generation.",
            }
        taxon["gbif_resolution"] = resolution
        taxon["gbif_taxon_key"] = resolution.get("gbif_taxon_key")
        taxon["gbif_status"] = resolution.get("status")
        taxon["occurrence_count"] = 0
        taxon["occurrence_mode"] = "not_generated"

    selected_resolved = [
        taxon
        for taxon in taxa
        if taxon["slug"] in selected_slugs and taxon["gbif_resolution"].get("status") == "resolved"
    ]

    download_api_results: dict[str, tuple[list[dict[str, Any]], dict[str, Any]]] = {}
    suppressed_download_slugs: dict[str, str] = {}
    download_info: dict[str, Any] | None = None
    if not args.dry_run and selected_resolved and args.gbif_method == "download-api":
        download_api_results, download_info, suppressed_download_slugs = fetch_occurrences_via_download_api(
            selected_resolved,
            limit=args.occurrence_limit,
            reuse_download_hours=args.reuse_download_hours,
            download_key=args.download_key,
        )
        args.gbif_download_doi = download_info.get("doi")

    if not args.dry_run:
        unified_results: dict[str, tuple[list[dict[str, Any]], dict[str, Any]]] = {}
        for taxon in selected_resolved:
            resolution = taxon["gbif_resolution"]
            if args.gbif_method == "download-api":
                records, meta = download_api_results.get(taxon["slug"], ([], {}))
            else:
                records, meta = fetch_occurrences(int(resolution["gbif_taxon_key"]), limit=args.occurrence_limit)
                records = [
                    {
                        **record,
                        "host_taxon_slug": taxon["slug"],
                        "host_taxon_rank": taxon["rank"],
                        "host_taxon_name": taxon["canonical_name"],
                        "resolved_taxon_key": taxon.get("gbif_taxon_key"),
                    }
                    for record in records
                    if occurrence_matches_taxon(record, taxon)
                ]
            unified_results[taxon["slug"]] = (records, meta)
            taxon["occurrence_count"] = len(records)
            taxon["occurrence_mode"] = "unified_dataset"
            taxon["occurrence_cap"] = args.occurrence_limit if args.occurrence_limit > 0 else None
            if taxon["slug"] in suppressed_download_slugs:
                taxon["download_request"] = suppressed_download_slugs[taxon["slug"]]
        write_json(
            args.output / OCCURRENCE_DATASET_NAME,
            to_occurrence_feature_collection(unified_results, download_info=download_info),
        )

    write_json(args.cache, cache)
    write_metadata_files(args, associations, taxa)
    if not args.dry_run and (args.output / OCCURRENCE_DATASET_NAME).exists():
        from scripts.host_plants.build_host_plant_taxon_shards import build_taxon_shards

        build_taxon_shards(args.output)
    return {"associations": associations, "taxa": taxa, "selected": selected}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER_PATH)
    parser.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY_PATH)
    parser.add_argument("--tombstones", type=Path, default=DEFAULT_TOMBSTONES_PATH)
    parser.add_argument(
        "--staging-dir",
        type=Path,
        default=None,
        help="Write only the three metadata files to this folder. No network, no live files.",
    )
    parser.add_argument(
        "--preserve-manifest-from",
        type=Path,
        default=None,
        help="Existing manifest whose map points and photo indexes are kept for plants still in the data.",
    )
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE_PATH)
    parser.add_argument("--taxon", action="append", default=[], help="Canonical host taxon name or slug to generate.")
    parser.add_argument(
        "--host-rank",
        action="append",
        default=[],
        choices=["species", "genus"],
        help="Restrict occurrence generation to a host taxon rank. Repeat for multiple ranks.",
    )
    parser.add_argument("--max-taxa", type=int, default=None, help="Maximum number of taxa to generate occurrences for.")
    parser.add_argument(
        "--occurrence-limit",
        type=int,
        default=0,
        help="Maximum unique-coordinate records per taxon. Use 0 for all available records.",
    )
    parser.add_argument(
        "--gbif-method",
        choices=["download-api", "search-api"],
        default="download-api",
        help=(
            "GBIF occurrence source. download-api is the normal path and matches the "
            "database update pipeline; search-api is only a quick local development fallback."
        ),
    )
    parser.add_argument(
        "--reuse-download-hours",
        type=int,
        default=24,
        help="Lookback window for reusing a completed matching GBIF Download API job on the account.",
    )
    parser.add_argument(
        "--download-key",
        default=None,
        help="Process a specific existing GBIF Download API job key instead of submitting a new job.",
    )
    parser.add_argument("--include-low-confidence", action="store_true")
    parser.add_argument("--refresh-taxa", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    result = run_pipeline(args)
    print(
        f"Wrote {len(result['associations'])} host associations and {len(result['taxa'])} host taxa to {args.output}; "
        f"selected {len(result['selected'])} occurrence layer(s) for download."
    )
    if "map_metadata" in result:
        kept = sum(1 for taxon in result["taxa"] if taxon["occurrence_count"])
        print(f"Kept {kept} mapped plants; removed: {', '.join(result['map_metadata']['removed_map_layers']) or 'none'}.")


if __name__ == "__main__":
    main()
