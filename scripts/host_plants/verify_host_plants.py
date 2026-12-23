#!/usr/bin/env python3
"""Check a host-plant build and measure how many butterfly species it covers.

    python3 scripts/host_plants/verify_host_plants.py --staging-dir <folder> --json-out <receipt.json> --print-score

Frozen after Wave 0: a later change to this file requires measuring the earlier builds again.
Exit code: 0 when every guardrail is at zero, 1 otherwise.

A species is covered only by a row that passes every guardrail, is Observed or Reported, names the plant to species
or genus, and comes from the Neotropics. The score averages the covered share of the four groups with equal weight.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Iterator

HERE = Path(__file__).resolve().parent
PROJECT_ROOT = HERE.parents[1]
LIVE_ASSOCIATIONS = PROJECT_ROOT / "public" / "data" / "host_plants" / "host_plant_associations.json"

DENOMINATORS = {"Ithomiini": 503, "Heliconiini_ss": 79, "Argynnini": 14, "Haeterini": 33}
SDM_DENOMINATOR = 332
RAW_SHA256 = {
    "ithomiini_hostplant_evidence_seed.json": "b25ed4d15f5c7da81296885b037033bbbeca8a6663db01e07376823c7a0adf98",
    "host_plant_literature_supplement.json": "29778752cf350e59d79b547bc9975f48700a7983d14ff9a0443dd975c0e58319",
}
CONFIDENCE = {"direct": "high", "literature": "medium", "needs_check": "low"}
COVERING_LEVELS = {"direct", "literature"}
BECCALONI = "beccaloni_2008"
BOREALIS = "borealis_acg_2025"
NHM_HOSTS = "nhm_hosts"

NEOTROPICAL_REGIONS = {
    "Argentina", "Aruba", "Bahamas", "Barbados", "Belize", "Bolivia", "Brazil", "Caribbean", "Central America", "Chile",
    "Colombia", "Costa Rica", "Cuba", "Curaçao", "Dominica", "Dominican Republic", "Ecuador", "El Salvador",
    "Falkland Islands",
    "French Guiana", "Grenada", "Guadeloupe", "Guatemala", "Guyana", "Haiti", "Hispaniola", "Honduras", "Jamaica",
    "Martinique", "Mexico", "Montserrat", "Neotropical", "Neotropics", "Nicaragua", "Panama", "Paraguay", "Peru",
    "Puerto Rico", "Saint Lucia", "South America", "Surinam", "Suriname", "Tobago", "Trinidad", "Trinidad and Tobago", "Trinidad & Tobago",
    "Uruguay", "Venezuela", "West Indies",
}
# Usual plant families per group; anything else must be marked Needs check or carry a signed review.
USUAL_FAMILIES = {
    "Ithomiini": {"Solanaceae", "Apocynaceae", "Gesneriaceae"},
    "Heliconiini_ss": {"Passifloraceae"},
    "Argynnini": {"Passifloraceae", "Violaceae"},
    "Haeterini": {"Araceae", "Arecaceae", "Costaceae", "Cyclanthaceae", "Heliconiaceae", "Marantaceae", "Poaceae",
                  "Smilacaceae", "Zingiberaceae"},
}
INTERNAL_PHRASES = (
    "Exact butterfly-host-rank key", "Medium by default for catalogue-backed", "GPT Pro", "Needs-check reference audit",
    "update slug/GBIF key", "exact source-level entries should be split", "worklist", "auditor's",
    "Re-audit 20", "host_plant_associations.json", "source_refs",
)
BANNED_SOURCES = re.compile(r"\bEOL\b|Encyclopedia of Life|\beol\.org|wikipedia", re.I)
ADULT_USE = re.compile(
    r"\bnectar|\bpollen\b|visitsFlowersOf|flower[- ]visit|\badult[- ](?:feeding|food|foraging|visit)|\badults? fe(?:ed|eding|d) (?:on|at)\b", re.I)
DOI = re.compile(r"\b10\.\d{4,9}/[^\s\"'<>;]+", re.I)
SPECIES_NAME = re.compile(r"^[A-Z][a-z]+(?:-[a-z]+)? [a-z]+(?:-[a-z]+)*$")
UNCERTAIN_WORD = re.compile(r"\b(?:nr|near|cf|aff|sp|spp|species|indet)\b|\bc\.f\.|\sX\s|\s×\s?", re.I)
INTERIM_NAME = re.compile(r"[A-Za-z]+\d+|\b\d{3,}\b")
QUOTE_GAP = "[…]"

TEXT_FIELDS = ("source_citation", "citation_for_ui", "source_refs", "evidence_type", "evidence_detail", "evidence_basis",
               "evidence_context", "source_checked", "curation_action", "notes_for_web_app", "caveats")


def load_json(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def sha256(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def plain(text: Any) -> str:
    """Letters and digits only, so line breaks, hyphenation and lost spaces in scanned text do not matter."""
    ascii_text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]", "", ascii_text.lower())


def words(value: str | None) -> list[str]:
    return [part.strip() for part in re.split(r"[;,]", value or "") if part.strip()]


def hosts_rows(document: Any) -> Iterator[dict]:
    """Every NHM HOSTS record in an export, however its pages are nested."""
    if isinstance(document, dict) and "HOSTS ID" in document:
        yield document
    elif isinstance(document, (dict, list)):
        for part in document.values() if isinstance(document, dict) else document:
            yield from hosts_rows(part)


@dataclass
class Context:
    """Everything a build is checked against."""

    inventory: list[dict]
    aliases: list[dict]
    sources: dict[str, dict]
    trail_sources: dict[str, dict]
    banned_identifiers: dict[str, str]
    tombstones: list[dict]
    families: set[str]
    ledger: dict[str, dict]
    raw: dict[str, dict]
    mapped_plants: dict[str, int]
    removable_plants: set[str]
    map_date: str | None
    archive_dir: Path | None
    archive_optional: bool = False
    regressions: bool = True
    _texts: dict[str, str | None] = field(default_factory=dict)
    _tables: dict[str, dict] = field(default_factory=dict)

    @classmethod
    def load(cls, here: Path = HERE, archive_dir: Path | None = None, archive_optional: bool = False) -> "Context":
        for name, expected in RAW_SHA256.items():
            if sha256(here / name) != expected:
                raise SystemExit(f"{name} changed since it was frozen, so record identities cannot be checked.")
        inventory = load_json(here / "inventory_633_frozen.json")
        canonical = json.dumps(inventory["species"], sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        if hashlib.sha256(canonical.encode()).hexdigest() != inventory["metadata"]["species_sha256"]:
            raise SystemExit("inventory_633_frozen.json was edited after it was frozen.")
        registry = load_json(here / "source_registry.json")
        families = load_json(here / "apg_iv_families.json")
        baseline = load_json(here / "mapped_plants_baseline.json")
        raw_records = [record for name in RAW_SHA256 for record in load_json(here / name)["records"]]
        ledger = load_json(here / "host_plant_ledger.json")["records"]
        if len({record["record_id"] for record in ledger}) != len(ledger):
            raise SystemExit("The ledger repeats a record_id.")
        return cls(
            inventory=inventory["species"],
            aliases=load_json(here / "butterfly_aliases.json")["aliases"],
            sources=registry["sources"],
            trail_sources=registry["trail_sources"],
            banned_identifiers=registry["metadata"]["banned_identifiers"],
            tombstones=load_json(here / "tombstones.json")["tombstones"],
            families=set(families["families"]),
            ledger={record["record_id"]: record for record in ledger},
            raw={f"assoc_{number:04d}": record for number, record in enumerate(raw_records, 1)},
            mapped_plants=baseline["mapped_plants"],
            removable_plants=set(baseline["removable"]),
            map_date=baseline["metadata"]["map_metadata_generated_at"],
            archive_dir=archive_dir,
            archive_optional=archive_optional,
        )

    def archived_text(self, source_id: str) -> str | None:
        """Archived text of a source, only if both the original and its text copy match the recorded hashes."""
        if source_id not in self._texts:
            entry = (self.sources.get(source_id) or {}).get("archive")
            text = None
            if entry and self.archive_dir:
                original, copy = self.archive_dir / entry["file"], self.archive_dir / entry["text_file"]
                if (original.is_file() and copy.is_file() and sha256(original) == entry["sha256"]
                        and sha256(copy) == entry["text_sha256"]):
                    text = plain(copy.read_text(encoding="utf-8", errors="replace"))
            self._texts[source_id] = text
        return self._texts[source_id]

    def source_table(self, source_id: str) -> dict[str, dict] | None:
        """Rows of a cached data source (Borealis table or NHM HOSTS export) by their own record number."""
        if source_id not in self._tables:
            entry = (self.sources.get(source_id) or {}).get("archive")
            table = None
            if entry and self.archive_dir and (self.archive_dir / entry["file"]).is_file():
                path = self.archive_dir / entry["file"]
                if sha256(path) == entry["sha256"]:
                    if source_id == BOREALIS:
                        with path.open(encoding="utf-8", errors="replace", newline="") as handle:
                            table = {row["Voucher"]: row for row in csv.DictReader(handle, delimiter="\t")}
                    else:
                        table = {str(row["HOSTS ID"]): row for row in hosts_rows(load_json(path))}
            self._tables[source_id] = table
        return self._tables[source_id]


# --- Row checks. Each returns the reasons a row fails; an empty list means it passes. ----------------


def check_identity(row: dict, ctx: Context) -> list[str]:
    """The row still describes the record its ID was given to, and cites one source throughout."""
    problems = []
    raw = ctx.raw.get(row["id"])
    if raw:
        name = row.get("butterfly_name_verbatim") or row["butterfly_taxon"]
        if name != " ".join(raw["butterfly_taxon"].split()):
            problems.append(f"butterfly differs from the original record ({raw['butterfly_taxon']})")
        if row["host_taxon_rank"] == "species" and row["host_taxon_name"] != raw.get("host_plant_species"):
            problems.append("plant differs from the original record")
        if row["host_taxon_rank"] == "genus" and raw.get("host_plant_genus") and row["host_taxon_name"] != raw["host_plant_genus"]:
            problems.append("plant genus differs from the original record")
    shown = re.match(r"[^\W\d_]+(?:-[^\W\d_]+)?", row.get("citation_for_ui") or "")
    if shown and shown.group(0).lower() not in (row.get("source_citation") or "").lower():
        problems.append("the displayed citation belongs to another source")
    record = ctx.ledger.get(row["id"])
    if "source_id" in row:
        if not record:
            problems.append("record is not in the ledger")
        else:
            for name in ("source_id", "butterfly_taxon", "host_taxon_name", "host_taxon_rank", "evidence_level",
                         "record_setting", "life_stage", "interaction_type"):
                if row.get(name) != record.get(name):
                    problems.append(f"{name} differs from the ledger")
    return problems


def check_tombstones(row: dict, ctx: Context) -> list[str]:
    for stone in ctx.tombstones:
        same_pair = (display_name(row["butterfly_taxon"], ctx), row["host_taxon_name"]) == (
            stone["butterfly_taxon"], stone["host_taxon_name"])
        if row["id"] == stone["record_id"] or (stone.get("blocks_pair") and same_pair):
            return [f"blocked record {stone['record_id']}: {stone['reason']}"]
    return []


def check_butterfly(row: dict, ctx: Context) -> list[str]:
    names = {species["name"]: species for species in ctx.inventory}
    entry = names.get(row["butterfly_taxon"])
    if not entry:
        return [f"{row['butterfly_taxon']} is not displayed by the app"]
    if "butterfly_tribe" in row and row["butterfly_tribe"] != entry["tribe"]:
        return ["wrong tribe"]
    original = row.get("butterfly_name_verbatim")
    if original and original != row["butterfly_taxon"] and display_name(original, ctx) != row["butterfly_taxon"]:
        return [f"no alias entry explains the change from {original}"]
    return []


def check_citation(row: dict, ctx: Context) -> list[str]:
    source = ctx.sources.get(row.get("source_id") or "")
    if not source:
        return ["no registered source"]
    expected = {"citation_for_ui": source["short_citation"], "source_citation": source["full_citation"],
                "doi_or_url": source["url"]}
    problems = [f"{name} is not the registry's" for name, value in expected.items() if row.get(name) != value]
    known = ctx.sources.keys() | ctx.trail_sources.keys()
    if not row.get("original_source_id") or set(row["original_source_id"]) - known:
        problems.append("original source missing or not registered")
    if BANNED_SOURCES.search(" ".join(str(value) for value in (row.get("doi_or_url"), source["full_citation"], source["url"]))):
        problems.append("EOL and Wikipedia are not accepted as sources")
    return problems


def check_dois(row: dict, ctx: Context) -> list[str]:
    registered = {str(source["doi"]).lower() for source in ctx.sources.values() if source.get("doi")}
    text = " ".join(str(row.get(name) or "") for name in ("doi_or_url", *TEXT_FIELDS))
    found = {doi.lower().rstrip(".,)]") for doi in DOI.findall(text)}
    return [f"{doi} is not a registered DOI" for doi in sorted(found) if doi not in registered or doi in ctx.banned_identifiers]


def check_region(row: dict, ctx: Context) -> list[str]:
    if not claims_coverage(row):
        return []
    entry = next((species for species in ctx.inventory if species["name"] == row["butterfly_taxon"]), None)
    if entry and not entry["eligible_neotropical"]:
        return ["the butterfly is not Neotropical"]
    if not any(region in NEOTROPICAL_REGIONS for region in words(row.get("country_or_region"))):
        return ["no Neotropical locality"]
    return []


def check_adult_use(row: dict, ctx: Context) -> list[str]:
    record = ctx.ledger.get(row["id"], {})
    if row.get("interaction_type", "larval_host") != "larval_host":
        return ["not a larval host interaction"]
    if "adult" in (row.get("life_stage") or "").lower():
        return ["life stage is adult"]
    text = " ".join(str(value) for value in (*(row.get(name) or "" for name in TEXT_FIELDS), record.get("verbatim_quote") or ""))
    return ["describes adult feeding"] if ADULT_USE.search(text) else []


def catalogue_refs_all_captive(refs: str) -> bool:
    """Read the catalogue's own reference string, independently of how the ledger was labelled."""
    parts = [part for part in re.split(r"[;\[\]|]+(?![^()]*\))", refs) if re.search(r"\d{4}|In press|In prep", part)]
    return bool(parts) and all("captive" in part.lower() for part in parts)


def check_captive(row: dict, ctx: Context) -> list[str]:
    if row["evidence_level"] not in COVERING_LEVELS:
        return []
    if row.get("record_setting") == "captive" or row.get("evidence_context") == "captive":
        return ["captive record above Needs check"]
    from_catalogue = row.get("source_id") == BECCALONI or (row.get("source_citation") or "").startswith("Beccaloni")
    if from_catalogue and catalogue_refs_all_captive(row.get("source_refs") or ""):
        return ["the catalogue lists only captive records"]
    if row["evidence_level"] == "direct" and row.get("record_setting") != "wild":
        return ["Observed without a wild record"]
    return []


def names_pair(quote: str, record: dict) -> bool:
    """The quoted passage names both this butterfly and this plant."""
    text = plain(quote)
    butterflies = {plain(record[key].split()[1]) for key in ("butterfly_taxon", "butterfly_name_verbatim")}
    plant = record["host_taxon_name"].split()
    if len(plant) == 1:
        return any(name in text for name in butterflies) and plain(plant[0]) in text
    # Source spelling may differ from the stored one (stramoniifolium / stramonifolium).
    written = re.findall(r"[a-z]+(?:-[a-z]+)*", (record.get("host_plant_name_verbatim") or "").split("(")[0])
    plants = {plain(plant[1]), *(plain(word) for word in written if len(word) > 3)}
    return any(name in text for name in butterflies) and any(name in text for name in plants)


def check_proof(row: dict, ctx: Context) -> list[str]:
    """Observed rows need a quotation that is really in the archived paper and names this pair."""
    record = ctx.ledger.get(row["id"], {})
    observed, quote = row["evidence_level"] == "direct", record.get("verbatim_quote")
    if not observed and not quote:
        return []
    problems = []
    entry = (ctx.sources.get(record.get("source_id") or "") or {}).get("archive") or {}
    if observed and record.get("claim_check") != "full_text":
        problems.append("not checked in the full text")
    if not record.get("page_or_table"):
        problems.append("no page or table")
    if not entry or record.get("source_file_sha256") != entry.get("sha256"):
        problems.append("no archived source file")
    if not quote:
        return [*problems, "no quotation"]
    if not names_pair(quote, record):
        problems.append("the quotation does not name this butterfly and this plant")
    signed = record.get("table_locator_signed_by") or {}
    if signed.get("reader") and signed.get("date"):
        return problems
    text = ctx.archived_text(record["source_id"])
    if text is None:
        if not ctx.archive_optional:
            problems.append("archived text missing or altered")
        return problems
    for piece in quote.split(QUOTE_GAP):
        if len(plain(piece)) < 12:
            problems.append("quotation too short to check")
        elif plain(piece) not in text:
            problems.append("quotation not found in the archived text")
    return problems


def check_cached_tables(row: dict, ctx: Context) -> list[str]:
    """Rows from the Borealis caterpillar data and NHM HOSTS must match the cached source rows they cite."""
    source_id = row.get("source_id")
    if source_id not in (BOREALIS, NHM_HOSTS):
        return []
    record = ctx.ledger.get(row["id"], {})
    numbers = [str(number) for number in record.get("source_record_ids") or []]
    table = ctx.source_table(source_id)
    if table is None:
        return ["cached source table missing or altered"]
    if not numbers:
        return ["no source record number"]
    problems = []
    for number in numbers:
        found = table.get(number)
        if not found:
            problems.append(f"{number} is not in the source table")
            continue
        if source_id == BOREALIS:
            butterfly, plant = found["Herbivore.species"], found["Host.species"]
        else:
            butterfly = f"{found['Insect Genus']} {found['Insect Species']}".strip()
            plant = f"{found['Hostplant Genus']} {found['Hostplant Species']}".strip()
            region_ok = any(region in NEOTROPICAL_REGIONS for region in words(found.get("Location")))
            captive = str(found.get("Lab Rearing") or "").strip().lower() not in {"", "n", "no", "false"}
            if row["evidence_level"] == "direct":
                problems.append("NHM HOSTS cannot support Observed")
            if captive and row["evidence_level"] != "needs_check":
                problems.append(f"{number} is a laboratory rearing")
            if not region_ok and claims_coverage(row):
                problems.append(f"{number} is not from a Neotropical country")
        if butterfly != record.get("butterfly_name_verbatim") or plant != (record.get("host_plant_name_verbatim") or ""):
            problems.append(f"{number} is a different butterfly or plant")
        if INTERIM_NAME.search(butterfly) or (row["host_taxon_rank"] == "species" and INTERIM_NAME.search(plant)):
            problems.append(f"{number} uses an interim name")
    if source_id == BOREALIS and record.get("voucher_count") != len(set(numbers)):
        problems.append("voucher_count does not match the vouchers listed")
    return problems


def check_parity(row: dict, ctx: Context) -> list[str]:
    expected = CONFIDENCE.get(row["evidence_level"])
    if not expected:
        return [f"{row['evidence_level']} must not be published"]
    fields = ("confidence", "confidence_bucket", "curated_confidence")
    return [f"{name} is {row[name]}, expected {expected}" for name in fields if row.get(name) not in (None, expected)]


def check_plant_rank(row: dict, ctx: Context) -> list[str]:
    problems = []
    name, rank = row["host_taxon_name"], row["host_taxon_rank"]
    if rank == "species":
        if not SPECIES_NAME.match(name) or UNCERTAIN_WORD.search(name):
            problems.append(f"{name} is not a species name")
        elif UNCERTAIN_WORD.search(re.sub(r"\([^)]*\)", "", row.get("host_plant_name_verbatim") or "")):
            problems.append("the source did not identify the plant to species")
    elif rank == "genus" and not re.fullmatch(r"[A-Z][a-z]+", name):
        problems.append(f"{name} is not a genus name")
    elif rank not in {"genus", "family"}:
        problems.append(f"unknown rank {rank}")
    if row.get("host_id_level") != rank:
        problems.append("host_id_level differs from the rank")
    return problems


def check_plant_family(row: dict, ctx: Context) -> list[str]:
    return [] if row.get("host_plant_family") in ctx.families else [f"{row.get('host_plant_family')} is not an APG IV family"]


def check_usual_family(row: dict, ctx: Context) -> list[str]:
    if row["evidence_level"] not in COVERING_LEVELS:
        return []
    clade = next((species["clade"] for species in ctx.inventory if species["name"] == row["butterfly_taxon"]), None)
    if not clade or row.get("host_plant_family") in USUAL_FAMILIES[clade]:
        return []
    review = ctx.ledger.get(row["id"], {}).get("family_review") or {}
    return [] if review.get("reviewer") and review.get("reason") else [f"{row.get('host_plant_family')} is unusual for {clade}"]


def check_internal_notes(row: dict, ctx: Context) -> list[str]:
    text = "\n".join(str(value) for name, value in row.items() if name in TEXT_FIELDS and value).lower()
    return [f"contains {phrase!r}" for phrase in INTERNAL_PHRASES if phrase.lower() in text]


def check_truncated(row: dict, ctx: Context) -> list[str]:
    return [f"{name} is cut off" for name in ("evidence_detail", "notes_for_web_app")
            if row.get(name) and not re.search(r"[.!?)\]\"'”]$", row[name].strip())]


ROW_CHECKS = {
    "positional_join_count": check_identity,
    "tombstone_violation_count": check_tombstones,
    "orphan_butterfly_count": check_butterfly,
    "citation_url_mismatch_count": check_citation,
    "unregistered_doi_count": check_dois,
    "extralimital_covering_count": check_region,
    "adult_or_nectar_count": check_adult_use,
    "captive_as_observed_count": check_captive,
    "unbacked_observed_count": check_proof,
    "cached_table_mismatch_count": check_cached_tables,
    "evidence_confidence_contradiction_count": check_parity,
    "malformed_species_rank_count": check_plant_rank,
    "unmapped_non_apg4_family_count": check_plant_family,
    "unusual_family_not_flagged_count": check_usual_family,
    "internal_dev_note_count": check_internal_notes,
    "truncated_text_count": check_truncated,
}


# --- Whole-build checks ------------------------------------------------------------------------------


def find_duplicates(rows: list[dict]) -> dict[str, list[str]]:
    groups = defaultdict(list)
    for row in rows:
        source = row.get("source_id") or row.get("source_citation")
        groups[(row["butterfly_taxon"], row["host_taxon_name"], row["host_taxon_rank"], source)].append(row["id"])
    return {row_id: [f"same butterfly, plant, rank and source as {ids[0]}"] for ids in groups.values() for row_id in ids[1:]}


def check_published_set(rows: list[dict], ctx: Context) -> dict[str, list[str]]:
    """The build holds exactly the publishable ledger records, once each."""
    seen = Counter(row["id"] for row in rows)
    expected = {i for i, r in ctx.ledger.items() if r["evidence_level"] != "exclude" and not r.get("merged_into")}
    problems = {i: ["appears more than once"] for i, count in seen.items() if count > 1}
    problems.update({i: ["ledger record missing from the build"] for i in sorted(expected - seen.keys())})
    problems.update({i: ["published but not publishable in the ledger"] for i in sorted(seen.keys() - expected)})
    return problems


def check_map_layers(manifest: dict, ctx: Context) -> dict[str, list[str]]:
    taxa = {taxon["slug"]: taxon for taxon in manifest["taxa"]}
    metadata = manifest["metadata"]
    refs = metadata.get("occurrence_refs_by_taxon") or {}
    carried_over = metadata.get("map_metadata_generated_at") == ctx.map_date
    problems: dict[str, list[str]] = {}
    for slug, count in ctx.mapped_plants.items():
        if slug in ctx.removable_plants:
            if (taxa.get(slug) or {}).get("occurrence_count"):
                problems[slug] = ["an unidentified plant still has species map points"]
        elif slug not in taxa or not taxa[slug].get("occurrence_count") or slug not in refs:
            problems[slug] = ["map layer lost"]
        elif carried_over and taxa[slug]["occurrence_count"] != count:
            problems[slug] = ["point count changed although the map files did not"]
    for slug, taxon in taxa.items():
        if taxon["rank"] == "species" and taxon.get("occurrence_count") and UNCERTAIN_WORD.search(taxon["canonical_name"]):
            problems[slug] = ["an unidentified plant still has species map points"]
    return problems


def check_known_cases(rows: list[dict], ctx: Context) -> list[str]:
    """Records that were wrong before the rebuild and must stay right."""
    by_id = {row["id"]: row for row in rows}
    for row in rows:
        for merged in row.get("merged_record_ids") or []:
            by_id.setdefault(merged, row)
    expected = {
        "assoc_0579": {"source_id": BECCALONI, "butterfly_taxon": "Mechanitis polymnia", "host_taxon_name": "Solanum"},
        "assoc_0589": {"source_id": "tavares_2014", "citation_for_ui": "Tavares et al. 2014",
                       "host_taxon_name": "Solanum granuloso-leprosum"},
        "assoc_0812": {"source_id": BECCALONI, "evidence_level": "literature", "butterfly_taxon": "Tithorea harmonia",
                       "host_taxon_name": "Prestonia portobellensis"},
        "assoc_0857": {"source_id": "muriel_2011", "evidence_level": "direct", "host_taxon_rank": "genus"},
        "assoc_0869": {"source_id": "ben_chehida_2026", "evidence_level": "needs_check", "record_setting": "captive"},
        "assoc_0875": {"source_id": "giraldo_uribe_2012", "doi_or_url": "https://doi.org/10.1007/s13744-012-0071-7"},
        "assoc_0876": {"source_id": "giraldo_uribe_2012", "doi_or_url": "https://doi.org/10.1007/s13744-012-0071-7"},
    }
    failures = []
    for row_id, values in expected.items():
        row = by_id.get(row_id)
        if not row:
            failures.append(f"{row_id} is missing")
            continue
        failures += [f"{row_id}: {name} is {row.get(name)!r}, expected {value!r}"
                     for name, value in values.items() if row.get(name) != value]
    if "assoc_0190" in by_id or any((row["butterfly_taxon"], row["host_taxon_name"]) ==
                                    ("Forbestra olivencia", "Solanum anceps") for row in rows):
        failures.append("assoc_0190: the refuted Forbestra olivencia on Solanum anceps record is back")
    failures += [f"{row['id']}: {row['host_taxon_name']} has species rank" for row in rows
                 if row["host_taxon_rank"] == "species" and UNCERTAIN_WORD.search(row["host_taxon_name"])]
    return failures


# --- Coverage ----------------------------------------------------------------------------------------


def claims_coverage(row: dict) -> bool:
    return row["evidence_level"] in COVERING_LEVELS and row["host_taxon_rank"] in {"species", "genus"}


def display_name(name: str, ctx: Context) -> str:
    return next((alias["display_name"] for alias in ctx.aliases if alias["name"] == name), name)


def coverage(rows: Iterable[dict], ctx: Context) -> dict[str, Any]:
    """Covered species per group. Two names for one species count once."""
    species = {entry["name"]: entry for entry in ctx.inventory if entry["eligible_neotropical"]}
    ranks, observed = defaultdict(set), set()
    for row in rows:
        name = display_name(row["butterfly_taxon"], ctx)
        if claims_coverage(row) and name in species:
            ranks[name].add(row["host_taxon_rank"])
            if row["evidence_level"] == "direct":
                observed.add(name)
    clades = {}
    for clade, denominator in DENOMINATORS.items():
        covered = [name for name in ranks if species[name]["clade"] == clade]
        clades[clade] = {
            "denominator": denominator,
            "covered": len(covered),
            "species_rank_covered": sum("species" in ranks[name] for name in covered),
            "genus_only_covered": sum("species" not in ranks[name] for name in covered),
            "observed_species_count": sum(name in observed for name in covered),
            "sdm_covered": sum(species[name]["has_sdm"] for name in covered),
        }
    return {
        "score": round(sum(0.25 * clade["covered"] / clade["denominator"] for clade in clades.values()), 6),
        "clades": clades,
        "covered_species_total": len(ranks),
        "observed_species_count": len(observed),
        "sdm_covered_332": sum(species[name]["has_sdm"] for name in ranks),
    }


def compare_with_baseline(rows: list[dict], baseline: list[dict], ctx: Context) -> dict[str, Any]:
    fields = ("butterfly_taxon", "host_taxon_name", "host_taxon_rank", "evidence_level", "confidence", "doi_or_url",
              "citation_for_ui", "evidence_detail", "notes_for_web_app")
    old, new = {row["id"]: row for row in baseline}, {row["id"]: row for row in rows}
    merged = {i for row in rows for i in row.get("merged_record_ids") or []}
    stones = {stone["record_id"] for stone in ctx.tombstones}
    shared = old.keys() & new.keys()
    return {
        "added_rows": len(new.keys() - old.keys()),
        "modified_rows": sum(any(old[i].get(name) != new[i].get(name) for name in fields) for i in shared),
        "dropped_rows": len(old.keys() - new.keys()),
        "dropped_by_reason": {
            "merged_repeat_of_same_source": len((old.keys() - new.keys()) & merged),
            "tombstoned": len((old.keys() - new.keys()) & stones),
            "other": sorted((old.keys() - new.keys()) - merged - stones),
        },
        "evidence_level_changes": dict(sorted(Counter(
            f"{old[i]['evidence_level']} -> {new[i]['evidence_level']}" for i in shared
            if old[i]["evidence_level"] != new[i]["evidence_level"]).items())),
    }


def verify(rows: list[dict], manifest: dict | None, ctx: Context, *, ablate: Iterable[str] = (),
           baseline: list[dict] | None = None) -> dict[str, Any]:
    failures: dict[str, dict[str, list[str]]] = {name: {} for name in ROW_CHECKS}
    for row in rows:
        for name, check in ROW_CHECKS.items():
            problems = check(row, ctx)
            if problems:
                failures[name][row["id"]] = problems
    failures["exact_duplicate_source_row_count"] = find_duplicates(rows)
    failed_rows = {row_id for found in failures.values() for row_id in found}
    failures["published_set_mismatch_count"] = check_published_set(rows, ctx)
    failures["lost_map_layer_count"] = check_map_layers(manifest, ctx) if manifest else {}
    known = check_known_cases(rows, ctx) if ctx.regressions else []
    failures["known_case_failure_count"] = {text.split(":")[0]: [text] for text in known}

    clean = [row for row in rows if row["id"] not in failed_rows]
    result = coverage(clean, ctx)
    guardrails = {name: len(found) for name, found in failures.items()}
    receipt = {
        "verified_3tribe_coverage_score": result.pop("score"),
        "passed": not any(guardrails.values()),
        "guardrail_failures_total": sum(guardrails.values()),
        "guardrails": guardrails,
        "examples": {name: dict(list(found.items())[:5]) for name, found in failures.items() if found},
        **result,
        "label_only_score": coverage(rows, ctx)["score"],
        "rows": len(rows),
        "rows_passing_every_check": len(clean),
        "rows_by_evidence_level": dict(sorted(Counter(row["evidence_level"] for row in rows).items())),
        "distinct_bf_host_species_pairs": len({(display_name(row["butterfly_taxon"], ctx), row["host_taxon_name"])
                                               for row in clean if row["host_taxon_rank"] == "species" and claims_coverage(row)}),
        "source_counts_by_id": dict(Counter(row.get("source_id") or "none" for row in rows).most_common()),
        "claim_check_counts": dict(Counter(row.get("claim_check") or "none" for row in rows).most_common()),
        "tombstoned_rows": len(ctx.tombstones),
        "archive_checked": any(text is not None for text in ctx._texts.values()),
        "dist_bytes": None,
    }
    if baseline is not None:
        receipt.update(compare_with_baseline(rows, baseline, ctx))
    ablate = set(ablate)
    if ablate:
        unknown = ablate - ctx.sources.keys()
        if unknown:
            raise SystemExit(f"Unknown source: {', '.join(sorted(unknown))}")
        without = coverage([row for row in clean if row["source_id"] not in ablate], ctx)
        receipt["ablation"] = {
            "removed_sources": sorted(ablate),
            "score_without": without["score"],
            "score_contribution": round(receipt["verified_3tribe_coverage_score"] - without["score"], 6),
            "species_lost": result["covered_species_total"] - without["covered_species_total"],
            "clades": without["clades"],
        }
    return receipt


def default_archive() -> Path | None:
    path = Path(os.environ.get("HOST_PLANT_ARCHIVE") or HERE / "sources" / "archive")
    return path if path.is_dir() else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--staging-dir", type=Path, required=True, help="Folder with the three built metadata files.")
    parser.add_argument("--json-out", type=Path, help="Write the full receipt here.")
    parser.add_argument("--print-score", action="store_true", help="Print only the score on standard output.")
    parser.add_argument("--ablate-sources", default="", help="Comma-separated source IDs to leave out of the coverage count.")
    parser.add_argument("--baseline", type=Path, default=LIVE_ASSOCIATIONS, help="Earlier associations file to compare with.")
    parser.add_argument("--archive-dir", type=Path, default=default_archive())
    parser.add_argument("--archive-optional", action="store_true",
                        help="Accept a missing archive, for machines without the papers. The receipt says so.")
    args = parser.parse_args(argv)
    ctx = Context.load(archive_dir=args.archive_dir, archive_optional=args.archive_optional)
    rows = load_json(args.staging_dir / "host_plant_associations.json")["associations"]
    manifest = load_json(args.staging_dir / "host_plant_layers_manifest.json")
    baseline = load_json(args.baseline)["associations"] if args.baseline.exists() else None
    receipt = verify(rows, manifest, ctx, baseline=baseline,
                     ablate=[name.strip() for name in args.ablate_sources.split(",") if name.strip()])
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(receipt, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    report = sys.stderr if args.print_score else sys.stdout
    for name, count in receipt["guardrails"].items():
        if count:
            print(f"FAIL {name}: {count}", file=report)
    print("All guardrails at zero." if receipt["passed"] else "Guardrails failed.", file=report)
    for clade, values in receipt["clades"].items():
        print(f"{clade}: {values['covered']} of {values['denominator']} covered", file=report)
    if args.print_score:
        print(f"{receipt['verified_3tribe_coverage_score']:.6f}")
    return 0 if receipt["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
