#!/usr/bin/env python3
"""
Download Neotropical Ithomiini, Heliconiini and Haeterini from GBIF.
Use --download-key to reproduce a published release without credentials.
Use --force to request a new DOI. --keys-only prints the exact query.
"""

import requests
import hashlib
import json
import sys
import time
import zipfile
import csv
import re
import argparse
from collections import Counter, defaultdict
from datetime import datetime
from functools import lru_cache
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from scripts.country_utils import standardize_country
from scripts.spatial_qc import compute_gbif_ids_sha256, sha256_file
from scripts.verbatim_subspecies import parse_verbatim_subspecies

# ═══════════════════════════════════════════════════════════════════
# CONFIGURATION
# ═══════════════════════════════════════════════════════════════════

PROJECT_ROOT = Path(__file__).parent.parent
CREDENTIALS_FILE = PROJECT_ROOT / "gbif_credentials.env"
OUTPUT_DIR = PROJECT_ROOT / "public" / "data"
TEMP_DIR = PROJECT_ROOT / "temp_gbif_download"

OUTPUT_FILE = OUTPUT_DIR / "gbif_occurrences.json"
CITATION_FILE = OUTPUT_DIR / "gbif_citation.json"
TAXON_KEY_VALIDATION_FILE = OUTPUT_DIR / "gbif_taxon_key_validation.json"
GBIF_QC_AUDIT_FILE = OUTPUT_DIR / "gbif_qc_audit.json"

# Polling interval for download status
POLL_INTERVAL_SECONDS = 30
MAX_POLL_ATTEMPTS = 120  # 60 minutes max wait

# iNaturalist Research-grade dataset key
INATURALIST_DATASET_KEY = "50c9509d-22c7-4a22-a47d-8c48425ef4a7"

# UNAM institution codes (major Mexican museum collections)
UNAM_INSTITUTION_CODES = {'MZFC-FC-UNAM', 'IBUNAM', 'FC-UNAM', 'FESZ-UNAM'}

# All Ithomiini genera (from Dore et al. database)
ITHOMIINI_GENERA = [
    'Aeria', 'Athesis', 'Athyrtis', 'Brevioleria', 'Callithomia', 'Ceratinia',
    'Dircenna', 'Elzunia', 'Episcada', 'Epityches', 'Eutresis', 'Forbestra',
    'Godyris', 'Greta', 'Haenschia', 'Heterosais', 'Hyalenna', 'Hyalyris',
    'Hypoleria', 'Hypomenitis', 'Hyposcada', 'Hypothyris', 'Ithomia',
    'Mcclungia', 'Mechanitis', 'Megoleria', 'Melinaea', 'Methona',
    'Napeogenes', 'Oleria', 'Ollantaya', 'Olyras', 'Pachacutia', 'Pagyris',
    'Paititia', 'Patricia', 'Placidina', 'Pseudoscada', 'Pteronymia', 'Sais',
    'Scada', 'Thyridia', 'Tithorea', 'Veladyris', 'Velamysta'
]


# ═══════════════════════════════════════════════════════════════════
# CREDENTIALS
# ═══════════════════════════════════════════════════════════════════

def load_credentials():
    """Load GBIF credentials from environment variables or env file."""
    import os

    credentials = {}
    required = ['GBIF_USERNAME', 'GBIF_PASSWORD', 'GBIF_EMAIL']

    # First try environment variables (used by GitHub Actions secrets)
    if all(os.environ.get(k) for k in required):
        for key in required:
            credentials[key] = os.environ[key]
        return credentials

    # Fall back to credentials file (local development)
    if not CREDENTIALS_FILE.exists():
        print("ERROR: No GBIF credentials found.")
        print("Set GBIF_USERNAME, GBIF_PASSWORD, GBIF_EMAIL environment variables,")
        print(f"or create {CREDENTIALS_FILE} with:")
        print("  GBIF_USERNAME=your_username")
        print("  GBIF_PASSWORD=your_password")
        print("  GBIF_EMAIL=your_email")
        sys.exit(1)

    with open(CREDENTIALS_FILE, 'r') as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                key, value = line.split('=', 1)
                credentials[key.strip()] = value.strip()

    for key in required:
        if key not in credentials:
            print(f"ERROR: Missing {key} in credentials file")
            sys.exit(1)

    return credentials


# ═══════════════════════════════════════════════════════════════════
# TAXON KEY LOOKUP
# ═══════════════════════════════════════════════════════════════════

def _validate_genus_match(genus_name, data, *, expected_family='Nymphalidae'):
    """Return (ok, reason) for a GBIF genus match response."""
    if not data or data.get('matchType') == 'NONE':
        return False, 'no_match'
    if data.get('matchType') == 'HIGHERRANK':
        return False, 'matched_higher_rank'
    if data.get('rank') != 'GENUS':
        return False, f"wrong_rank:{data.get('rank') or 'unknown'}"
    if (data.get('canonicalName') or '').lower() != genus_name.lower():
        return False, f"wrong_name:{data.get('canonicalName') or 'unknown'}"
    if data.get('order') != 'Lepidoptera':
        return False, f"wrong_order:{data.get('order') or 'unknown'}"
    if expected_family and data.get('family') != expected_family:
        return False, f"wrong_family:{data.get('family') or 'unknown'}"
    return True, 'accepted'


def get_genus_taxon_key(genus_name, *, expected_family='Nymphalidae'):
    """Look up and strictly validate the GBIF taxon key for a genus."""
    try:
        match_url = "https://api.gbif.org/v1/species/match"
        params = {
            'name': genus_name,
            'rank': 'GENUS',
            'kingdom': 'Animalia',
            'class': 'Insecta',
            'order': 'Lepidoptera',
            'family': 'Nymphalidae'
        }
        response = requests.get(match_url, params=params, timeout=30)
        response.raise_for_status()
        data = response.json()

        ok, reason = _validate_genus_match(genus_name, data, expected_family=expected_family)
        validation = {
            'query': genus_name,
            'accepted': ok,
            'reason': reason,
            'usageKey': data.get('usageKey'),
            'matchType': data.get('matchType'),
            'rank': data.get('rank'),
            'canonicalName': data.get('canonicalName'),
            'scientificName': data.get('scientificName'),
            'family': data.get('family'),
            'order': data.get('order'),
            'class': data.get('class'),
        }
        return (data.get('usageKey') if ok else None), validation
    except Exception as e:
        print(f"    Error looking up {genus_name}: {e}")
        return None, {
            'query': genus_name,
            'accepted': False,
            'reason': f"lookup_error:{e}",
        }


def validate_cached_taxon_keys(cached_genera, configured_genera):
    """Keep only taxon keys for currently configured genera."""
    configured = set(configured_genera)
    validation = []
    pruned = {}
    for genus in configured_genera:
        key = cached_genera.get(genus)
        if key:
            pruned[genus] = key
            validation.append({
                'query': genus,
                'usageKey': key,
                'accepted': True,
                'reason': 'cached_configured_genus',
            })
        else:
            validation.append({
                'query': genus,
                'accepted': False,
                'reason': 'missing_from_cache',
            })
    for genus, key in sorted(cached_genera.items()):
        if genus not in configured:
            validation.append({
                'query': genus,
                'usageKey': key,
                'accepted': False,
                'reason': 'not_in_configured_download_list',
            })
    return pruned, validation


# ═══════════════════════════════════════════════════════════════════
# DOWNLOAD API
# ═══════════════════════════════════════════════════════════════════

CHECKLIST = "7ddf754f-d193-4cc9-b351-99906754a03b"
TRIBES = {"Ithomiini": "93N4B", "Heliconiini": "93N48", "Haeterini": "93N47"}


def atlas_request():
    """Pin both filtering and output taxonomy to Catalogue of Life."""
    predicate = {
        "type": "and",
        "predicates": [
            {"type": "greaterThanOrEquals", "key": "DECIMAL_LATITUDE", "value": "-40"},
            {"type": "lessThanOrEquals", "key": "DECIMAL_LATITUDE", "value": "25"},
            {"type": "greaterThanOrEquals", "key": "DECIMAL_LONGITUDE", "value": "-120"},
            {"type": "lessThanOrEquals", "key": "DECIMAL_LONGITUDE", "value": "-30"},
            {
                "type": "in",
                "key": "TAXON_KEY",
                "checklistKey": CHECKLIST,
                "values": list(TRIBES.values())
            },
            # Quality filters
            {"type": "equals", "key": "HAS_COORDINATE", "value": "true"},
            {"type": "equals", "key": "HAS_GEOSPATIAL_ISSUE", "value": "false"},
            {"type": "equals", "key": "OCCURRENCE_STATUS", "value": "PRESENT"},
            # Exclude fossils and living specimens
            {
                "type": "not",
                "predicate": {
                    "type": "in",
                    "key": "BASIS_OF_RECORD",
                    "values": ["FOSSIL_SPECIMEN", "LIVING_SPECIMEN"]
                }
            }
        ]
    }

    return {"format": "DWCA", "checklistKey": CHECKLIST, "predicate": predicate}


def validate_atlas_request(request):
    """Reject a legacy or differently scoped DOI before fetching the archive."""
    expected = atlas_request()
    actual = {key: request.get(key) for key in expected}
    # GBIF serializes the PRESENT predicate as DETECTED in download metadata.
    if actual != expected:
        for clause in expected['predicate']['predicates']:
            if clause.get('key') == 'OCCURRENCE_STATUS':
                clause['value'] = 'DETECTED'
        if actual != expected:
            raise ValueError("Download does not match the three-tribe atlas query")


def _submission_error(text, credentials):
    """Keep GBIF validation details without echoing account data or auth headers."""
    from urllib.parse import unquote

    text = unquote(text)
    text = re.sub(r"(?i)\b(?:Basic|Bearer)\s+\S+", "[redacted]", text)
    for value in sorted(filter(None, credentials.values()), key=len, reverse=True):
        for form in (value, json.dumps(value)[1:-1], unquote(value)):
            text = re.sub(re.escape(form), "[redacted]", text, flags=re.I)
    return " ".join(text.split())[:500]


def submit_download_request(credentials):
    request_body = {
        **atlas_request(),
        "creator": credentials['GBIF_USERNAME'],
        "sendNotification": False,
    }

    url = "https://api.gbif.org/v1/occurrence/download/request"

    try:
        response = requests.post(
            url,
            json=request_body,
            auth=(credentials['GBIF_USERNAME'], credentials['GBIF_PASSWORD']),
            headers={'Content-Type': 'application/json'},
            timeout=60
        )
        response.raise_for_status()

        download_key = response.text.strip()
        print(f"Download request submitted: {download_key}")
        return download_key

    except requests.exceptions.HTTPError as e:
        print(f"ERROR: Failed to submit download request")
        print(f"Status: {e.response.status_code}")

        print("GBIF response:", _submission_error(e.response.text, credentials))
        sys.exit(1)


def wait_for_download(download_key, credentials):
    """Poll until download is ready."""
    print(f"\nWaiting for download to complete...")
    url = f"https://api.gbif.org/v1/occurrence/download/{download_key}"

    for attempt in range(MAX_POLL_ATTEMPTS):
        try:
            response = requests.get(
                url,
                auth=(credentials['GBIF_USERNAME'], credentials['GBIF_PASSWORD']),
                timeout=30
            )
            response.raise_for_status()
            data = response.json()

            status = data.get('status')

            if status == 'SUCCEEDED':
                print(f"  [{attempt+1}] Status: {status} - Download ready!", flush=True)
                return data
            elif status in ['FAILED', 'KILLED', 'CANCELLED']:
                print(f"  [{attempt+1}] Status: {status} - ERROR!", flush=True)
                sys.exit(1)
            else:
                print(f"  [{attempt+1}] Status: {status} (waiting {POLL_INTERVAL_SECONDS}s...)", flush=True)
                time.sleep(POLL_INTERVAL_SECONDS)

        except Exception as e:
            print(f"\n  Error checking status: {e}")
            time.sleep(POLL_INTERVAL_SECONDS)

    print("\nERROR: Timed out waiting for download")
    # TODO: ideally raise an exception instead of sys.exit() in a utility function
    sys.exit(1)


def download_and_extract(download_info):
    """Download and extract the ZIP file (DWCA format)."""
    download_link = download_info.get('downloadLink')
    if not download_link:
        print("ERROR: No download link in response")
        # TODO: ideally raise an exception instead of sys.exit() in a utility function
        sys.exit(1)

    print(f"\nDownloading from: {download_link}")

    # Create temp directory
    TEMP_DIR.mkdir(parents=True, exist_ok=True)
    extract_dir = TEMP_DIR / download_info['key']
    occurrence_file = extract_dir / "occurrence.txt"
    if occurrence_file.exists():
        print(f"  Reusing existing extracted download: {extract_dir}")
        return extract_dir

    zip_path = TEMP_DIR / (download_info['key'] + '.zip')

    # Download with progress, reusing an already-complete local ZIP when available.
    should_download = True
    if zip_path.exists():
        try:
            with zipfile.ZipFile(zip_path, 'r') as zf:
                bad_member = zf.testzip()
            if bad_member is None:
                print(f"  Reusing existing validated download: {zip_path}")
                should_download = False
            else:
                print(f"  Existing ZIP failed validation at {bad_member}; downloading again")
        except zipfile.BadZipFile:
            print("  Existing ZIP is incomplete or invalid; downloading again")

    if should_download:
        try:
            response = requests.get(download_link, stream=True, timeout=600)
            response.raise_for_status()

            total_size = int(response.headers.get('content-length', 0))
            downloaded = 0

            with open(zip_path, 'wb') as f:
                for chunk in response.iter_content(chunk_size=8192):
                    f.write(chunk)
                    downloaded += len(chunk)
                    if total_size > 0 and downloaded % (1024 * 1024) < 8192:
                        pct = downloaded * 100 / total_size
                        print(f"  Downloaded: {downloaded/1024/1024:.0f} MB / {total_size/1024/1024:.0f} MB ({pct:.0f}%)", flush=True)

            print(f"\n  Download complete: {zip_path}")

        except Exception as e:
            print(f"\nERROR downloading: {e}")
            # TODO: ideally raise an exception instead of sys.exit() in a utility function
            sys.exit(1)

    # Extract
    print("  Extracting...")
    extract_dir = TEMP_DIR / download_info['key']
    extract_dir.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(zip_path, 'r') as zf:
        zf.extractall(extract_dir)

    # Delete the zip immediately to free disk space
    zip_path.unlink()
    print(f"  Deleted zip to free space")

    # DWCA format contains occurrence.txt and multimedia.txt
    occurrence_file = extract_dir / "occurrence.txt"
    multimedia_file = extract_dir / "multimedia.txt"

    if not occurrence_file.exists():
        print("ERROR: occurrence.txt not found in download")
        # TODO: ideally raise an exception instead of sys.exit() in a utility function
        sys.exit(1)

    print(f"  Occurrence file: {occurrence_file.name}")
    if multimedia_file.exists():
        print(f"  Multimedia file: {multimedia_file.name}")
    else:
        print("  No multimedia file found (some records may lack images)")

    return extract_dir


# ═══════════════════════════════════════════════════════════════════
# DATA PROCESSING
# ═══════════════════════════════════════════════════════════════════

_GENUS_TOKEN_RE = re.compile(r"^[A-Z][a-z]+$")
_SPECIES_EPITHET_RE = re.compile(r"^[a-z][a-z-]{1,}$")
_AUTHOR_PARTICLES = {
    "de", "del", "da", "do", "du", "la", "le", "van", "von", "des", "den", "der",
}
_NON_SPECIES_QUALIFIERS = {
    "sp", "spp", "cf", "aff", "nr", "var", "form", "forma", "ssp", "subsp",
    "indet", "nov", "gen", "fam", "subgen", "tribe", "subfam",
}
_HIGHER_RANKS = {
    "GENUS", "SUBGENUS", "TRIBE", "SUBTRIBE", "SUBFAMILY",
    "FAMILY", "SUPERFAMILY", "ORDER", "CLASS", "PHYLUM", "KINGDOM",
}
_GENUS_RANKS = {"GENUS", "SUBGENUS"}
_ABOVE_TRIBE_RANKS = {"SUBFAMILY", "FAMILY", "SUPERFAMILY", "ORDER", "CLASS", "PHYLUM", "KINGDOM"}
_ABOVE_FAMILY_RANKS = {"SUPERFAMILY", "ORDER", "CLASS", "PHYLUM", "KINGDOM"}
_ITHOMIINI_GENERA_SET = set(ITHOMIINI_GENERA)


def _strip_author_citations(name, authorship=None):
    """Strip parenthesized and trailing author/year citations (Unicode & particle safe)."""
    cleaned = str(name or "").replace("\xa0", " ").strip()
    if not cleaned:
        return ""
    # Skip BOLD sequence IDs and specimen/barcode codes
    if cleaned.startswith("BOLD:") or re.match(r"^[A-Z]{2,}\d+", cleaned):
        return ""
    # If explicit scientificNameAuthorship is provided, strip exact trailing match first
    auth = " ".join(str(authorship or "").replace("\xa0", " ").split())
    if auth:
        cleaned = re.sub(
            r"\s*\(?\s*" + re.escape(auth) + r"\s*\)?\.?$",
            "",
            cleaned,
        )
    # Parenthesized authorship, e.g. "(Hewitson, 1852)" or "(C. & R. Felder, [1865])"
    cleaned = re.sub(r"\s*\([^)]*\d{4}[^)]*\)", "", cleaned)
    # Trailing author + year, including lowercase particles ("d'Almeida, 1938", "de la Torre, 1950")
    # and Unicode uppercase surnames ("Hübner, 1816", "Guérin-Méneville, 1844")
    cleaned = re.sub(
        r"\s+(?:(?:d['’]|l['’]|o['’]|de|del|da|do|du|la|le|van|von|der|den|des)\s+)*"
        r"(?:d['’]|l['’]|o['’])?[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ&'’\s\.\-]*,?\s*[\(\[\{]?\d{4}[\)\]\}]?\.?$",
        "",
        cleaned,
    )
    return " ".join(cleaned.split())


def _clean_uninomial(name, authorship=None):
    """Return a clean capitalized uninomial (genus or higher taxon) from a scientific name, or None."""
    cleaned = _strip_author_citations(name, authorship=authorship)
    if not cleaned:
        return None
    first = cleaned.split()[0].rstrip(",;.")
    if _GENUS_TOKEN_RE.match(first):
        return first
    return None


def _is_valid_species_epithet(token):
    tok = str(token or "").strip()
    return bool(_SPECIES_EPITHET_RE.match(tok) and tok not in _NON_SPECIES_QUALIFIERS)


def clean_scientific_name(name, authorship=None):
    """Extract a clean 'Genus species' binomial, never parsing authorship as a species epithet."""
    if not name:
        return None

    cleaned = _strip_author_citations(name, authorship=authorship)
    if not cleaned:
        return None

    # Strip an optional ICZN subgenus token in parentheses, e.g. "Epityches (Epityches) eupompe"
    cleaned = re.sub(r"^([A-Z][a-z]+)\s+\([A-Z][a-z]+\)\s+", r"\1 ", cleaned)

    parts = cleaned.split()
    if len(parts) < 2:
        return None

    genus_tok, species_tok = parts[0], parts[1]
    if not _GENUS_TOKEN_RE.match(genus_tok):
        return None
    if not _is_valid_species_epithet(species_tok):
        return None

    # Guard against yearless lowercase-particle authors on genus-only names,
    # e.g. "Epityches de la Torre" or "Epityches van der Heijden".
    if species_tok in _AUTHOR_PARTICLES:
        if len(parts) == 2:
            return None
        next_tok = parts[2]
        if next_tok[0].isupper() or next_tok.lower() in _AUTHOR_PARTICLES or re.search(r"\d{4}", " ".join(parts[2:])):
            return None

    return f"{genus_tok} {species_tok}"


_RECOVERY_RANKS = {'GENUS', 'SUBGENUS', 'TRIBE'}
# CoL interpreted genus -> publisher genera seen with verified names in
# 0007348-261214114630708. Don't accept arbitrary cross-genus disagreements.
_VERBATIM_GENERA = {
    'Dione': {'Agraulis'},
    'Heliconius': {'Laparus', 'Neruda'},
    'Issoria': {'Yramea'},
    'Placidula': {'Placidina'},
}
_HIGHER_MATCH = re.compile(r'(?:^|[;,|\s])TAXON_MATCH_HIGHERRANK(?:$|[;,|\s])')
# Accept only complete names, optionally with a conventional dated citation.
# An unverified third epithet never becomes a subspecies or enters fuzzy matching.
_VERBATIM_NAME = re.compile(
    r'([A-Z][a-z]+) ([a-z][a-z-]+)'
    r'(?: (?:s(?:ub)?sp\.? )?([a-z][a-z-]+))?'
    r"(?: \(?[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ. &’'-]*,? ?\[?(?:1[789]|20)\d{2}\]?\)?)?"
)


@lru_cache(maxsize=1)
def _recovery_reference():
    """Load names independently verified for GBIF download 0007348-261214114630708.

    Starts from the pinned verified_verbatim_names.csv table and expands it with
    the self-contained committed taxonomy backbone (`data/taxonomy/backbone_taxa.csv`
    and `data/taxonomy/synonym_map.csv`) so valid focal-tribe names downgraded by
    GBIF's Catalogue of Life matching (TAXON_MATCH_HIGHERRANK) recover cleanly.
    """
    path = Path(__file__).with_name('curation') / 'verified_verbatim_names.csv'
    with path.open(encoding='utf-8', newline='') as f:
        ref = {r['name']: r['tribe'] for r in csv.DictReader(f) if r['references']}

    taxonomy_dir = PROJECT_ROOT / 'data' / 'taxonomy'
    bb_path = taxonomy_dir / 'backbone_taxa.csv'
    syn_path = taxonomy_dir / 'synonym_map.csv'
    if bb_path.exists():
        bb_tribes = {}
        with bb_path.open(encoding='utf-8', newline='') as f:
            for r in csv.DictReader(f):
                tribe = (r.get('tribe') or '').strip()
                if tribe == 'Argynnini':
                    tribe = 'Heliconiini'
                if tribe in TRIBES:
                    name = (r.get('scientific_name') or '').strip()
                    if name:
                        bb_tribes[name] = tribe
                        ref.setdefault(name, tribe)
        if syn_path.exists():
            with syn_path.open(encoding='utf-8', newline='') as f:
                for r in csv.DictReader(f):
                    canon = (r.get('canonical_name') or '').strip()
                    inp = (r.get('input_name') or '').strip()
                    tribe = bb_tribes.get(canon) or bb_tribes.get(' '.join(canon.split()[:2]))
                    if inp and tribe:
                        ref.setdefault(inp, tribe)
    return ref


def _recover_higher_match(row):
    if (row.get('taxonRank') or '').strip().upper() not in _RECOVERY_RANKS:
        return None
    if not any(_HIGHER_MATCH.search(row.get(key) or '') for key in ('taxonomicIssue', 'issue')):
        return None
    name = ' '.join((row.get('verbatimScientificName') or '').split())
    if len(name) >= 2 and name[0] == name[-1] == '"':
        name = name[1:-1]
    if re.search(r'\b(?:BOLD|BIN|cf|aff|indet|sp|spp)\b', name, re.IGNORECASE):
        return None
    match = _VERBATIM_NAME.fullmatch(name)
    if not match:
        return None
    genus, species, sub = match.groups()
    interpreted = (row.get('genus') or '').strip()
    if interpreted and genus != interpreted and genus not in _VERBATIM_GENERA.get(interpreted, ()):
        return None
    if any(token in _AUTHOR_PARTICLES or token in _NON_SPECIES_QUALIFIERS
           or token in {'spec', 'near', 'hybrid', 'complex', 'group', 'sensu'}
           for token in (species, sub)):
        return None
    reference = _recovery_reference()
    binomial = f'{genus} {species}'
    tribe = reference.get(binomial)
    if not tribe or (row.get('tribe') and row['tribe'] != tribe):
        return None
    if not sub or reference.get(f'{binomial} {sub}') != tribe:
        sub = None
    return binomial, genus, species, sub


def _extract_taxonomy_fields(row):
    """Return the original five-field interface for callers without subspecies."""
    return _resolve_taxonomy(row)[0]


def _resolve_taxonomy(row):
    """Return taxonomy and a separately verified verbatim subspecies, if any."""
    recovered = _recover_higher_match(row)
    if recovered:
        name, genus, epithet, sub = recovered
        rank = 'SUBSPECIES' if sub else 'SPECIES'
        return (name, genus, epithet, rank, True), sub
    return _interpreted_taxonomy_fields(row), None


def _interpreted_taxonomy_fields(row):
    """Extract (scientific_name, genus, species_epithet, taxon_rank, allow_subspecies) cleanly.

    Never parses authorship as a species epithet, never invents a species, and preserves
    valid genus-only and higher-rank records with explicit rank and placeholder species.
    """
    raw_rank = str(row.get('taxonRank') or '').strip().upper()
    taxon_rank = raw_rank or None
    authorship = row.get('scientificNameAuthorship')

    raw_genus = str(row.get('genus') or '').strip()
    genus = raw_genus if _GENUS_TOKEN_RE.match(raw_genus) else ''

    raw_species_ep = str(row.get('specificEpithet') or '').strip()
    species_epithet = raw_species_ep if _is_valid_species_epithet(raw_species_ep) else ''

    # 1. Preserve unresolved ranks.
    if taxon_rank in _GENUS_RANKS:
        resolved_genus = genus or _clean_uninomial(row.get('scientificName'), authorship=authorship) or ''
        if resolved_genus:
            return f"{resolved_genus} sp.", resolved_genus, 'sp.', taxon_rank, False
        return None, '', '', taxon_rank, False

    if taxon_rank in _HIGHER_RANKS:
        exact_rank_field_map = {
            'TRIBE': 'tribe',
            'SUBFAMILY': 'subfamily',
            'FAMILY': 'family',
            'ORDER': 'order',
            'CLASS': 'class',
            'PHYLUM': 'phylum',
            'KINGDOM': 'kingdom',
        }
        fallback_rank_field_map = {
            'SUBTRIBE': 'tribe',
            'SUPERFAMILY': 'family',
        }
        exact_col = exact_rank_field_map.get(taxon_rank)
        fallback_col = fallback_rank_field_map.get(taxon_rank)
        higher_name = (
            (_clean_uninomial(row.get(exact_col)) if exact_col else None)
            or _clean_uninomial(row.get('scientificName'), authorship=authorship)
            or (_clean_uninomial(row.get(fallback_col)) if fallback_col else None)
        )
        if higher_name:
            if taxon_rank in ('TRIBE', 'SUBTRIBE'):
                placeholder = '(tribe)'
            elif taxon_rank in ('FAMILY', 'SUBFAMILY', 'SUPERFAMILY'):
                placeholder = '(family)'
            else:
                placeholder = 'sp.'
            return higher_name, 'Unknown', placeholder, taxon_rank, False
        return None, '', '', taxon_rank, False

    # 2. Species or infraspecific rank (or unspecified rank with valid binomial)
    if genus and species_epithet:
        return f"{genus} {species_epithet}", genus, species_epithet, taxon_rank, True

    binomial = (
        clean_scientific_name(row.get('species'))
        or clean_scientific_name(row.get('scientificName'), authorship=authorship)
    )
    if binomial:
        parts = binomial.split()
        return binomial, parts[0], parts[1], taxon_rank, True

    # 3. Genus-only fallback (when taxonRank is absent or misleadingly SPECIES, but no valid species exists)
    if genus:
        return f"{genus} sp.", genus, 'sp.', 'GENUS', False

    # Some unranked barcode clusters have a verified tribe but no genus.
    # Keep them searchable at their most specific named rank.
    if taxon_rank == 'UNRANKED' and row.get('tribe') in TRIBES:
        return row['tribe'], 'Unknown', '(tribe)', 'TRIBE', False

    uninomial = _clean_uninomial(row.get('scientificName'), authorship=authorship)
    if uninomial:
        if uninomial in _ITHOMIINI_GENERA_SET:
            return f"{uninomial} sp.", uninomial, 'sp.', 'GENUS', False
        if uninomial.endswith('ini'):
            return uninomial, 'Unknown', '(tribe)', 'TRIBE', False
        if uninomial.endswith(('idae', 'inae')):
            inferred_rank = 'FAMILY' if uninomial.endswith('idae') else 'SUBFAMILY'
            return uninomial, 'Unknown', '(family)', inferred_rank, False

    return None, '', '', taxon_rank, False


def load_multimedia_lookup(extract_dir):
    """
    Load multimedia.txt and create lookup: gbifID -> image_url.
    Returns dict mapping gbifID to first StillImage URL.
    """
    multimedia_path = extract_dir / "multimedia.txt"

    if not multimedia_path.exists():
        print("  No multimedia.txt found - images will not be available")
        return {}

    print("  Loading multimedia data...")
    lookup = {}
    count = 0

    with open(multimedia_path, 'r', encoding='utf-8') as f:
        reader = csv.DictReader(f, delimiter='\t', quoting=csv.QUOTE_NONE)

        for row in reader:
            count += 1
            gbif_id = row.get('gbifID')
            media_type = row.get('type', '')
            identifier = row.get('identifier', '')

            # Only keep StillImage, skip audio/video
            if gbif_id and 'StillImage' in media_type and identifier:
                # Keep first image per gbifID
                if gbif_id not in lookup:
                    lookup[gbif_id] = identifier

    print(f"  Processed {count:,} multimedia records")
    print(f"  Found images for {len(lookup):,} occurrences")
    return lookup


def _is_inaturalist_record(record):
    """Check whether a record originates from iNaturalist.

    Centralised helper used by get_observation_url() and get_source() so the
    detection logic is defined in exactly one place.
    """
    dataset_key = record.get('datasetKey', '') or ''
    institution = record.get('institutionCode', '') or ''
    occurrence_id = record.get('occurrenceID', '') or ''

    return (
        dataset_key == INATURALIST_DATASET_KEY or
        institution.lower() == 'inaturalist' or
        'inaturalist.org' in occurrence_id.lower()
    )


def get_observation_url(record):
    """Build the observation URL for a record."""
    gbif_id = record.get('gbifID', '')
    occurrence_id = record.get('occurrenceID', '') or ''
    references = record.get('references', '') or ''

    if _is_inaturalist_record(record):
        # Try to extract iNaturalist observation ID
        if occurrence_id.startswith('https://www.inaturalist.org/observations/'):
            return occurrence_id

        # Try to extract ID from URL
        match = re.search(r'inaturalist\.org/observations/(\d+)', occurrence_id)
        if match:
            return f"https://www.inaturalist.org/observations/{match.group(1)}"

        # Check if it's just a number
        if occurrence_id.isdigit():
            return f"https://www.inaturalist.org/observations/{occurrence_id}"

        # Try URN format: urn:catalog:iNaturalist:Observation:12345
        match = re.search(r':(\d+)$', occurrence_id)
        if match:
            return f"https://www.inaturalist.org/observations/{match.group(1)}"

    # Fallback to references if it's a URL
    if references and references.startswith('http'):
        return references

    # Default to GBIF occurrence page
    return f"https://www.gbif.org/occurrence/{gbif_id}"


def _is_unam_record(record):
    """Check whether a record originates from a UNAM institution."""
    institution = record.get('institutionCode', '') or ''
    return institution in UNAM_INSTITUTION_CODES


_INAT_OBS_ID_RE = re.compile(
    r'(?:inaturalist\.org|biodiversity4all\.org)/observations/(\d+)',
    re.IGNORECASE,
)


def extract_inat_observation_id(text):
    """Extract a numeric iNaturalist / BioDiversity4All observation ID from a URL or ID string.

    Project URLs (e.g. inaturalist.org/projects/...) deliberately return None so
    non-duplicate project-linked museum/monitoring records are never falsely matched.
    """
    if not text:
        return None
    match = _INAT_OBS_ID_RE.search(str(text))
    return match.group(1) if match else None


def drop_verified_inat_duplicates(records):
    """Drop non-iNaturalist records that share an exact verified iNaturalist observation ID.

    Specifically catches BioDiversity4All (Portuguese iNaturalist network node)
    records whose observation URL / occurrenceID carries the exact numeric
    observation ID already present in the iNaturalist layer, while preserving
    project-page-only records (e.g. Fundación Grupo Argos) that lack individual
    observation IDs.

    Returns (kept_records, dropped_details).
    """
    inat_obs_ids = set()
    for rec in records:
        if rec.get('source') == 'iNaturalist':
            obs_id = extract_inat_observation_id(rec.get('observation_url'))
            if obs_id:
                inat_obs_ids.add(obs_id)

    if not inat_obs_ids:
        return list(records), []

    kept = []
    dropped = []
    for rec in records:
        if rec.get('source') != 'iNaturalist':
            obs_id = extract_inat_observation_id(rec.get('observation_url'))
            if obs_id and obs_id in inat_obs_ids:
                dropped.append({
                    'gbif_id': rec.get('id'),
                    'matched_inat_observation_id': obs_id,
                    'source': rec.get('source'),
                    'dataset_name': rec.get('dataset_name'),
                    'institution_code': rec.get('institution_code'),
                    'observation_url': rec.get('observation_url'),
                    'image_url': rec.get('image_url'),
                    'scientific_name': rec.get('scientific_name'),
                })
                continue
        kept.append(rec)
    return kept, dropped


def get_source(record):
    """Determine the data source for a record.

    Returns one of: 'iNaturalist', 'GBIF (Museums & other)'.
    UNAM museum collections are merged into 'GBIF (Museums & other)' while
    keeping institution_code intact for downstream priority tie-breaks.
    """
    if _is_inaturalist_record(record):
        return 'iNaturalist'
    return 'GBIF (Museums & other)'


def get_collection_location(record):
    """
    Get collection location with priority:
    locality > verbatimLocality > municipality > county > stateProvince
    """
    for field in ['locality', 'verbatimLocality', 'municipality', 'county', 'stateProvince']:
        value = record.get(field)
        if value and str(value).strip() and str(value).strip().lower() not in ['na', 'nan', 'none', '']:
            return str(value).strip()
    return None


def process_occurrence_file(occurrence_path, multimedia_lookup=None, *, verify_scope=False):
    """Process the DWCA occurrence.txt file into our format."""
    print(f"\nProcessing {occurrence_path}...")

    if multimedia_lookup is None:
        multimedia_lookup = {}

    records = []
    skipped = 0
    skip_reasons = defaultdict(int)
    higher_rank_counts = defaultdict(int)
    source_counts = defaultdict(int)
    with_images = 0

    # DWCA uses tab-separated values
    with open(occurrence_path, 'r', encoding='utf-8') as f:
        reader = csv.DictReader(f, delimiter='\t', quoting=csv.QUOTE_NONE)

        for row in reader:
            if verify_scope and (not row.get('tribeKey') or
                                 TRIBES.get(row.get('tribe')) != row['tribeKey'] or
                                 row.get('family') != 'Nymphalidae'):
                raise ValueError(f"Unexpected CoL classification for GBIF {row.get('gbifID')}")

            # Skip records without coordinates
            lat = row.get('decimalLatitude')
            lng = row.get('decimalLongitude')

            if not lat or not lng:
                skipped += 1
                skip_reasons['missing_coordinates'] += 1
                continue

            try:
                lat = float(lat)
                lng = float(lng)
            except (ValueError, TypeError):
                skipped += 1
                skip_reasons['invalid_coordinates'] += 1
                continue

            # Extract taxonomy (preserving genus-only and higher-rank records without inventing species)
            fields, verified_subspecies = _resolve_taxonomy(row)
            scientific_name, genus, species_epithet, taxon_rank, allow_subspecies = fields
            if not scientific_name:
                skipped += 1
                skip_reasons['unparseable_taxonomy'] += 1
                continue

            if not allow_subspecies:
                higher_rank_counts[taxon_rank or 'HIGHER_RANK'] += 1

            # Clean subspecies (only for species/infraspecific records)
            subspecies = row.get('infraspecificEpithet') or None if allow_subspecies else None
            if subspecies:
                subspecies = str(subspecies).strip()
                if subspecies.upper() in ['ACCEPTED', 'SYNONYM', 'DOUBTFUL', 'UNKNOWN', 'NA', 'NAN', '']:
                    subspecies = None
            subspecies_source = 'gbif_interpreted' if subspecies else None

            # The GBIF backbone lacks many Ithomiini subspecies, so those records
            # are interpreted at species level. Recover the subspecies the
            # publisher reported, anchored to the interpreted genus and species.
            # Prefer verbatimScientificName first so GBIF's species-rank
            # scientificName authorship never masks or poisons verbatim labels.
            if allow_subspecies and (row.get('taxonRank') or '').strip().upper() in _RECOVERY_RANKS:
                # Ignore interpreted infraspecific fields on downgraded rows.
                # The ordinary verbatim parser below is intentionally less strict.
                subspecies = verified_subspecies
                subspecies_source = 'verbatim_name' if subspecies else None
            elif allow_subspecies and not subspecies and genus and species_epithet:
                binomial = f"{genus} {species_epithet}"
                subspecies = parse_verbatim_subspecies(
                    row.get('verbatimScientificName'),
                    binomial,
                )
                if subspecies:
                    subspecies_source = 'verbatim_name'
                elif (taxon_rank or '') != 'SPECIES':
                    subspecies = parse_verbatim_subspecies(
                        row.get('scientificName'),
                        binomial,
                        authorship=row.get('scientificNameAuthorship'),
                    )
                    if subspecies:
                        subspecies_source = 'verbatim_name'

            # Determine source and build URL
            source = get_source(row)
            observation_url = get_observation_url(row)
            source_counts[source] += 1

            # Get location
            collection_location = get_collection_location(row)

            # Get image URL from multimedia lookup
            gbif_id = str(row.get('gbifID', ''))
            image_url = multimedia_lookup.get(gbif_id)
            if image_url:
                with_images += 1

            record = {
                'id': gbif_id,
                'scientific_name': scientific_name,
                'genus': genus or 'Unknown',
                'species': species_epithet or 'sp.',
                'subspecies': subspecies,
                'subspecies_source': subspecies_source,
                'taxon_rank': taxon_rank,
                'family': row.get('family') or None,
                'tribe': row.get('tribe') or None,
                'lat': lat,
                'lng': lng,
                'country': standardize_country(row.get('country') or row.get('countryCode')),
                'collection_location': collection_location,
                'state_province': row.get('stateProvince'),
                'collection_date': row.get('eventDate'),
                'source': source,
                'observation_url': observation_url,
                'basis_of_record': row.get('basisOfRecord'),
                'image_url': image_url,
                'mimicry_ring': 'Unknown',  # Will be filled by process_data.py
                'sex': row.get('sex'),  # Darwin Core sex field
                'dataset_name': row.get('datasetName'),
                'institution_code': row.get('institutionCode'),
                'coordinate_uncertainty': row.get('coordinateUncertaintyInMeters'),
            }

            records.append(record)

    print(f"  Processed: {len(records):,} records")
    recovered = sum(1 for record in records if record['subspecies_source'] == 'verbatim_name')
    print(f"  Subspecies recovered from original names: {recovered:,}")
    if higher_rank_counts:
        rank_summary = ", ".join(f"{k}={v:,}" for k, v in sorted(higher_rank_counts.items()))
        print(f"  Genus/higher-rank records preserved: {sum(higher_rank_counts.values()):,} ({rank_summary})")
    if skip_reasons:
        reason_summary = ", ".join(f"{k}={v:,}" for k, v in sorted(skip_reasons.items()))
        print(f"  Skipped: {skipped:,} ({reason_summary})")
    else:
        print(f"  Skipped: {skipped:,} (missing coordinates or invalid)")
    print(f"  With images: {with_images:,}")
    print(f"  Sources: {dict(source_counts)}")

    return records, source_counts


def save_tribe_validation(download_info, records):
    """Record observed DWCA assignments and the exact checklist behind them."""
    counts = Counter(row["tribe"] for row in records)
    if set(counts) != set(TRIBES) or len(records) != download_info["totalRecords"]:
        raise ValueError("Incomplete GBIF tribe coverage")
    TAXON_KEY_VALIDATION_FILE.write_text(json.dumps({
        "source": "GBIF DWCA tribe / tribeKey",
        "checklistKey": CHECKLIST,
        "download": download_info["key"],
        "validation": [
            {"tribe": tribe, "tribeKey": key, "raw_records": counts[tribe]}
            for tribe, key in TRIBES.items()
        ],
    }, indent=2) + "\n")


def save_citation(download_info, source_counts, total_records):
    """Save citation information."""
    doi = download_info.get('doi')
    download_key = download_info.get('key')
    created = download_info.get('created')

    # Format date
    if created:
        try:
            dt = datetime.fromisoformat(created.replace('Z', '+00:00'))
            date_str = dt.strftime('%Y-%m-%d')
        except Exception:
            date_str = datetime.now().strftime('%Y-%m-%d')
    else:
        date_str = datetime.now().strftime('%Y-%m-%d')

    citation = {
        'doi': doi,
        'doi_url': f"https://doi.org/{doi}" if doi else None,
        'download_key': download_key,
        'download_date': date_str,
        'total_records': total_records,
        'citation_text': f"GBIF Occurrence Download https://doi.org/{doi} accessed via GBIF.org on {date_str}",
        'dataset_breakdown': {
            'iNaturalist': source_counts.get('iNaturalist', 0),
            'GBIF (Museums & other)': source_counts.get('GBIF (Museums & other)', 0),
        },
        'query': atlas_request(),
        'filters_applied': 'CoL Ithomiini, Heliconiini and Haeterini, latitude -40 to 25, longitude -120 to -30, coordinates present, no geospatial issues, present occurrences, excludes fossils/living specimens'
    }

    with open(CITATION_FILE, 'w') as f:
        json.dump(citation, f, indent=2)

    print(f"\nCitation saved to {CITATION_FILE}")
    print(f"  DOI: {doi}")
    print(f"  Citation: {citation['citation_text']}")


def save_gbif_qc_audit(download_info, raw_count, dedup_records, dropped_dups, dwca_zip=None, output_file=None):
    """Persist digest-bound GBIF download & deduplication audit for downstream curation reports."""
    dwca_sha256 = sha256_file(dwca_zip) if dwca_zip and Path(dwca_zip).exists() else None
    out_path = Path(output_file) if output_file else OUTPUT_FILE
    raw_dwca_sha256 = sha256_file(out_path) if out_path.exists() else None
    gbif_ids_sha256 = compute_gbif_ids_sha256(dedup_records)
    dl_key = (download_info or {}).get('key')
    doi = (download_info or {}).get('doi')
    if dwca_zip:
        replay_path = (
            f"Path A (immutable DWCA {Path(dwca_zip).name}, "
            f"DOI {doi or 'unknown'}, SHA-256 {dwca_sha256})"
        )
    else:
        replay_path = f"GBIF Download API (key {dl_key or 'unknown'}, DOI {doi or 'unknown'})"

    payload = {
        "updated_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S UTC"),
        "raw_dwca_sha256": raw_dwca_sha256,
        "gbif_ids_sha256": gbif_ids_sha256,
        "input_key": {
            "download_key": dl_key,
            "doi": doi,
            "dwca_zip": Path(dwca_zip).name if dwca_zip else None,
            "dwca_sha256": dwca_sha256,
            "raw_dwca_sha256": raw_dwca_sha256,
            "gbif_ids_sha256": gbif_ids_sha256,
            "gbif_raw_dwca_records": raw_count,
            "gbif_after_verified_dedup": len(dedup_records),
        },
        "gbif_replay_path": replay_path,
        "spatial_qc": {
            "gbif_raw_dwca_records": raw_count,
            "gbif_after_verified_dedup": len(dedup_records),
        },
        "duplicate_audit_c082": {
            "verified_inat_duplicates_dropped_count": len(dropped_dups),
            "verified_inat_duplicates_dropped": dropped_dups,
        },
    }
    GBIF_QC_AUDIT_FILE.parent.mkdir(parents=True, exist_ok=True)
    GBIF_QC_AUDIT_FILE.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"GBIF QC audit saved to {GBIF_QC_AUDIT_FILE}")


def cleanup_temp():
    """Clean up temporary files."""
    import shutil
    if TEMP_DIR.exists():
        try:
            shutil.rmtree(TEMP_DIR)
            print("Cleaned up temporary files")
        except PermissionError:
            print(f"Note: Could not delete temp directory (files may be locked): {TEMP_DIR}")
            print("You can manually delete this folder later.")


# ═══════════════════════════════════════════════════════════════════
# MAIN
# ═══════════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(description='Download Neotropical butterfly occurrences from GBIF')
    parser.add_argument('--force', action='store_true', help='Force new download, ignore cache')
    parser.add_argument('--keys-only', action='store_true', help='Only get taxon keys, do not download')
    parser.add_argument('--download-key', help='Reprocess an existing, completed GBIF download (no credentials needed)')
    parser.add_argument('--dwca-zip', type=Path, default=None,
                        help='Replay a local archived DWCA zip offline (Path A reproducible replay)')
    args = parser.parse_args()

    print("=" * 70)
    print("GBIF THREE-TRIBE DOWNLOAD (Download API)")
    print(f"Started: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 70)

    if args.keys_only:
        print(json.dumps(atlas_request(), indent=2))
        return

    download_info = None
    if args.dwca_zip:
        zip_path = args.dwca_zip.resolve()
        if not zip_path.exists():
            print(f"ERROR: DWCA zip not found: {zip_path}")
            sys.exit(1)
        TEMP_DIR.mkdir(parents=True, exist_ok=True)
        extract_dir = TEMP_DIR / zip_path.stem
        if not (extract_dir / "occurrence.txt").exists():
            extract_dir.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(zip_path, 'r') as zf:
                zf.extractall(extract_dir)
        if CITATION_FILE.exists():
            existing_cit = json.loads(CITATION_FILE.read_text(encoding='utf-8'))
            download_info = {
                'key': existing_cit.get('download_key', zip_path.stem),
                'doi': existing_cit.get('doi'),
                'created': existing_cit.get('download_date'),
                'totalRecords': existing_cit.get('total_records'),
            }
    else:
        if not args.force and not args.download_key and CITATION_FILE.exists():
            citation = json.loads(CITATION_FILE.read_text())
            if citation.get("query") == atlas_request():
                args.download_key = citation["download_key"]

        if args.download_key:
            # Published downloads are public: reprocess one reproducibly.
            response = requests.get(f"https://api.gbif.org/v1/occurrence/download/{args.download_key}", timeout=60)
            response.raise_for_status()
            download_info = response.json()
            if download_info.get('status') != 'SUCCEEDED':
                print(f"ERROR: download {args.download_key} is {download_info.get('status')}")
                sys.exit(1)
        else:
            # Load credentials only for actual occurrence downloads.
            credentials = load_credentials()
            download_key = submit_download_request(credentials)
            download_info = wait_for_download(download_key, credentials)

        validate_atlas_request(download_info['request'])
        # Download and extract
        extract_dir = download_and_extract(download_info)

    # Load multimedia lookup for image URLs
    multimedia_lookup = load_multimedia_lookup(extract_dir)

    # Process occurrence data
    occurrence_file = extract_dir / "occurrence.txt"
    raw_records, _raw_source_counts = process_occurrence_file(occurrence_file, multimedia_lookup, verify_scope=True)

    if not raw_records:
        print("ERROR: No records processed")
        sys.exit(1)

    if download_info and download_info.get('totalRecords') and len(raw_records) != download_info['totalRecords']:
        raise ValueError('Incomplete archive or unparsed occurrence records')

    if download_info:
        save_tribe_validation(download_info, raw_records)

    # Drop strictly verified iNaturalist observation-ID duplicates (e.g. BioDiversity4All)
    records, dropped_dups = drop_verified_inat_duplicates(raw_records)
    source_counts = Counter(r['source'] for r in records)
    if dropped_dups:
        print(f"  Dropped {len(dropped_dups):,} verified iNaturalist observation-ID duplicates")

    # Clean up extracted files now to free disk space
    cleanup_temp()

    # Save occurrences
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    with open(OUTPUT_FILE, 'w', encoding='utf-8') as f:
        json.dump(records, f, ensure_ascii=False)

    file_size = OUTPUT_FILE.stat().st_size / (1024 * 1024)
    print(f"\nSaved {len(records):,} records to {OUTPUT_FILE}")
    print(f"File size: {file_size:.2f} MB")

    # Save citation (total_records remains raw DWCA total; dataset_breakdown reflects deduplicated 2-layer split)
    if download_info:
        save_citation(download_info, source_counts, len(raw_records))

    # Persist digest-bound download & deduplication audit for process_data.py and taxonomic_curation.py
    save_gbif_qc_audit(
        download_info,
        raw_count=len(raw_records),
        dedup_records=records,
        dropped_dups=dropped_dups,
        dwca_zip=args.dwca_zip.resolve() if args.dwca_zip else None,
        output_file=OUTPUT_FILE,
    )

    # Statistics
    print("\n" + "=" * 70)
    print("DOWNLOAD STATISTICS")
    print("=" * 70)

    # By source
    print(f"\nBy Source:")
    print(f"  iNaturalist: {source_counts['iNaturalist']:,}")
    print(dict(source_counts))

    # By basis of record
    basis_counts = {}
    for r in records:
        basis = r.get('basis_of_record', 'Unknown')
        basis_counts[basis] = basis_counts.get(basis, 0) + 1

    print(f"\nBy Basis of Record:")
    for k, v in sorted(basis_counts.items(), key=lambda x: -x[1]):
        print(f"  {k}: {v:,}")

    # Unique species
    species_set = set(r['scientific_name'] for r in records if r['scientific_name'])
    print(f"\nUnique species: {len(species_set):,}")

    # With subspecies
    with_subsp = sum(1 for r in records if r.get('subspecies'))
    print(f"Records with subspecies: {with_subsp:,}")

    # Location coverage
    with_location = sum(1 for r in records if r.get('collection_location'))
    print(f"Records with location: {with_location:,} ({with_location/len(records)*100:.1f}%)")

    # Image coverage
    with_images = sum(1 for r in records if r.get('image_url'))
    print(f"Records with images: {with_images:,} ({with_images/len(records)*100:.1f}%)")

    # Cleanup
    cleanup_temp()

    print("\n" + "=" * 70)
    print("DOWNLOAD COMPLETE")
    print("=" * 70)
    print("\nNext steps:")
    print("1. Run `python scripts/process_data.py` to merge with other sources")
    print("2. iNaturalist records will be filterable as separate source")
    print("3. DOI citation available in gbif_citation.json")


if __name__ == "__main__":
    main()
