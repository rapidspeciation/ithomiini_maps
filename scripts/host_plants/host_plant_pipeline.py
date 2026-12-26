#!/usr/bin/env python3
"""Build the app's host-plant files from the canonical ledger.

Inputs: host_plant_ledger.json (records), source_registry.json (citations and links) and tombstones.json
(records that must stay out). Metadata only, without touching the live files or the network:

    python3 scripts/host_plants/host_plant_pipeline.py --staging-dir <new folder> \\
        --preserve-manifest-from public/data/host_plants/host_plant_layers_manifest.json

To refresh the plant map points and photos from GBIF, with one download and its DOI:

    ... host_plant_pipeline.py --resolve-taxa                    # GBIF keys of the plants, into the cache
    ... host_plant_pipeline.py --request-download <new folder>   # needs GBIF_USERNAME and GBIF_PASSWORD
    ... host_plant_pipeline.py --download-status <folder>        # exit 0 once <folder>/<key>.zip can be fetched
    ... host_plant_pipeline.py --build-maps <folder>             # writes every file of public/data/host_plants
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests


PROJECT_ROOT = Path(__file__).resolve().parents[2]
HOST_PLANT_SCRIPTS = PROJECT_ROOT / "scripts" / "host_plants"
DEFAULT_LEDGER_PATH = HOST_PLANT_SCRIPTS / "host_plant_ledger.json"
DEFAULT_REGISTRY_PATH = HOST_PLANT_SCRIPTS / "source_registry.json"
DEFAULT_TOMBSTONES_PATH = HOST_PLANT_SCRIPTS / "tombstones.json"
DEFAULT_OUTPUT_DIR = PROJECT_ROOT / "public" / "data" / "host_plants"
DEFAULT_CACHE_PATH = PROJECT_ROOT / "scripts" / "host_plants" / "gbif_host_plant_taxa_cache.json"
GBIF_SPECIES_URL = "https://api.gbif.org/v1/species"
GBIF_SPECIES_MATCH_URL = f"{GBIF_SPECIES_URL}/match"
GBIF_DOWNLOAD_URL = "https://api.gbif.org/v1/occurrence/download"
# The plant keys are GBIF Backbone Taxonomy keys, so the download must use that checklist too.
GBIF_BACKBONE = "d7dddbf4-2cf0-4f39-9b2a-bb099caae36c"
REQUEST_DELAY_SECONDS = 0.2
# "near", "cf." and unnamed plants are never looked up as species.
UNCERTAIN_NAME = re.compile(r"(?<![\w-])(nr|cf|aff|sp|spp)\b", re.IGNORECASE)
# Names GBIF cannot match by themselves, with the accepted name to look up instead.
GBIF_NAME_OVERRIDES = {"Lycopersicon esculentum": "Solanum lycopersicum"}
# Names GBIF does match, but to a plant that is probably not the one the source means. They get no map.
GBIF_MATCHES_WITHHELD = {
    "Trifolium rubrum": (
        "GBIF reads this as the name by Larrañaga, a synonym of Trifolium polymorphum. The source names no author, "
        "so the plant is not certain and no map is shown."
    ),
}
# The area asked from GBIF. Keep it as it is: it describes the published download and its DOI.
STUDY_EXTENT = {
    "min_lon": -120,
    "max_lon": -30,
    "min_lat": -60,
    "max_lat": 35,
}
# The area shown on the maps: the same grid as the butterfly records and the habitat models. It lies inside
# STUDY_EXTENT, and the records are cut to it before each species is thinned.
MAP_EXTENT = {
    "min_lon": -120,
    "max_lon": -30,
    "min_lat": -40,
    "max_lat": 25,
}

CONFIDENCE_BY_EVIDENCE = {"direct": "high", "literature": "medium", "needs_check": "low"}
EVIDENCE_TYPE_TEXT = {
    "direct": "Eggs or caterpillars observed on the plant",
    "literature": "Reported by a catalogue or paper",
    "needs_check": "Needs checking",
}
# Manifest entries that describe the plant occurrence maps and photos, not the host records.
MAP_METADATA_KEYS = (
    "gbif_download_key", "gbif_download_doi", "gbif_download_doi_url", "gbif_download_created", "gbif_download_records",
    "gbif_download_license", "gbif_download_doi_note", "map_point_rules", "occurrence_limit_per_taxon",
    "gallery_limit_per_taxon", "gbif_method", "occurrence_dataset",
    "occurrence_core_dataset", "gallery_dataset", "occurrence_store_version", "occurrence_chunk_size",
    "occurrence_chunks", "unique_occurrence_count", "gallery_page_size", "gallery_initial_limit",
    "occurrence_core_shards_by_taxon", "occurrence_core_shard_strategy", "gallery_shards_by_taxon",
    "gallery_shard_strategy", "gallery_preview_dataset", "gallery_preview_per_category",
    "gallery_photo_context_order", "gallery_photo_contexts", "gallery_license_policy",
)
MAP_TAXON_KEYS = ("gbif_resolution", "gbif_taxon_key", "gbif_status", "occurrence_count", "occurrence_mode",
                  "gbif_record_count", "gallery_count", "gallery_total_records", "eligible_photo_count",
                  "commercial_safe_photo_count", "occurrence_file")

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


def same_source_row(record: dict[str, Any]) -> tuple[str, str, str, str]:
    """What two records must share before one may be filed under the other."""
    return record["butterfly_taxon"], record["host_taxon_name"], record["host_taxon_rank"], record["source_id"]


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
            if same_source_row(record) != same_source_row(by_id[target]):
                raise ValueError(f"{record_id} is merged into {target}, a record of another butterfly, plant, rank or source.")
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
        # With the subspecies where that decided the species, so the change of name can be followed.
        "butterfly_name_verbatim": " ".join(
            filter(None, (record["butterfly_name_verbatim"], record.get("butterfly_subspecies_verbatim")))),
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
    if taxon["rank"] == "species" and UNCERTAIN_NAME.search(taxon["canonical_name"]):
        return {"query": taxon["canonical_name"], "rank": taxon["rank"], "status": "not_resolved",
                "note": "Uncertain or unnamed plant; not looked up as a species."}
    cache_key = f"{taxon['rank']}:{taxon['canonical_name'].lower()}"
    withheld = GBIF_MATCHES_WITHHELD.get(taxon["canonical_name"])
    if withheld:
        resolution = {"query": taxon["canonical_name"], "rank": taxon["rank"], "status": "not_resolved", "note": withheld}
        cache.setdefault("taxa", {})[cache_key] = resolution
        return resolution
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

    override = GBIF_NAME_OVERRIDES.get(taxon["canonical_name"])
    params = {
        "name": override or taxon["canonical_name"],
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
    gbif_rank = (clean_text(data.get("rank")) or "").lower()
    requested_rank = taxon["rank"]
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
        if override:
            resolution["looked_up_as"] = override

    resolution = enrich_accepted_usage(resolution, cache)
    cache.setdefault("taxa", {})[cache_key] = resolution
    time.sleep(REQUEST_DELAY_SECONDS)
    return resolution


def gbif_key(taxon: dict[str, Any]) -> int | None:
    """The accepted GBIF key. A synonym's own key would miss every record filed under the accepted name."""
    resolution = taxon.get("gbif_resolution") or {}
    key = resolution.get("accepted_usage_key") or taxon.get("gbif_taxon_key")
    return int(key) if key else None


def taxa_to_download(taxa: list[dict[str, Any]], kept_genera: set[str]) -> list[dict[str, Any]]:
    """Every resolved species, whether or not its genus is also in the data.

    A genus is asked for only when no species of it is named and its map was already published.
    """
    named = {taxon["genus"] for taxon in taxa if taxon["rank"] == "species"}
    return [
        taxon for taxon in taxa
        if gbif_key(taxon) and (
            taxon["rank"] == "species"
            or (taxon["rank"] == "genus" and taxon["genus"] not in named and taxon["slug"] in kept_genera)
        )
    ]


def download_request(keys: list[int]) -> dict[str, Any]:
    def limit(kind: str, key: str, value: float) -> dict[str, str]:
        return {"type": kind, "key": key, "value": str(value)}

    return {
        "format": "DWCA",
        "checklistKey": GBIF_BACKBONE,
        "sendNotification": False,
        "predicate": {"type": "and", "predicates": [
            {"type": "in", "key": "TAXON_KEY", "checklistKey": GBIF_BACKBONE,
             "values": [str(key) for key in sorted(set(keys))]},
            limit("greaterThanOrEquals", "DECIMAL_LONGITUDE", STUDY_EXTENT["min_lon"]),
            limit("lessThanOrEquals", "DECIMAL_LONGITUDE", STUDY_EXTENT["max_lon"]),
            limit("greaterThanOrEquals", "DECIMAL_LATITUDE", STUDY_EXTENT["min_lat"]),
            limit("lessThanOrEquals", "DECIMAL_LATITUDE", STUDY_EXTENT["max_lat"]),
            limit("equals", "HAS_COORDINATE", "true"),
            limit("equals", "HAS_GEOSPATIAL_ISSUE", "false"),
            limit("equals", "OCCURRENCE_STATUS", "PRESENT"),
            {"type": "not", "predicate": {
                "type": "in", "key": "BASIS_OF_RECORD", "values": ["FOSSIL_SPECIMEN", "LIVING_SPECIMEN"]}},
        ]},
    }


def submit_download(request: dict[str, Any]) -> str:
    username, password = os.environ["GBIF_USERNAME"], os.environ["GBIF_PASSWORD"]
    response = requests.post(f"{GBIF_DOWNLOAD_URL}/request", json={**request, "creator": username},
                             auth=(username, password), timeout=60)
    if not response.ok:
        # Never print the body: GBIF can echo the account name.
        raise SystemExit(f"GBIF refused the download request (HTTP {response.status_code}).")
    return response.text.strip()


def refresh_download_status(folder: Path) -> dict[str, Any]:
    key = load_json(folder / "download.json")["key"]
    response = requests.get(f"{GBIF_DOWNLOAD_URL}/{key}", timeout=30)
    response.raise_for_status()
    info = response.json()
    info.get("request", {}).pop("creator", None)
    write_json(folder / "download.json", info)
    return info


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
    map_metadata: dict[str, Any],
) -> dict[str, Any]:
    return {
        "metadata": {
            **input_metadata(args),
            "study_extent": MAP_EXTENT,
            "gbif_download_extent": STUDY_EXTENT,
            "confidence_policy": {
                "association_metadata": "Observed, reported and needs-check records are published; excluded records are not.",
                "ui_thresholds": (
                    "High shows observed host use only; Medium adds hosts reported by a catalogue or paper; "
                    "Low adds records that need checking."
                ),
                "default_occurrence_downloads": "Every named species is mapped. A genus has no map of its own when species of it are named.",
            },
            "scientific_caveat": (
                "Host-plant GBIF layers are optional context overlays. They are not SDM predictors "
                "and do not demonstrate local host use."
            ),
            **map_metadata,
        },
        "taxa": taxa,
    }


def write_metadata_files(
    args: argparse.Namespace,
    associations: list[dict[str, Any]],
    taxa: list[dict[str, Any]],
    map_metadata: dict[str, Any],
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


def resolve_taxa(taxa: list[dict[str, Any]], cache_path: Path, *, refresh: bool = False) -> None:
    """Attach GBIF keys to the taxa and keep the cache to exactly the plants in the data."""
    cache = load_cache(cache_path)
    before = json.dumps(cache, sort_keys=True)
    for taxon in taxa:
        resolution = resolve_taxon(taxon, cache, refresh=refresh)
        taxon["gbif_resolution"] = resolution
        taxon["gbif_taxon_key"] = resolution.get("gbif_taxon_key")
        taxon["gbif_status"] = resolution["status"]
    current = {f"{taxon['rank']}:{taxon['canonical_name'].lower()}" for taxon in taxa}
    cache["taxa"] = {key: value for key, value in sorted(cache["taxa"].items()) if key in current}
    used = {str(value.get("accepted_usage_key")) for value in cache["taxa"].values()}
    cache["accepted_taxa"] = {
        key: value for key, value in sorted(cache.get("accepted_taxa", {}).items()) if key in used}
    if json.dumps(cache, sort_keys=True) != before:
        write_json(cache_path, cache)


def kept_genus_layers() -> set[str]:
    baseline = load_json(HOST_PLANT_SCRIPTS / "mapped_plants_baseline.json")["mapped_plants"]
    return {slug for slug in baseline if slug.startswith("genus_")}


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
        if not args.preserve_manifest_from:
            raise SystemExit("--staging-dir needs --preserve-manifest-from, or every plant map would be set to 0 points.")
    if args.preserve_manifest_from:
        map_metadata = preserve_map_metadata(taxa, load_json(args.preserve_manifest_from))
        write_metadata_files(args, associations, taxa, map_metadata)
        kept = sum(1 for taxon in taxa if taxon["occurrence_count"])
        return {"message": f"Wrote {len(associations)} host records and {len(taxa)} plants to {args.output}; kept {kept} "
                           f"mapped plants; removed: {', '.join(map_metadata['removed_map_layers']) or 'none'}."}

    resolve_taxa(taxa, args.cache, refresh=args.refresh_taxa)
    if args.resolve_taxa:
        missing = [taxon["canonical_name"] for taxon in taxa if taxon["rank"] == "species" and not gbif_key(taxon)]
        return {"message": f"Resolved {sum(1 for t in taxa if t['rank'] == 'species') - len(missing)} species; "
                           f"not resolved: {', '.join(missing) or 'none'}."}
    targets = taxa_to_download(taxa, kept_genus_layers())
    if args.request_download:
        request = download_request([gbif_key(taxon) for taxon in targets])
        args.request_download.mkdir(parents=True, exist_ok=False)
        write_json(args.request_download / "request.json", request)
        key = submit_download(request)
        write_json(args.request_download / "download.json", {"key": key})
        return {"message": f"Requested GBIF download {key} for {len(targets)} plants."}

    from scripts.host_plants.build_area_cells import build_area_cells
    from scripts.host_plants.build_host_plant_taxon_shards import build_maps

    download = load_json(args.build_maps / "download.json")
    requested = set(load_json(args.build_maps / "request.json")["predicate"]["predicates"][0]["values"])
    new = [taxon["canonical_name"] for taxon in targets if str(gbif_key(taxon)) not in requested]
    if new:
        raise SystemExit(f"This download does not cover {', '.join(new)}. Request a new one.")
    map_metadata = build_maps(
        args.build_maps / f"{download['key']}.zip", download, taxa, targets, kept_genus_layers(), args.output)
    write_metadata_files(args, associations, taxa, map_metadata)
    build_area_cells(args.output)
    return {"message": f"Wrote {map_metadata['unique_occurrence_count']:,} map points for "
                       f"{map_metadata['occurrence_ref_count']} plants to {args.output}."}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER_PATH)
    parser.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY_PATH)
    parser.add_argument("--tombstones", type=Path, default=DEFAULT_TOMBSTONES_PATH)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE_PATH)
    parser.add_argument("--refresh-taxa", action="store_true", help="Look up every plant again, ignoring the cache.")
    parser.add_argument("--preserve-manifest-from", type=Path,
                        help="Existing manifest whose map points and photo indexes are kept for plants still in the data.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--staging-dir", type=Path,
                      help="Write only the three metadata files to this folder. No network, no live files.")
    mode.add_argument("--resolve-taxa", action="store_true", help="Only look up the plants' GBIF keys.")
    mode.add_argument("--request-download", type=Path, metavar="FOLDER", help="Ask GBIF for the plant records.")
    mode.add_argument("--download-status", type=Path, metavar="FOLDER", help="Update FOLDER/download.json from GBIF.")
    mode.add_argument("--build-maps", type=Path, metavar="FOLDER", help="Build all files from the fetched download.")
    args = parser.parse_args()
    if not any((args.preserve_manifest_from, args.staging_dir, args.resolve_taxa, args.request_download,
                args.download_status, args.build_maps)):
        parser.error("choose what to do: --preserve-manifest-from, --staging-dir, --resolve-taxa, --request-download, "
                     "--download-status or --build-maps")
    return args


def main() -> int:
    args = parse_args()
    if args.download_status:
        info = refresh_download_status(args.download_status)
        print(f"GBIF download {info['key']}: {info['status']}, {info.get('totalRecords', 0):,} records.")
        return {"SUCCEEDED": 0, "PREPARING": 1, "RUNNING": 1, "SUSPENDED": 1}.get(info["status"], 2)
    print(run_pipeline(args)["message"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
