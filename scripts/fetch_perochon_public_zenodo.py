#!/usr/bin/env python3
"""
Public Zenodo loader for the Pérochon et al. (2025) Heliconiini mimicry classification.

Downloads the open CC-BY-4.0 archive on demand (never committed to git):
  - 441 Heliconiini *s.s.* taxa assigned to 38 phenotypic groups, 11 of them shared
    with the Ithomiini rings of Doré et al. (2021):
      https://doi.org/10.5281/zenodo.17236958

Verification, retries, atomic writes and self-healing are the ones of
`fetch_dore_public_zenodo.py`: the ZIP and its extracted workbook must match the
pinned byte lengths and digests, and a corrupt cached ZIP is re-downloaded once
(never under `--verify-only`).

Usage:
  python scripts/fetch_perochon_public_zenodo.py [--out-dir .cache/perochon_public] [--verify-only]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts import fetch_dore_public_zenodo as zenodo

DEFAULT_CACHE_DIR = PROJECT_ROOT / ".cache" / "perochon_public"
EXPECTED_PEROCHON_TAXA = 441

ZENODO_SOURCES = {
    "heliconiini_classification": {
        "doi": "10.5281/zenodo.17236958",
        "concept_doi": "10.5281/zenodo.10903197",
        "license": "CC-BY-4.0",
        "url": (
            "https://zenodo.org/api/records/17236958/files/"
            "Heliconiini_Phenotypic_Classification.zip/content"
        ),
        "zip_name": "Heliconiini_Phenotypic_Classification.zip",
        "expected_bytes": 13427887,
        "expected_md5": "a728a70a95176fb02adb115e21f4dffd",
        "expected_sha256": "185edf5df9ca999db98be6358c6e9ba5b9e1a4b79834b60584c4acf69609e78e",
        "xlsx_member": "Heliconiini_phenotypic_classification.xlsx",
        "expected_xlsx_bytes": 44285,
        "expected_xlsx_sha256": "f8c2ef8fec26773255c1488e164fc1c80e9690dfab771f36cc42c71b109aa606",
        "expected_sheet": "Heliconiini ssp classif",
        "has_subspecies_column": False,
        "citation": (
            "Pérochon et al. (2025), Heliconiini phenotypic classification, Zenodo, "
            "https://doi.org/10.5281/zenodo.17236958"
        ),
    },
}


def resolve_cache_dir(cache_dir: Path | str | None = None) -> Path:
    if cache_dir is not None:
        return Path(cache_dir)
    env_dir = os.environ.get("PEROCHON_PUBLIC_CACHE_DIR", "").strip()
    return Path(env_dir) if env_dir else DEFAULT_CACHE_DIR


def fetch_and_extract(out_dir: Path | str | None = None, verify_only: bool = False) -> dict:
    return zenodo.fetch_and_extract(
        resolve_cache_dir(out_dir), verify_only=verify_only, sources=ZENODO_SOURCES
    )


def ensure_perochon_public_data(
    cache_dir: Path | str | None = None, verify_only: bool = False
) -> Path:
    """Ensure the verified Pérochon workbook exists locally and return its path."""
    receipt = fetch_and_extract(cache_dir, verify_only=verify_only)
    return Path(receipt["heliconiini_classification"]["xlsx_path"])


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Fetch & verify the public CC-BY-4.0 Pérochon et al. (2025) archive on demand."
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=None,
        help="Local cache directory (gitignored; defaults to .cache/perochon_public)",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="Fail-closed verification of cached files without downloading",
    )
    args = parser.parse_args()
    try:
        receipt = fetch_and_extract(args.out_dir, verify_only=args.verify_only)
    except Exception as exc:
        print(f"ERROR: verification failed: {exc}", file=sys.stderr)
        sys.exit(1)
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
