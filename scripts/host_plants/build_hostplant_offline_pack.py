#!/usr/bin/env python3
"""The offline host-plant guide: one JSON with all records, and one file with a photo of most plants.

build_compact_data.py calls build_core() and pack_thumbs() and ships the results. Both read public/ only, use the
standard library only, and give the same bytes for the same input. The core JSON explains its own keys in "schema";
expand_association() turns a record back into the fields of host_plant_associations.json.

Photo file (.himg): "HIMG", the header's length (uint32, little-endian), the header (UTF-8 JSON), then the WebP images.
header.entries[slug].offset counts from the end of the header.

Usage:
  python scripts/host_plants/build_hostplant_offline_pack.py --out-dir DIR
      Write hostplant_guide_core.json and hostplant_thumbs.himg to DIR, to look at them.
  python scripts/host_plants/build_hostplant_offline_pack.py --import-thumbs PACK_DIST --archive DOWNLOAD.zip
      Bring checked thumbnails into public/data/hostplants_offline/. Each must be the same image, under the same license
      and name, as in the GBIF download.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import struct
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.host_plants.publish_audited_associations import (  # noqa: E402
    EVIDENCE_LEVEL_OF_TIER, EVIDENCE_TIERS, LOCALITY_SCOPES, private_text)

PUBLIC = ROOT / "public"
FOLDER = "data/hostplants_offline"
THUMBS_MANIFEST = "hostplant_thumbs_manifest.json"
SCHEMA_VERSION = "2.0.0"
MAGIC = b"HIMG"
MODIFICATIONS = "Images were resized to at most 400 px and converted to WebP."

LEVELS = ("species", "genus", "family")
STRENGTH = {tier: len(EVIDENCE_TIERS) - i for i, tier in enumerate(EVIDENCE_TIERS)}
# Names used in the source tables that differ from the country names of the records.
COUNTRY_ALIASES = {"Trinidad": "Trinidad and Tobago", "Surinam": "Suriname", "Costa Rica, ACG": "Costa Rica"}
BROAD_REGIONS = {"Neotropics", "New World", "South America", "Central America", "West Indies", "Unknown"}
# Stray labels inside the study area that are not places a Neotropical filter should offer.
DROPPED_COUNTRIES = {"France", "United States Minor Outlying Islands"}

# Field of host_plant_associations.json: (key in the core, table its number points into). See SCHEMA.
TEXT_FIELDS = {"evidence_detail": "d", "notes_for_web_app": "n", "source_refs": "r", "page_or_table": "p",
               "audit_note": "an", "audit_reason": "ar", "verified_quote": "vq", "verified_page_or_table": "vp",
               "verified_citation": "vc", "verified_url_or_doi": "vu"}
PROOF_FIELDS = {"citation": "vc", "page_or_table": "vp", "url_or_doi": "vu", "quote": "vq"}
CODE_FIELDS = {"primary_source_status": ("ps", "primary_source_statuses"), "quote_type": ("qt", "quote_types")}

SCHEMA = {
    "about": "Each association is one audited source record. An absent key has the default given here. "
             "'text' means a position in texts[].",
    "associations": {
        "id": "Wings Atlas record ID, for keys and links only",
        "b": "butterfly: position in butterflies[]",
        "h": "host plant: position in plants[]",
        "t": "evidence tier: position in evidence_tiers[]. evidence_tiers[t].evidence_level gives the older three levels",
        "lo": "locality scope: position in locality_scopes[]",
        "rk": "rank of the host identification: species | genus | family",
        "co": "country or region as published: position in regions[]; absent = not given",
        "cx": "context: wild | captive; absent = unknown",
        "s": "source: position in source_ids[], whose value is a key of sources{}",
        "also": "other sources of the same record: positions in source_ids[]; absent = none",
        "d": "what the source reports (evidence_detail): text",
        "n": "note for readers (notes_for_web_app): text; absent = none",
        "an": "audit_note: text; absent = same as n; null = none",
        "ar": "audit_reason, why the record has its tier: text",
        "r": "source_refs, the reference as the source gives it: text; absent = none",
        "p": "page or table in the source: text; absent = none",
        "ps": "primary_source_status: position in primary_source_statuses[]",
        "qt": "quote_type: position in quote_types[]; absent = no quote",
        "vq": "verified_quote: text; absent = none",
        "vp": "verified_page_or_table: text; absent = none",
        "vc": "verified_citation: text; absent = none",
        "vu": "verified_url_or_doi: text; absent = none",
        "ce": "corroborating_evidence, an independent second source: {vc, vp, vu, vq} as above; absent = none",
        "vh": "host name as the source gives it; absent = same as plants[h].name; null = the source gives none",
        "vb": "butterfly name as the source gives it; absent = same as butterflies[b].name",
        "ls": "life stage; absent = unspecified",
        "ov": "finer rank (species | genus) that already covers this genus or family record for the butterfly; absent = none",
    },
    "butterflies": {
        "aliases": "old names and spellings that should find this butterfly",
        "countries": "occurrence records per country (records, not sites)",
        "region": "region of the distribution model; null = no model",
        "host_counts": "unique hosts with their records merged, without genus or family hosts that a finer host covers. "
                       "tiers and ranks count each host once, by its strongest record; with_overlapping also counts the "
                       "covered ones; records = source records",
    },
    "plants": {
        "accepted_name": "GBIF accepted or corrected name when it differs",
        "occ_total": "map points (at most 2,000 per species); 0 = no map",
        "gbif_records": "GBIF places before thinning; null for genera mapped from their named species and unmapped plants",
        "countries": "map points per country",
        "tier_counts": "source records per evidence tier",
        "photos": "photos in the online gallery: total and commercial_safe; also in gallery_photo_counts{} by slug",
        "thumb": "size, context and license of the offline photo; null = none. The full credit is in the photo file",
    },
    "elev": "Metres on WorldClim 2.1 at 10 arc-minutes (cells of about 18 km), so mountain values are approximate. "
            "p10/med/p90 = percentiles, n = points used, bands = bands with at least 10 % of the points and that of the median.",
}


def load(path: Path) -> Any:
    return json.loads(path.read_bytes())


def dump(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def norm(name: str | None) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).lower()


def tidy(text: str | None) -> str | None:
    return re.sub(r"\s+", " ", text or "").strip() or None


class Table:
    """Repeated values stored once. Records carry the position."""

    def __init__(self, items: Iterable = ()):
        self.items = list(items)
        self.places = {item: place for place, item in enumerate(self.items)}

    def add(self, item) -> int:
        if item not in self.places:
            self.places[item] = len(self.items)
            self.items.append(item)
        return self.places[item]


# --- the core -----------------------------------------------------------------------------------------------------------

def accepted_name(taxon: dict) -> str | None:
    """The same choice as in src/utils/hostPlantTable.js."""
    found = taxon.get("gbif_resolution") or {}
    name = next((found[key] for key in ("accepted_canonical_name", "accepted_scientific_name", "canonical_name", "genus",
                                        "scientific_name") if found.get(key)), None)
    return name if name and norm(name) != norm(taxon["canonical_name"]) else None


def group_hosts(associations: list[dict], taxa: dict[str, dict]) -> list[dict]:
    """One group per butterfly, rank and host (groupHostPlantAssociations in the app), with its strongest tier and the
    finer rank that covers it."""
    groups: dict[tuple, dict] = {}
    for row in associations:
        level, taxon = row["host_id_level"], taxa[row["host_taxon_slug"]]
        group = groups.setdefault((row["butterfly_taxon"], level, norm(row["host_taxon_name"])), {
            "butterfly": row["butterfly_taxon"], "level": level, "genera": {}, "family": None, "records": []})
        group["records"].append(row)
        if level != "family":
            group["genera"].update({genus: True for genus in (row["host_taxon_name"].split(" ")[0], taxon["genus"]) if genus})
        group["family"] = group["family"] or row["host_plant_family"] or taxon["family"]
    covers: dict[tuple, str] = {}
    for group in groups.values():
        names = [("genus", genus) for genus in group["genera"]] if group["level"] == "species" else []
        names += [("family", group["family"])] if group["level"] != "family" else []
        for level, name in names:
            key = (group["butterfly"], level, norm(name))
            covers[key] = "species" if covers.get(key) == "species" else group["level"]
    for group in groups.values():
        names = {"species": [], "genus": group["genera"], "family": [group["family"]]}[group["level"]]
        found = (covers.get((group["butterfly"], group["level"], norm(name))) for name in names)
        group["overlap"] = next((cover for cover in found if cover), None)
        group["tier"] = max((row["evidence_tier"] for row in group["records"]), key=STRENGTH.get)
    return list(groups.values())


def butterfly_aliases(data: Path, names: set[str], associations: list[dict]) -> dict[str, list[str]]:
    aliases = load(data / "taxonomy_search_aliases.json")["aliases"]
    synonyms = load(data / "taxonomy_synonyms.json")["synonyms"]
    current = {row["old_name"]: row["canonical_species"] for row in aliases}
    # Another valid species' name must never lead here.
    valid = names | {row["species"] for row in load(data / "sdm" / "sdm_metadata.json")["species"]}
    found = defaultdict(set)
    for row in aliases:
        found[row["canonical_species"]].add(row["old_name"])
    for row in synonyms:
        name = current.get(row["accepted"], row["accepted"])
        found[name] |= {row["synonym"], row["accepted"]}
    for row in associations:
        found[row["butterfly_taxon"]].add(tidy(row["butterfly_name_verbatim"]))
    return {name: sorted(alias for alias in found[name] if alias and alias not in valid) for name in names}


def kept_countries(counts: dict[str, int]) -> dict[str, int]:
    return dict(sorted(((country, count) for country, count in counts.items() if country and country not in DROPPED_COUNTRIES),
                       key=lambda entry: (-entry[1], entry[0])))


def country_counts(species_rows: Iterable[dict]) -> dict[str, Counter]:
    """Records per country of every "Genus species", from the rows of the lite field summary."""
    counts: dict[str, Counter] = defaultdict(Counter)
    for row in species_rows:
        counts[f"{row['genus']} {row['species']}"].update(row["countries"])
    return counts


def build_core(public: Path, species_rows: Iterable[dict]) -> dict[str, Any]:
    data, host = public / "data", public / "data" / "host_plants"
    table, manifest = load(host / "host_plant_associations.json"), load(host / "host_plant_layers_manifest.json")
    elevation, thumbs = load(public / FOLDER / "hostplant_elevation.json"), load(public / FOLDER / THUMBS_MANIFEST)
    associations, taxa, maps = table["associations"], manifest["taxa"], manifest["metadata"]
    if elevation["metadata"]["gbif_download_key"] != maps["gbif_download_key"]:
        raise RuntimeError("hostplant_elevation.json belongs to other plant maps: run scripts/host_plants/build_hostplant_elevation.py")
    by_slug = {taxon["slug"]: taxon for taxon in taxa}
    photo = {thumb["slug"]: thumb for thumb in thumbs["thumbnails"]}
    if not set(photo) <= set(by_slug):
        raise RuntimeError(f"Thumbnails of unknown plants: {sorted(set(photo) - set(by_slug))}")
    tribe = {row["butterfly_taxon"]: row["butterfly_tribe"] for row in associations}
    names = sorted(tribe)
    model_region = {row["species"]: row.get("region") for row in load(data / "sdm" / "sdm_metadata.json")["species"]}
    aliases, seen_in = butterfly_aliases(data, set(names), associations), country_counts(species_rows)
    groups, covered_by = defaultdict(list), {}
    for group in group_hosts(associations, by_slug):
        groups[group["butterfly"]].append(group)
        covered_by.update({row["id"]: group["overlap"] for row in group["records"]})

    butterflies = []
    for name in names:
        shown = [group for group in groups[name] if not group["overlap"]]
        tiers, ranks = Counter(group["tier"] for group in shown), Counter(group["level"] for group in shown)
        butterflies.append({
            "id": name.lower().replace(" ", "_"), "name": name, "genus": name.split()[0], "tribe": tribe[name],
            "aliases": aliases[name], "countries": kept_countries(seen_in[name]), "region": model_region.get(name),
            "elev": elevation["butterflies"].get(name),
            "host_counts": {"tiers": {tier: tiers[tier] for tier in EVIDENCE_TIERS}, "ranks": {rank: ranks[rank] for rank in LEVELS},
                            "total_unique": len(shown), "with_overlapping": len(groups[name]),
                            "records": sum(len(group["records"]) for group in groups[name])}})

    eaters = defaultdict(set)
    for row in associations:
        eaters[row["host_taxon_slug"]].add(row["butterfly_taxon"])
    plants = []
    for taxon in taxa:
        slug, thumb = taxon["slug"], photo.get(taxon["slug"])
        plants.append({
            "slug": slug, "name": taxon["canonical_name"], "accepted_name": accepted_name(taxon), "rank": taxon["rank"],
            "family": taxon["family"], "genus": taxon["genus"], "occ_total": taxon["occurrence_count"],
            "gbif_records": taxon.get("gbif_record_count"), "occ_mode": taxon["occurrence_mode"],
            "countries": kept_countries(elevation["plant_countries"].get(slug, {})), "elev": elevation["plants"].get(slug),
            "butterfly_count": len(eaters[slug]), "tribes": sorted({tribe[name] for name in eaters[slug]}),
            "tier_counts": taxon["evidence_tier_counts"],
            "photos": {"total": taxon.get("eligible_photo_count") or 0,
                       "commercial_safe": taxon.get("commercial_safe_photo_count") or 0},
            "thumb": thumb and {"w": thumb["width"], "h": thumb["height"], "ctx": thumb["photo_context"],
                                "license": thumb["license_code"], "commercial_safe": thumb["commercial_safe"]}})

    regions = []
    for region in sorted({row["country_or_region"] for row in associations if row["country_or_region"]}):
        parts = [region] if region in COUNTRY_ALIASES else region.split("; ")
        regions.append({"name": region,
                        "countries": sorted({COUNTRY_ALIASES.get(part, part) for part in parts if part not in BROAD_REGIONS})})
    countries = {country for entry in (*butterflies, *plants, *regions) for country in entry["countries"]}

    labels = table["metadata"]["evidence_tier_schema"]
    core = {
        "schema_version": SCHEMA_VERSION, "source_generated_at": table["metadata"]["generated_at"],
        "counts": {"associations": len(associations), "butterflies": len(butterflies), "plants": len(plants),
                   "mapped_plants": sum(plant["occ_total"] > 0 for plant in plants), "plant_thumbnails": len(photo),
                   "evidence_tiers": table["metadata"]["evidence_tier_counts"],
                   "locality_scopes": table["metadata"]["locality_scope_counts"]},
        "gbif_download": {"doi_url": maps["gbif_download_doi_url"], "license": maps["gbif_download_license"],
                          "note": "Plant map counts derive from this GBIF download."},
        "caveat": maps["scientific_caveat"], "schema": SCHEMA,
        "evidence_tiers": [{"key": tier, "label_en": labels["labels_en"][tier], "label_es": labels["labels_es"][tier],
                            "evidence_level": EVIDENCE_LEVEL_OF_TIER[tier], "default_on": tier in labels["default_visible_tiers"]}
                           for tier in EVIDENCE_TIERS],
        "locality_scopes": list(LOCALITY_SCOPES), "elevation_bands": elevation["bands"], "countries": sorted(countries),
        "regions": regions, "gallery_photo_counts": {plant["slug"]: plant["photos"] for plant in plants if plant["photos"]["total"]},
    }
    core.update(pack_associations(associations, names, plants, regions, covered_by))
    return {**core, "butterflies": butterflies, "plants": plants}


def pack_associations(associations, names, plants, regions, covered_by) -> dict[str, Any]:
    texts, sources, records = Table(), {}, []
    source_ids = Table(sorted({row["source_id"] for row in associations}))
    codes = {field: Table(sorted({row[field] for row in associations if row[field]})) for field in CODE_FIELDS}
    butterfly, plant = Table(names), Table(entry["slug"] for entry in plants)
    region = Table(entry["name"] for entry in regions)
    for row in associations:
        source = {"label": row["citation_for_ui"], "citation": row["source_citation"], "url": row["doi_or_url"]}
        if sources.setdefault(row["source_id"], source) != source:
            raise RuntimeError(f"Source {row['source_id']} has more than one citation")
        host = plant.places[row["host_taxon_slug"]]
        entry = {"id": row["id"], "b": butterfly.places[row["butterfly_taxon"]], "h": host,
                 "t": EVIDENCE_TIERS.index(row["evidence_tier"]), "lo": LOCALITY_SCOPES.index(row["locality_scope"]),
                 "rk": row["host_id_level"], "s": source_ids.places[row["source_id"]]}
        if row["country_or_region"]:
            entry["co"] = region.places[row["country_or_region"]]
        if row["evidence_context"] != "unknown":
            entry["cx"] = row["evidence_context"]
        if row["also_reported_by"]:
            entry["also"] = [source_ids.add(source_id) for source_id in row["also_reported_by"]]
        for field, key in TEXT_FIELDS.items():
            if field == "audit_note" and row[field] == row["notes_for_web_app"]:
                continue
            if row[field]:
                entry[key] = texts.add(row[field])
            elif field == "audit_note":
                entry[key] = None
        for field, (key, _table) in CODE_FIELDS.items():
            if row[field]:
                entry[key] = codes[field].places[row[field]]
        if row["corroborating_evidence"]:
            entry["ce"] = {PROOF_FIELDS[field]: texts.add(value) for field, value in row["corroborating_evidence"].items() if value}
        if row["host_plant_name_verbatim"] != plants[host]["name"]:
            entry["vh"] = row["host_plant_name_verbatim"]
        if row["butterfly_name_verbatim"] != row["butterfly_taxon"]:
            entry["vb"] = row["butterfly_name_verbatim"]
        if row["life_stage"] != "unspecified":
            entry["ls"] = row["life_stage"]
        if covered_by[row["id"]]:
            entry["ov"] = covered_by[row["id"]]
        records.append(entry)
    unlisted = [source_id for source_id in source_ids.items if source_id not in sources]
    if unlisted:
        raise RuntimeError(f"Sources without a citation: {unlisted}")
    return {"source_ids": source_ids.items, "sources": dict(sorted(sources.items())),
            **{table: codes[field].items for field, (_key, table) in CODE_FIELDS.items()},
            "texts": texts.items, "associations": records}


def expand_association(core: dict[str, Any], entry: dict[str, Any]) -> dict[str, Any]:
    """The fields of host_plant_associations.json that the core keeps, for one of its records."""
    def text(key, holder=entry):
        return None if holder.get(key) is None else core["texts"][holder[key]]

    butterfly, plant = core["butterflies"][entry["b"]], core["plants"][entry["h"]]
    tier, source_id = core["evidence_tiers"][entry["t"]], core["source_ids"][entry["s"]]
    source = core["sources"][source_id]
    row = {field: text(key) for field, key in TEXT_FIELDS.items()}
    if "an" not in entry:
        row["audit_note"] = row["notes_for_web_app"]
    proof = entry.get("ce")
    return {
        **row, "id": entry["id"], "butterfly_taxon": butterfly["name"], "butterfly_tribe": butterfly["tribe"],
        "butterfly_name_verbatim": entry.get("vb", butterfly["name"]), "host_taxon_slug": plant["slug"],
        "host_taxon_name": plant["name"], "host_plant_name_verbatim": entry.get("vh", plant["name"]),
        "host_id_level": entry["rk"], "evidence_tier": tier["key"], "evidence_tier_label": tier["label_en"],
        "evidence_tier_label_es": tier["label_es"], "evidence_level": tier["evidence_level"],
        "locality_scope": core["locality_scopes"][entry["lo"]],
        "country_or_region": core["regions"][entry["co"]]["name"] if "co" in entry else None,
        "evidence_context": entry.get("cx", "unknown"), "life_stage": entry.get("ls", "unspecified"),
        "source_id": source_id, "also_reported_by": [core["source_ids"][place] for place in entry.get("also", [])],
        "citation_for_ui": source["label"], "source_citation": source["citation"], "doi_or_url": source["url"],
        **{field: core[table][entry[key]] if key in entry else None for field, (key, table) in CODE_FIELDS.items()},
        "corroborating_evidence": {field: text(key, proof) for field, key in PROOF_FIELDS.items()} if proof else None}


# --- the photo file -----------------------------------------------------------------------------------------------------

THUMB_FIELDS = ("width", "height", "creator", "creator_basis", "rights_holder", "institution_code", "license_code",
                "license_url", "commercial_safe", "image_url", "source_url", "source_name", "gbif_id", "photo_context",
                "country", "observation_date", "observed_taxon")


def pack_thumbs(public: Path) -> bytes:
    manifest = load(public / FOLDER / THUMBS_MANIFEST)
    entries, images, offset = {}, [], 0
    for thumb in sorted(manifest["thumbnails"], key=lambda item: item["slug"]):
        image = (public / FOLDER / thumb["file"]).read_bytes()
        if hashlib.sha256(image).hexdigest() != thumb["sha256"]:
            raise RuntimeError(f"{thumb['file']} is not the image its manifest describes")
        entries[thumb["slug"]] = {"offset": offset, "length": len(image), **{key: thumb[key] for key in THUMB_FIELDS}}
        images.append(image)
        offset += len(image)
    header = dump({"version": 1, "modifications": manifest["modifications"], "entries": entries})
    return b"".join((MAGIC, struct.pack("<I", len(header)), header, *images))


def read_thumbs(raw: bytes) -> tuple[dict[str, Any], dict[str, bytes]]:
    """The header and the images of a photo file. Raises ValueError when the file is damaged."""
    if raw[:4] != MAGIC or len(raw) < 8:
        raise ValueError("Not a host-plant photo file")
    start = 8 + struct.unpack("<I", raw[4:8])[0]
    header = json.loads(raw[8:start])
    images, end = {}, 0
    for slug, entry in header["entries"].items():
        image = raw[start + entry["offset"]:start + entry["offset"] + entry["length"]]
        if entry["offset"] != end or len(image) != entry["length"] or image[:4] != b"RIFF" or image[8:12] != b"WEBP":
            raise ValueError(f"The photo of {slug} is damaged")
        images[slug], end = image, end + entry["length"]
    if start + end != len(raw):
        raise ValueError("The photo file has bytes that belong to no photo")
    return header, images


def thumb_errors(entries: dict[str, dict[str, Any]]) -> list[str]:
    """Photos without an open license and a credit of their own, or with private text."""
    from scripts.host_plants.verify_gallery_media_licenses import item_errors

    errors = []
    for slug, entry in entries.items():
        problems = item_errors({
            "media_license": entry["license_code"], "media_license_url": entry["license_url"],
            "media_commercial_safe": entry["commercial_safe"], "media_creator": entry["creator"],
            "media_creator_basis": entry["creator_basis"]}) + [f"contains a {name}" for name in private_text(entry)]
        errors += [f"{slug}: {problem}" for problem in problems]
    return errors


def import_thumbs(source: Path, archive: Path, public: Path) -> list[dict[str, Any]]:
    """Copy the thumbnails whose image, license and name GBIF confirms. Any other stops the import."""
    import zipfile

    from scripts.host_plants.build_host_plant_taxon_shards import archive_rows
    from scripts.host_plants.verify_gallery_media_licenses import archive_errors, item_errors, read_media

    listed = load(source / THUMBS_MANIFEST)["thumbnails"]
    wanted = {thumb["gbif_id"] for thumb in listed}
    media = read_media(archive, wanted)
    urls = defaultdict(list)
    for gbif_id, url in media:
        urls[gbif_id].append(url)
    with zipfile.ZipFile(archive) as files:
        institution = {row["gbifID"]: row["institutionCode"].strip() or None
                       for row in archive_rows(files, "occurrence.txt", ("gbifID", "institutionCode")) if row["gbifID"] in wanted}
    encoded = source.parent / ".cache" / "webp"
    errors, kept = [], []
    for thumb in sorted(listed, key=lambda item: item["slug"]):
        image = (source / thumb["file"]).read_bytes()
        # The pack's builder named each encoded image after its address and size, which tells which GBIF image this is.
        found = [url for url in urls[thumb["gbif_id"]] if (cached := encoded / (
            hashlib.sha256(f"{url}|400|75|4".encode()).hexdigest()[:24] + ".webp")).exists() and cached.read_bytes() == image]
        if len(found) != 1 or hashlib.sha256(image).hexdigest() != thumb["sha256"]:
            errors.append(f"{thumb['slug']}: the image is not one GBIF lists for record {thumb['gbif_id']}")
            continue
        item = {"gbifID": thumb["gbif_id"], "image_url": found[0], "media_license": thumb["license_code"],
                "media_license_url": thumb["license_url"], "media_commercial_safe": thumb["commercial_safe"],
                "media_creator": thumb["creator"], "media_creator_basis": thumb["creator_basis"],
                "media_rights_holder": thumb["rights_holder"], "institution_code": institution.get(thumb["gbif_id"])}
        errors += [f"{thumb['slug']}: {problem}" for problem in item_errors(item) + archive_errors(item, media)]
        entry = {**thumb, "image_url": found[0], "institution_code": item["institution_code"],
                 "file": f"thumbs/{thumb['slug']}.webp"}
        errors += [f"{thumb['slug']} contains a {name}" for name in private_text(entry)]
        kept.append((entry, image))
    if errors:
        raise SystemExit("\n".join(errors))
    folder = public / FOLDER
    (folder / "thumbs").mkdir(parents=True, exist_ok=True)
    for path in (folder / "thumbs").glob("*.webp"):
        if path.stem not in {entry["slug"] for entry, _image in kept}:
            path.unlink()
    for entry, image in kept:
        (folder / entry["file"]).write_bytes(image)
    entries = [{key: entry[key] for key in ("slug", "file", "bytes", "sha256", *THUMB_FIELDS)} for entry, _image in kept]
    (folder / THUMBS_MANIFEST).write_bytes(dump({
        "schema_version": SCHEMA_VERSION, "count": len(entries), "total_bytes": sum(entry["bytes"] for entry in entries),
        "license_counts": dict(sorted(Counter(entry["license_code"] for entry in entries).items())),
        "modifications": MODIFICATIONS,
        "notes": "Every photo has an open license and a named creator or rights holder of its own on GBIF.",
        "thumbnails": entries}) + b"\n")
    return entries


def record_species_rows(public: Path) -> list[dict]:
    """Country counts from the record files, in the form of the lite field summary."""
    counts: dict[tuple, Counter] = defaultdict(Counter)
    data = public / "data"
    for path in (data / "map_points_dore.json", data / "map_points_sanger.json", *sorted((data / "occurrences").glob("*.json"))):
        for row in load(path):
            if row.get("country") and row["country"] not in ("Unknown", "NA"):
                counts[row["genus"], row["species"]][row["country"]] += 1
    return [{"genus": genus, "species": species, "countries": count} for (genus, species), count in counts.items()]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--public-dir", type=Path, default=PUBLIC)
    parser.add_argument("--out-dir", type=Path)
    parser.add_argument("--import-thumbs", type=Path, metavar="PACK_DIST")
    parser.add_argument("--archive", type=Path)
    args = parser.parse_args()
    if not args.out_dir and not args.import_thumbs:
        parser.error("choose --out-dir or --import-thumbs")
    if args.import_thumbs:
        if not args.archive:
            parser.error("--import-thumbs needs --archive")
        entries = import_thumbs(args.import_thumbs, args.archive, args.public_dir)
        print(f"Imported {len(entries)} thumbnails, {sum(entry['bytes'] for entry in entries):,} bytes.")
    if args.out_dir:
        args.out_dir.mkdir(parents=True, exist_ok=True)
        core, thumbs = dump(build_core(args.public_dir, record_species_rows(args.public_dir))), pack_thumbs(args.public_dir)
        for name, raw in (("hostplant_guide_core.json", core), ("hostplant_thumbs.himg", thumbs)):
            (args.out_dir / name).write_bytes(raw)
            print(f"{name}: {len(raw):,} bytes, sha256 {hashlib.sha256(raw).hexdigest()[:12]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
