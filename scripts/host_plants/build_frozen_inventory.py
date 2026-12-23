#!/usr/bin/env python3
"""Freeze the butterfly species list used as the host-plant coverage denominator.

Replays the app's own renaming rules (src/utils/nameCorrections.js) over every map record and keeps
the species the app displays under a plain "Genus epithet" name in Ithomiini, Heliconiini (including
Argynnini) and Haeterini. The result is committed; re-run only to check that it still reproduces:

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
DATA = PROJECT_ROOT / "public" / "data"
OUTPUT = PROJECT_ROOT / "scripts" / "host_plants" / "inventory_633_frozen.json"
TRIBES = ("Ithomiini", "Heliconiini", "Haeterini")
ARGYNNINI_GENERA = {"Argynnis", "Euptoieta", "Issoria", "Speyeria", "Yramea"}
BINOMIAL = re.compile(r"^[A-Z][a-z]+ [a-z]+(?:-[a-z]+)?$")
EXTRALIMITAL = {
    "Argynnis paphia": "Palearctic species; one misplaced map record.",
    "Issoria hanningtoni": "Afrotropical species; one misplaced map record.",
    "Speyeria aphrodite": "Nearctic species; one 1950s museum record.",
    "Speyeria egleis": "Nearctic species; one 1950s museum record.",
}
EXPECTED = {"Ithomiini": 503, "Heliconiini_ss": 79, "Argynnini": 18, "Haeterini": 33}
EXPECTED_SDM = {"Ithomiini": 237, "Heliconiini_ss": 64, "Argynnini": 7, "Haeterini": 24}


def normalize_name(name) -> str:
    return " ".join(str(name or "").split())


def correction_index(corrections: list[dict]) -> dict[str, str]:
    index = {}
    for entry in corrections:
        old, new = normalize_name(entry.get("old_name")), normalize_name(entry.get("current_name"))
        if old and new and old != new:
            index[old] = new
    return index


def displayed_name(record: dict, index: dict[str, str]) -> str:
    """Python twin of recordedName + applyNameCorrection in nameCorrections.js."""
    name = normalize_name(record.get("scientific_name"))
    if not name:
        return ""
    subspecies = normalize_name(record.get("subspecies"))
    recorded = f"{name} {subspecies}" if subspecies and subspecies not in {"Unknown", "NA", name} else name
    current = index.get(recorded)
    return " ".join(current.split()[:2]) if current else name


def clade_of(name: str, tribe: str) -> str:
    if tribe != "Heliconiini":
        return tribe
    return "Argynnini" if name.split()[0] in ARGYNNINI_GENERA else "Heliconiini_ss"


def species_sha256(species: list[dict]) -> str:
    canonical = json.dumps(species, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def build() -> dict:
    index = correction_index(json.loads((DATA / "taxonomy_name_corrections.json").read_text())["corrections"])
    manifest = json.loads((DATA / "data_manifest.json").read_text())
    paths = [chunk["path"] for chunk in manifest["chunks"]] + ["map_points_sanger.json", "map_points_dore.json"]
    counts: Counter = Counter()
    for path in paths:
        for record in json.loads((DATA / path).read_text()):
            if record.get("tribe") in TRIBES:
                name = displayed_name(record, index)
                # "nsp" marks an undescribed species, not an epithet.
                if BINOMIAL.match(name) and name.split()[1] != "nsp":
                    counts[(name, record["tribe"])] += 1
    sdm = {
        " ".join(index.get(entry["species"], entry["species"]).split()[:2])
        for entry in json.loads((DATA / "sdm" / "sdm_metadata.json").read_text())["species"]
    }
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
            "description": "Frozen list of the 633 butterfly species the app displays under a plain binomial name.",
            "frozen_on": "2026-12-23",
            "method": "App renaming rules replayed over 19 occurrence chunks plus the Sanger and Dore map files; "
                      "undescribed 'nsp' names, 'sp.' placeholders and geographic splits removed.",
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
        same = json.loads(OUTPUT.read_text()) == document
        print("Inventory reproduces." if same else "Inventory no longer matches the map data.")
        return 0 if same else 1
    OUTPUT.write_text(json.dumps(document, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(document["metadata"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
