#!/usr/bin/env python3
"""Freeze the butterfly species list used as the host-plant coverage denominator.

Reads prep-time curated canonical species directly from the atlas occurrence chunks
plus the Meier Group and Doré map files, keeping valid described species under a
plain "Genus epithet" name in Ithomiini, Heliconiini (including Argynnini) and
Haeterini. The result is committed; re-run only to check that it still reproduces:

    python3 scripts/host_plants/build_frozen_inventory.py --check
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.taxonomy.resolver import TaxonomyResolver

DATA = PROJECT_ROOT / "public" / "data"
TAXONOMY_DIR = PROJECT_ROOT / "data" / "taxonomy"
OUTPUT = PROJECT_ROOT / "scripts" / "host_plants" / "inventory_633_frozen.json"
TRIBES = ("Ithomiini", "Heliconiini", "Haeterini")
ARGYNNINI_GENERA = {"Argynnis", "Euptoieta", "Issoria", "Speyeria", "Yramea"}
BINOMIAL = re.compile(r"^[A-Z][a-z]+ [a-z]+(?:-[a-z]+)?$")
EXCLUDED_TAXON_STATUSES = frozenset(
    {
        "provisional",
        "undescribed_morphospecies",
        "unresolved_genus_placeholder",
        "hybrid",
        "geographic_outlier",
        "higher_rank_or_unidentified",
    }
)
EXTRALIMITAL = {
    "Argynnis aphrodite": "Nearctic species; one 1950s museum record.",
    "Argynnis egleis": "Nearctic species; one 1950s museum record.",
}
EXPECTED = {"Ithomiini": 368, "Heliconiini_ss": 74, "Argynnini": 16, "Haeterini": 27}
EXPECTED_SDM = {"Ithomiini": 231, "Heliconiini_ss": 63, "Argynnini": 7, "Haeterini": 24}


def normalize_name(name) -> str:
    return " ".join(str(name or "").split())


def displayed_name(record: dict) -> str:
    """Return the prep-time curated canonical binomial directly from a map record."""
    if (record.get("taxon_status") or "").strip() in EXCLUDED_TAXON_STATUSES:
        return ""
    return normalize_name(record.get("scientific_name"))


def clade_of(name: str, tribe: str) -> str:
    if tribe != "Heliconiini":
        return tribe
    return "Argynnini" if name.split()[0] in ARGYNNINI_GENERA else "Heliconiini_ss"


def species_sha256(species: list[dict]) -> str:
    canonical = json.dumps(species, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def build() -> dict:
    resolver = TaxonomyResolver(TAXONOMY_DIR)
    manifest = json.loads((DATA / "data_manifest.json").read_text(encoding="utf-8"))
    paths = [chunk["path"] for chunk in manifest["chunks"]] + ["map_points_sanger.json", "map_points_dore.json"]
    counts: Counter = Counter()
    for path in paths:
        records = json.loads((DATA / path).read_text(encoding="utf-8"))
        # The Doré layer is built locally and not committed: an old copy holds names from before the curation.
        if path == "map_points_dore.json" and not all("taxon_status" in record for record in records):
            raise SystemExit(f"{path} predates the current taxonomy, so it cannot be compared. "
                             "Rebuild it: python scripts/process_data.py --build-dore-layer")
        for record in records:
            if record.get("tribe") in TRIBES:
                name = displayed_name(record)
                # "nsp" marks an undescribed species, not an epithet.
                if BINOMIAL.match(name) and name.split()[1] != "nsp":
                    counts[(name, record["tribe"])] += 1

    sdm = set()
    for entry in json.loads((DATA / "sdm" / "sdm_metadata.json").read_text(encoding="utf-8"))["species"]:
        res = resolver.resolve(entry["species"])
        sdm.add(res.scientific_name if res.changed else normalize_name(entry["species"]))

    species = [
        {
            "name": name,
            "tribe": tribe,
            "clade": clade_of(name, tribe),
            "genus": name.split()[0],
            "map_records": count,
            "has_sdm": name in sdm,
            "eligible_neotropical": name not in EXTRALIMITAL,
            **({"ineligible_reason": EXTRALIMITAL[name]} if name in EXTRALIMITAL else {}),
        }
        for (name, tribe), count in sorted(counts.items())
    ]
    by_clade = Counter(entry["clade"] for entry in species)
    sdm_by_clade = Counter(entry["clade"] for entry in species if entry["has_sdm"])
    if dict(by_clade) != EXPECTED or dict(sdm_by_clade) != EXPECTED_SDM or len({s["name"] for s in species}) != len(species):
        raise SystemExit(f"Inventory changed: {dict(by_clade)} / SDM {dict(sdm_by_clade)}")
    return {
        "metadata": {
            "description": "Frozen list of the 485 valid described butterfly species in Ithomiini, Heliconiini (incl. Argynnini), and Haeterini.",
            "frozen_on": "2026-12-23",
            "method": "Prep-time curated canonical species read directly from occurrence chunks plus the Meier Group and Dore map files; "
                      "provisional/undescribed morphospecies, genus placeholders, hybrids, and Old World geographic outliers excluded.",
            "counts_by_clade": EXPECTED,
            "eligible_by_clade": dict(Counter(s["clade"] for s in species if s["eligible_neotropical"])),
            "sdm_by_clade": EXPECTED_SDM,
            "species_sha256": species_sha256(species),
        },
        "species": species,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Compare with the committed file instead of writing it.")
    args = parser.parse_args()
    document = build()
    if args.check:
        same = json.loads(OUTPUT.read_text(encoding="utf-8")) == document
        print("Inventory reproduces." if same else "Inventory no longer matches the map data.")
        return 0 if same else 1
    OUTPUT.write_text(json.dumps(document, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(document["metadata"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
