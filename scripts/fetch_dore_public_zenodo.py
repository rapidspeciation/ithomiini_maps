#!/usr/bin/env python3
"""
Public Zenodo loader for Doré et al. (2021, 2022) & Willmott et al. (2021) data.

Replaces local git/Zenodo redistribution of `Dore_Ithomiini_records.xlsx` and
`public/data/map_points_dore.json` with fail-closed, on-demand downloads from
the open CC-BY-4.0 Zenodo archives:
  - Grid-cell occurrences (19,271 species-level 0.25-deg rows):
      Willmott et al. (2021) — https://doi.org/10.5281/zenodo.5777452
  - Subspecies mimicry classification (1,511 subspecies rows + 44 type-specimen plates):
      Doré et al. (2021) — https://doi.org/10.5281/zenodo.5777463

Both ZIP archives AND their extracted Excel workbooks are verified fail-closed
against pinned byte lengths and cryptographic digests (MD5 + SHA-256 for ZIPs,
SHA-256 for extracted workbooks). Downloads use bounded retries with backoff,
and a corrupt cached ZIP is self-healed by one clean re-download (never under
`--verify-only`).

Usage:
  python scripts/fetch_dore_public_zenodo.py [--out-dir .cache/dore_public] [--verify-only]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import zipfile
from pathlib import Path

import requests

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CACHE_DIR = PROJECT_ROOT / ".cache" / "dore_public"

MAX_DOWNLOAD_RETRIES = 4
RETRY_BACKOFF_SECONDS = 2.0
RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}

ZENODO_SOURCES = {
    "grid_cell_records": {
        "doi": "10.5281/zenodo.5777452",
        "concept_doi": "10.5281/zenodo.4696055",
        "license": "CC-BY-4.0",
        "url": "https://zenodo.org/api/records/5777452/files/Ithomiini_grid_cell_records.zip/content",
        "zip_name": "Ithomiini_grid_cell_records.zip",
        "expected_bytes": 573731,
        "expected_md5": "54a8a6f3b2814ad5e9e00ac1abf5da70",
        "expected_sha256": "44bc3c5f9d80f6062fc88646b1bfc31da6fe4492518220adaeeadd5873ef39c9",
        "xlsx_member": "Ithomiini_grid_cell_records.xlsx",
        "expected_xlsx_bytes": 758984,
        "expected_xlsx_sha256": "877159df57a0697a7c42f5d0079c8fdc2222291ab0347797a2839d5d1e1090a3",
        "expected_sheet": "Ithomiini records",
        "has_subspecies_column": False,
        "citation": (
            "Willmott et al. (2021) / Doré et al. (2022), Diversity and Distributions "
            "28(12):2912-2930, https://doi.org/10.5281/zenodo.5777452"
        ),
    },
    "mimicry_classification": {
        "doi": "10.5281/zenodo.5777463",
        "concept_doi": "10.5281/zenodo.5497876",
        "license": "CC-BY-4.0",
        "url": "https://zenodo.org/api/records/5777463/files/Mimicry_Classification_Archive.zip/content",
        "zip_name": "Mimicry_Classification_Archive.zip",
        "expected_bytes": 6228180,
        "expected_md5": "a4d7d094a3f1e7969c3e7ae4102fead8",
        "expected_sha256": "d2ed4c6c00bd9ff04ed9d672c220230856379d5bffbeb72978b8e3ce8a7536cf",
        "xlsx_member": "Ithomiini_mimicry_classification.xlsx",
        "expected_xlsx_bytes": 82457,
        "expected_xlsx_sha256": "05e84a255869b6cbfdbc8f8df331b6965f3774357e9905639a0a0919865daa63",
        "expected_sheet": "Ithomiini Subspecies Taxonomy",
        "has_subspecies_column": True,
        "citation": (
            "Doré et al. (2021), Ithomiini mimicry classification, Zenodo, "
            "https://doi.org/10.5281/zenodo.5777463"
        ),
    },
}


def compute_digests(path: Path) -> tuple[int, str, str]:
    h_md5 = hashlib.md5()
    h_sha256 = hashlib.sha256()
    total = 0
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            total += len(chunk)
            h_md5.update(chunk)
            h_sha256.update(chunk)
    return total, h_md5.hexdigest(), h_sha256.hexdigest()


def verify_zip(zip_path: Path, spec: dict) -> tuple[int, str, str]:
    if not zip_path.exists():
        raise FileNotFoundError(f"Missing expected Zenodo archive: {zip_path}")
    size, md5_hex, sha256_hex = compute_digests(zip_path)
    if size != spec["expected_bytes"]:
        raise ValueError(f"{zip_path.name}: size mismatch ({size} != {spec['expected_bytes']})")
    if md5_hex != spec["expected_md5"]:
        raise ValueError(f"{zip_path.name}: MD5 mismatch ({md5_hex} != {spec['expected_md5']})")
    if sha256_hex != spec["expected_sha256"]:
        raise ValueError(
            f"{zip_path.name}: SHA-256 mismatch ({sha256_hex} != {spec['expected_sha256']})"
        )
    return size, md5_hex, sha256_hex


def verify_extracted_xlsx(xlsx_path: Path, spec: dict) -> tuple[int, str]:
    if not xlsx_path.exists():
        raise FileNotFoundError(f"Missing extracted Zenodo workbook: {xlsx_path}")
    size, _, sha256_hex = compute_digests(xlsx_path)
    if size != spec["expected_xlsx_bytes"]:
        raise ValueError(
            f"{xlsx_path.name}: size mismatch ({size} != {spec['expected_xlsx_bytes']})"
        )
    if sha256_hex != spec["expected_xlsx_sha256"]:
        raise ValueError(
            f"{xlsx_path.name}: SHA-256 mismatch ({sha256_hex} != {spec['expected_xlsx_sha256']})"
        )
    return size, sha256_hex


def _download_with_retries(url: str, max_retries: int = MAX_DOWNLOAD_RETRIES) -> bytes:
    last_error: Exception | None = None
    for attempt in range(1, max_retries + 1):
        try:
            response = requests.get(url, timeout=60)
            if response.status_code in RETRYABLE_STATUS_CODES:
                last_error = requests.HTTPError(
                    f"HTTP {response.status_code} from {url}", response=response
                )
                if attempt < max_retries:
                    time.sleep(RETRY_BACKOFF_SECONDS * (2 ** (attempt - 1)))
                    continue
                raise last_error
            response.raise_for_status()
            return response.content
        except requests.RequestException as exc:
            last_error = exc
            if attempt < max_retries:
                time.sleep(RETRY_BACKOFF_SECONDS * (2 ** (attempt - 1)))
                continue
            raise
    assert last_error is not None
    raise last_error


def _download_and_install_zip(zip_path: Path, spec: dict) -> tuple[int, str, str]:
    payload = _download_with_retries(spec["url"])
    tmp_path = zip_path.with_suffix(".zip.tmp")
    tmp_path.write_bytes(payload)
    try:
        digests = verify_zip(tmp_path, spec)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    tmp_path.replace(zip_path)
    return digests


def _extract_xlsx_atomically(zip_path: Path, xlsx_path: Path, spec: dict) -> tuple[int, str]:
    xlsx_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_xlsx = xlsx_path.with_suffix(".xlsx.tmp")
    try:
        with zipfile.ZipFile(zip_path) as zf:
            if spec["xlsx_member"] not in zf.namelist():
                raise FileNotFoundError(
                    f"Expected member {spec['xlsx_member']} missing from {zip_path.name}"
                )
            with zf.open(spec["xlsx_member"]) as src, tmp_xlsx.open("wb") as dst:
                for chunk in iter(lambda: src.read(65536), b""):
                    dst.write(chunk)
        digests = verify_extracted_xlsx(tmp_xlsx, spec)
    except Exception:
        tmp_xlsx.unlink(missing_ok=True)
        raise
    tmp_xlsx.replace(xlsx_path)
    return digests


def resolve_cache_dir(cache_dir: Path | str | None = None) -> Path:
    if cache_dir is not None:
        return Path(cache_dir)
    env_dir = os.environ.get("DORE_PUBLIC_CACHE_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    return DEFAULT_CACHE_DIR


def fetch_and_extract(
    out_dir: Path | str | None = None,
    verify_only: bool = False,
    sources: dict | None = None,
) -> dict:
    """Fetch and verify every pinned archive (`sources` defaults to the Doré/Willmott pair)."""
    out_path = resolve_cache_dir(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    receipt = {}
    for key, spec in (ZENODO_SOURCES if sources is None else sources).items():
        zip_path = out_path / spec["zip_name"]
        extract_dir = out_path / key
        xlsx_path = extract_dir / spec["xlsx_member"]

        if verify_only:
            size, md5_hex, sha256_hex = verify_zip(zip_path, spec)
            if xlsx_path.exists():
                xlsx_bytes, xlsx_sha256 = verify_extracted_xlsx(xlsx_path, spec)
            else:
                with zipfile.ZipFile(zip_path) as zf:
                    if spec["xlsx_member"] not in zf.namelist():
                        raise FileNotFoundError(
                            f"Expected member {spec['xlsx_member']} missing from {zip_path.name}"
                        )
                    member_bytes = zf.read(spec["xlsx_member"])
                xlsx_bytes = len(member_bytes)
                xlsx_sha256 = hashlib.sha256(member_bytes).hexdigest()
                if xlsx_bytes != spec["expected_xlsx_bytes"] or xlsx_sha256 != spec["expected_xlsx_sha256"]:
                    raise ValueError(f"{spec['xlsx_member']}: archive member digest mismatch")
        else:
            if zip_path.exists():
                try:
                    size, md5_hex, sha256_hex = verify_zip(zip_path, spec)
                except ValueError:
                    # Self-heal a corrupt cached ZIP once via clean re-download; fail closed if still invalid
                    zip_path.unlink(missing_ok=True)
                    size, md5_hex, sha256_hex = _download_and_install_zip(zip_path, spec)
            else:
                size, md5_hex, sha256_hex = _download_and_install_zip(zip_path, spec)

            # Verify extracted workbook or atomically re-extract from the SHA-256-verified ZIP
            need_extract = True
            if xlsx_path.exists():
                try:
                    xlsx_bytes, xlsx_sha256 = verify_extracted_xlsx(xlsx_path, spec)
                    need_extract = False
                except ValueError:
                    need_extract = True
            if need_extract:
                xlsx_bytes, xlsx_sha256 = _extract_xlsx_atomically(zip_path, xlsx_path, spec)

        receipt[key] = {
            "doi": spec["doi"],
            "concept_doi": spec["concept_doi"],
            "license": spec["license"],
            "url": spec["url"],
            "has_subspecies_column": spec["has_subspecies_column"],
            "zip_verified": True,
            "zip_bytes": size,
            "zip_md5": md5_hex,
            "zip_sha256": sha256_hex,
            "xlsx_path": str(xlsx_path),
            "xlsx_extracted": xlsx_path.exists(),
            "xlsx_verified": True,
            "xlsx_bytes": xlsx_bytes,
            "xlsx_sha256": xlsx_sha256,
            "expected_sheet": spec["expected_sheet"],
        }
    return receipt


def ensure_dore_public_data(
    cache_dir: Path | str | None = None,
    verify_only: bool = False,
) -> dict[str, Path]:
    """Ensure verified CC-BY-4.0 Doré Zenodo Excel files exist locally and return their paths."""
    receipt = fetch_and_extract(cache_dir, verify_only=verify_only)
    return {
        "grid_xlsx": Path(receipt["grid_cell_records"]["xlsx_path"]),
        "mimicry_xlsx": Path(receipt["mimicry_classification"]["xlsx_path"]),
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Fetch & verify public CC-BY-4.0 Doré et al. Zenodo datasets on demand."
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=None,
        help="Local cache directory (gitignored; defaults to .cache/dore_public)",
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
