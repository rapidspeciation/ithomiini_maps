#!/usr/bin/env python3
"""
Assign the Pérochon et al. (2025) mimicry rings to the published Heliconiini records.

Applies the same assignment as the full pipeline (`scripts/curation/output.py`) to the
already curated files, without a GBIF or Google Sheets refresh:
  - public/data/occurrences/heliconiini_*.json (re-split at the 20 MB chunk limit)
  - Heliconiini rows of public/data/map_points_sanger.json
  - public/data/map_points_images.json (one photo per ring or species without a Sanger photo)
  - public/data/data_manifest.json (chunk sizes, `ring_tribes` and `ring_counts`)
  - `ring_counts` in public/data/mimicry_representatives.json (used without the manifest)

Only the mimicry fields change. Records of other tribes keep their exact bytes, and a
second run changes nothing.

Usage:
  python scripts/apply_perochon_mimicry.py
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from scripts import process_data as pipeline
from scripts.curation import output
from scripts.spatial_qc import DORE_SOURCE, SANGER_SOURCE

TRIBE = "Heliconiini"
CATALOG_FILE = output.OUTPUT_DIR / "mimicry_representatives.json"
UNASSIGNED = {
    "mimicry_ring": "Unknown",
    "mimicry_assignment_level": "unassigned",
    "mimicry_assignment_confidence": "unknown",
    "mimicry_source_taxon": None,
}


def assign_rings(rows):
    """Recompute the mimicry fields of every Heliconiini row in place."""
    for row in rows:
        if row.get("tribe") != TRIBE:
            continue
        row.update(UNASSIGNED)
        row.pop("mimicry_ring_male", None)
        row.pop("mimicry_ring_female", None)
        pipeline.assign_post_curation_mimicry(row)


def ring_tribe_counts(ring_tribes):
    counts = Counter("+".join(tribes) for tribes in ring_tribes.values())
    return {"total": len(ring_tribes), **dict(sorted(counts.items()))}


def _dump(rows):
    return json.dumps(rows, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


def _refresh_image_supplement(source_groups):
    """Regenerate the supplement, keeping the published order of the records already in it."""
    path = output.IMAGE_SUPPLEMENT_FILE
    order = {row["id"]: i for i, row in enumerate(json.loads(path.read_bytes()))}
    output._write_image_supplement(
        [row for rows in source_groups.values() for row in rows], source_groups
    )
    rows = json.loads(path.read_bytes())
    rows.sort(key=lambda row: order.get(row["id"], len(order)))
    path.write_bytes(_dump(rows))


def main():
    data = output.OUTPUT_DIR
    manifest = json.loads(output.MANIFEST_FILE.read_bytes())
    pipeline.build_mimicry_lookup(pipeline.load_mimicry_classification_df())
    pipeline.merge_perochon_mimicry_lookup()

    source_groups, chunks = {}, []
    for source, info in manifest["sources"].items():
        rows = source_groups[source] = []
        if "file" in info:
            rows.extend(json.loads((data / info["file"]).read_bytes()))
            if source == SANGER_SOURCE:
                assign_rings(rows)
                (data / info["file"]).write_bytes(_dump(rows))
            continue
        old_chunks = [chunk for chunk in manifest["chunks"] if chunk["source"] == source]
        new_chunks = []
        for tribe in manifest["tribes"]:
            tribe_chunks = [chunk for chunk in old_chunks if chunk["tribe"] == tribe]
            tribe_rows = [
                row for chunk in tribe_chunks
                for row in json.loads((data / chunk["path"]).read_bytes())
            ]
            if tribe == TRIBE and tribe_rows:
                assign_rings(tribe_rows)
                stem = tribe_chunks[0]["id"].removeprefix(f"{tribe.lower()}_").rsplit("_", 1)[0]
                written = list(output.write_chunks(tribe_rows, stem, tribe, source))
                for path in {c["path"] for c in tribe_chunks} - {c["path"] for c in written}:
                    (data / path).unlink()
                tribe_chunks = written
            new_chunks.extend(tribe_chunks)
            rows.extend(tribe_rows)
        info["chunks"] = [chunk["id"] for chunk in new_chunks]
        chunks.extend(new_chunks)

    if DORE_SOURCE not in source_groups:
        raise RuntimeError("Missing Doré layer in the manifest")
    _refresh_image_supplement(source_groups)

    manifest["chunks"] = chunks
    ring_tribes = pipeline.ring_tribes()
    ring_counts = output.ring_record_counts(source_groups, ring_tribes)
    # Same key order as output._write_manifest: the ring tables follow taxa.
    tail = {key: manifest.pop(key) for key in ("image_supplement", "generated_at")}
    manifest.update(ring_tribes=ring_tribes, ring_counts=ring_counts, **tail)
    output.MANIFEST_FILE.write_text(json.dumps(manifest, indent=2) + "\n")
    catalog = json.loads(CATALOG_FILE.read_bytes())
    CATALOG_FILE.write_bytes(_dump({**catalog, "ring_counts": ring_counts}))

    heliconiini = [
        row for rows in source_groups.values() for row in rows if row.get("tribe") == TRIBE
    ]
    assigned = sum(row["mimicry_ring"] != "Unknown" for row in heliconiini)
    print(json.dumps({
        "heliconiini_records": len(heliconiini),
        "heliconiini_with_ring": assigned,
        "ring_tribe_counts": ring_tribe_counts(ring_tribes),
    }, indent=2))


if __name__ == "__main__":
    main()
