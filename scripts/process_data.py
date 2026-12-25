"""
Ithomiini Maps - Data Processing Pipeline
==========================================
Merges data from multiple sources into a unified JSON format.

Sources:
  1. Public Zenodo CC-BY-4.0 Doré et al. archives (fetched on demand via
     scripts/fetch_dore_public_zenodo.py, never committed to git):
       - Grid-cell occurrences (10.5281/zenodo.5777452, 19,271 species-level rows)
       - Subspecies mimicry classification (10.5281/zenodo.5777463, 1,511 rows)
     and the Heliconiini mimicry classification of Pérochon et al. (2025)
     (scripts/fetch_perochon_public_zenodo.py, 10.5281/zenodo.17236958, 441 rows)
  2. Google Sheets (Meier Group / Sanger collection) - Live collection/sequencing data
  3. GBIF API - External occurrence enrichment

Key Feature:
  - Mimicry ring lookup table built from Dore database
  - Applied to Sanger and GBIF records based on species/subspecies matching

Output:
  - public/data/map_points.json (for map rendering)
"""

import argparse
import hashlib
import time
import pandas as pd
import requests
import re
import os
import json
import sys
from functools import cache
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from scripts.curation.config import DORE_GENUS2_SUBSPECIES
from scripts.fetch_dore_public_zenodo import ensure_dore_public_data
from scripts.fetch_perochon_public_zenodo import EXPECTED_PEROCHON_TAXA, ensure_perochon_public_data
from scripts.sheet_config import GOOGLE_SHEET_ID, SHEET_GIDS, get_google_export_url
from scripts.spatial_qc import (
    DORE_SOURCE,
    GBIF_SOURCES,
    MAX_UNCERTAINTY_M,
    SANGER_SOURCE,
    compute_gbif_ids_sha256,
    compute_gbif_quality_flags,
    compute_spatial_qc,
    sha256_file,
)

# ══════════════════════════════════════════════════════════════════════════════
# CONFIGURATION
# ══════════════════════════════════════════════════════════════════════════════

DORE_GRID_SHEET = "Ithomiini records"
DORE_MIMICRY_SHEET = "Ithomiini Subspecies Taxonomy"
EXPECTED_DORE_RECORDS = 19271
DORE_SPATIAL_CHECK = "Not checked (0.25° grid centroid)"
DORE_CURATION_DECISIONS_PATH = Path(__file__).with_name("dore_curation_decisions.json")
PEROCHON_SHEET = "Heliconiini ssp classif"
PEROCHON_DECISIONS_PATH = Path(__file__).with_name("perochon_curation_decisions.json")
OUTPUT_DIR = str(_REPO_ROOT / "public" / "data")

# GBIF Configuration
USE_GBIF_BULK_DOWNLOAD = True
GBIF_BULK_FILE = str(_REPO_ROOT / "public" / "data" / "gbif_occurrences.json")

# ══════════════════════════════════════════════════════════════════════════════
# MIMICRY RING LOOKUP TABLE
# ══════════════════════════════════════════════════════════════════════════════

# Global lookup table: (scientific_name, subspecies) -> (male_mimicry, female_mimicry)
MIMICRY_LOOKUP = {}
MIMICRY_PROVENANCE = {}
# Cross-species index within each genus: (genus_lower, subspecies_lower) -> {sci_lower: (male, female)}
GENUS_SUBSPECIES_RINGS = {}

# Heliconiini sensu stricto, under the atlas backbone's genus names. GBIF's tribe also
# holds the Argynnina fritillaries, which have no published mimicry rings.
HELICONIINI_SS_GENERA = frozenset({
    'Dione', 'Dryadula', 'Dryas', 'Eueides', 'Heliconius', 'Philaethria', 'Podotricha',
})


def build_mimicry_lookup(dore_df):
    """
    Build a lookup table from Doré's mimicry classification for mimicry rings.
    Supports both public Zenodo 5777463 columns (Subspecies, M_mimicry, F_mimicry)
    and legacy/test workbook columns (Sub.species, M.mimicry, F.mimicry).

    Creates mappings at two levels of specificity:
    1. Full match: (scientific_name, subspecies) -> mimicry
    2. Species-only match (monotypic species or unanimous across all subspecies rows)
    """
    global MIMICRY_LOOKUP, MIMICRY_PROVENANCE, GENUS_SUBSPECIES_RINGS

    print(">> Building Mimicry Ring Lookup Table...")

    MIMICRY_LOOKUP = {}
    MIMICRY_PROVENANCE = {}
    GENUS_SUBSPECIES_RINGS = {}
    species_subspecies_rings = {}
    species_display_names = {}

    n_rows = len(dore_df)
    genera = dore_df['Genus'].tolist()
    species_col = dore_df['Species'].tolist()
    if 'Subspecies' in dore_df.columns:
        subspecies_col = dore_df['Subspecies'].tolist()
    elif 'Sub.species' in dore_df.columns:
        subspecies_col = dore_df['Sub.species'].tolist()
    else:
        subspecies_col = [None] * n_rows

    if 'M_mimicry' in dore_df.columns:
        male_col = dore_df['M_mimicry'].tolist()
    elif 'M.mimicry' in dore_df.columns:
        male_col = dore_df['M.mimicry'].tolist()
    else:
        male_col = [None] * n_rows

    if 'F_mimicry' in dore_df.columns:
        female_col = dore_df['F_mimicry'].tolist()
    elif 'F.mimicry' in dore_df.columns:
        female_col = dore_df['F.mimicry'].tolist()
    else:
        female_col = [None] * n_rows

    for genus, species, subspecies, male_mim, female_mim in zip(
        genera, species_col, subspecies_col, male_col, female_col
    ):
        sci_name = f"{genus} {species}".strip()
        sci_name_lower = sci_name.lower()
        species_display_names.setdefault(sci_name_lower, sci_name)

        # Clean subspecies
        if pd.isna(subspecies) or str(subspecies).strip() in ['nan', '', 'None']:
            subspecies = None
        else:
            subspecies = str(subspecies).strip()

        # Normalize mimicry values (includes C5: TICIDAM -> Ticida-M)
        male_mim = normalize_mimicry(male_mim)
        female_mim = normalize_mimicry(female_mim)

        # Store with full key (species + subspecies)
        if subspecies:
            key = (sci_name_lower, subspecies.lower())
            if key not in MIMICRY_LOOKUP:
                MIMICRY_LOOKUP[key] = (male_mim, female_mim)
                MIMICRY_PROVENANCE[key] = {
                    'assignment_level': 'exact_subspecies',
                    'confidence': 'exact',
                    'source_taxon': f"{sci_name} {subspecies}",
                }
            else:
                # A repeated key may represent different patterns in different
                # localities. Never let spreadsheet order decide a specimen's ring.
                previous = MIMICRY_LOOKUP[key]
                MIMICRY_LOOKUP[key] = tuple(
                    old if old == new else 'Unknown'
                    for old, new in zip(previous, (male_mim, female_mim))
                )

        # Always include in species-level unanimity set (covers monotypic species
        # with Subspecies=None while preventing false assignment on polymorphic
        # species such as Mechanitis menapis or Ithomia cleora females).
        species_subspecies_rings.setdefault(sci_name_lower, []).append(
            (subspecies, male_mim, female_mim)
        )

    for sci_name_lower, entries in species_subspecies_rings.items():
        male_mim = get_unanimous_subspecies_ring(entries, ring_index=1)
        female_mim = get_unanimous_subspecies_ring(entries, ring_index=2)
        if male_mim != 'Unknown' or female_mim != 'Unknown':
            key = (sci_name_lower, None)
            all_monotypic = all(entry[0] is None for entry in entries)
            MIMICRY_LOOKUP[key] = (male_mim, female_mim)
            MIMICRY_PROVENANCE[key] = {
                'assignment_level': 'species_direct' if all_monotypic else 'species_unambiguous_subspecies',
                'confidence': 'exact' if all_monotypic else 'propagated_unambiguous',
                'source_taxon': species_display_names.get(sci_name_lower, sci_name_lower),
            }

    add_dore_aliases()
    # Index every listed subspecies within its genus so unlisted-subspecies fallback
    # never assigns a wrong species ring when the epithet belongs to a congener
    # with a different mimicry ring (e.g., Pteronymia teresita thabena, Melinaea ethra parallelis).
    for (sci_l, ssp_l), rings in MIMICRY_LOOKUP.items():
        if ssp_l is None:
            continue
        genus_l = sci_l.split()[0]
        GENUS_SUBSPECIES_RINGS.setdefault((genus_l, ssp_l), {})[sci_l] = rings

    print(f"   Built lookup with {len(MIMICRY_LOOKUP)} unique entries")

    # Statistics
    unique_species = len(set(k[0] for k in MIMICRY_LOOKUP.keys()))
    unique_mimicry = len({ring for pair in MIMICRY_LOOKUP.values() for ring in pair if ring != 'Unknown'})
    print(f"   Covers {unique_species} species, {unique_mimicry} mimicry rings")


def load_mimicry_classification_df(cache_dir=None):
    """Load Doré et al. (2021) subspecies mimicry table from verified Zenodo 5777463."""
    paths = ensure_dore_public_data(cache_dir=cache_dir)
    return pd.read_excel(paths["mimicry_xlsx"], sheet_name=DORE_MIMICRY_SHEET)


def load_perochon_classification_df(cache_dir=None):
    """Load the Pérochon et al. (2025) Heliconiini table from verified Zenodo 17236958."""
    path = ensure_perochon_public_data(cache_dir=cache_dir)
    return pd.read_excel(path, sheet_name=PEROCHON_SHEET)


def load_perochon_decisions(decisions_path=None):
    """Load the reviewed Heliconiini crosswalk and sex rules."""
    path = Path(decisions_path) if decisions_path else PEROCHON_DECISIONS_PATH
    decisions = json.loads(path.read_text(encoding="utf-8"))
    if decisions.get("source_doi") != "10.5281/zenodo.17236958":
        raise ValueError(f"Unexpected source_doi in {path}: {decisions.get('source_doi')!r}")
    return decisions


@cache
def excluded_recorded_names():
    """Heliconiini names whose curated taxon is wrong, so its ring must not be used."""
    return frozenset(entry["recorded_name"] for entry in load_perochon_decisions()["excluded_recorded_names"])


def build_heliconiini_mimicry_lookup(perochon_df, decisions=None):
    """
    Build (lookup, provenance) for Heliconiini s.s. from Pérochon et al. (2025).

    Keys and values have the shape of MIMICRY_LOOKUP / MIMICRY_PROVENANCE. The
    workbook has one ring per taxon, so both sexes get it unless a reviewed sex rule
    says otherwise. `source_taxon` keeps the workbook's own name.
    """
    decisions = load_perochon_decisions() if decisions is None else decisions
    genus_crosswalk = decisions["genus_crosswalk"]
    sex_rules = {rule["perochon_taxon"]: rule for rule in decisions["sex_rules"]}

    lookup, provenance, entries_by_species = {}, {}, {}
    by_source_taxon = {}
    for taxon, ring in zip(perochon_df["Taxon_name"], perochon_df["PHENOTYPIC_GROUP"]):
        taxon = " ".join(str(taxon).split())  # one row uses non-breaking spaces
        ring = normalize_mimicry(ring)
        genus, epithet, *rest = taxon.split()
        crosswalk = genus_crosswalk.get(genus, {})
        genus = crosswalk.get("atlas_genus", genus)
        if genus not in HELICONIINI_SS_GENERA or ring == "Unknown":
            raise ValueError(f"Unexpected Pérochon row: {taxon!r} / {ring!r}")
        species = f"{genus} {epithet}"
        subspecies = " ".join(rest).lower() or None
        rule = sex_rules.get(taxon)
        if rule and rule["male"] != ring:
            raise ValueError(f"Sex rule for {taxon!r} disagrees with the workbook ring {ring!r}")
        rings = (rule["male"], rule["female"]) if rule else (ring, ring)
        if taxon in by_source_taxon:
            raise ValueError(f"Duplicate Pérochon taxon: {taxon!r}")
        by_source_taxon[taxon] = rings
        entries_by_species.setdefault(species.lower(), []).append((subspecies, *rings, taxon))
        if subspecies:
            lookup[(species.lower(), subspecies)] = rings
            provenance[(species.lower(), subspecies)] = {
                "assignment_level": crosswalk.get("assignment_level", "exact_subspecies"),
                "confidence": "exact",
                "source_taxon": taxon,
            }

    missing_rules = set(sex_rules) - set(by_source_taxon)
    if missing_rules:
        raise ValueError(f"Sex rules for taxa absent from the workbook: {sorted(missing_rules)}")

    for species, entries in entries_by_species.items():
        male = get_unanimous_subspecies_ring(entries, ring_index=1)
        female = get_unanimous_subspecies_ring(entries, ring_index=2)
        if male == female == "Unknown":
            continue
        direct = all(entry[0] is None for entry in entries)
        lookup[(species, None)] = (male, female)
        provenance[(species, None)] = {
            "assignment_level": "species_direct" if direct else "species_unambiguous_subspecies",
            "confidence": "exact" if direct else "propagated_unambiguous",
            "source_taxon": " ".join(entries[0][3].split()[:2]),
        }

    for entry in decisions["crosswalk"]:
        genus, epithet, *rest = entry["atlas_name"].split()
        key = (f"{genus} {epithet}".lower(), " ".join(rest).lower() or None)
        rings = by_source_taxon.get(entry["perochon_taxon"])
        if rings != (entry["ring"], entry["ring"]):
            raise ValueError(f"Crosswalk {entry['atlas_name']!r} disagrees with the workbook: {rings}")
        if key in lookup:
            raise ValueError(f"Crosswalk {entry['atlas_name']!r} already has a ring in the workbook")
        lookup[key] = rings
        provenance[key] = {
            "assignment_level": "exact_subspecies_crosswalk" if rest else "species_synonym_crosswalk",
            "confidence": "exact",
            "source_taxon": entry["perochon_taxon"],
        }
    return lookup, provenance


def merge_perochon_mimicry_lookup(perochon_df=None, decisions=None):
    """
    Add the Heliconiini rings to the lookup built by `build_mimicry_lookup`.

    Never changes a Doré entry: the two tables share no genus, and an overlap raises.
    """
    if perochon_df is None:
        perochon_df = load_perochon_classification_df()
        if len(perochon_df) != EXPECTED_PEROCHON_TAXA:
            raise RuntimeError(
                f"Pérochon taxon count mismatch: {len(perochon_df)} != {EXPECTED_PEROCHON_TAXA}"
            )
    lookup, provenance = build_heliconiini_mimicry_lookup(perochon_df, decisions)
    overlap = {sci.split()[0] for sci, _ in lookup} & {sci.split()[0] for sci, _ in MIMICRY_LOOKUP}
    if overlap:
        raise ValueError(f"Pérochon genera already in the lookup: {sorted(overlap)}")
    MIMICRY_LOOKUP.update(lookup)
    MIMICRY_PROVENANCE.update(provenance)
    for (species, subspecies), rings in lookup.items():
        if subspecies is not None:
            GENUS_SUBSPECIES_RINGS.setdefault((species.split()[0], subspecies), {})[species] = rings
    print(f"   Added {len(lookup)} Heliconiini entries from Pérochon et al. (2025)")


def ring_tribes():
    """Map each ring of the loaded classifications to the sorted tribes that have it."""
    tribes = {}
    for (species, _), rings in MIMICRY_LOOKUP.items():
        genus = species.split()[0].capitalize()
        tribe = 'Heliconiini' if genus in HELICONIINI_SS_GENERA else 'Ithomiini'
        for ring in rings:
            if ring != 'Unknown':
                tribes.setdefault(ring, set()).add(tribe)
    return {ring: sorted(tribes[ring]) for ring in sorted(tribes)}


def in_mimicry_scope(row):
    """
    True for species-level records of a tribe with published rings (Ithomiini, Heliconiini s.s.),
    except those recorded under a reviewed excluded name.
    """
    tribe = row.get('tribe')
    if tribe == 'Heliconiini':
        name = str(row.get('scientific_name') or '').split()
        if not name or name[0] not in HELICONIINI_SS_GENERA:
            return False
        if ' '.join(str(row.get('scientific_name_original') or '').split()) in excluded_recorded_names():
            return False
    elif tribe != 'Ithomiini':
        return False
    return is_species_level_row(row)


def add_dore_aliases():
    """Index reviewed trinomials and explicit genus-transfer crosswalks."""
    for species, epithets in DORE_GENUS2_SUBSPECIES.items():
        for epithet in sorted(epithets):
            target = (species, epithet)
            source = (species.replace('greta ', 'genus2 '), epithet)
            rings = MIMICRY_LOOKUP.get(source)
            if target in MIMICRY_LOOKUP or not rings or 'Unknown' in rings or rings[0] != rings[1]:
                continue
            MIMICRY_LOOKUP[target] = rings
            MIMICRY_PROVENANCE[target] = {
                **MIMICRY_PROVENANCE[source],
                'assignment_level': 'exact_subspecies_crosswalk',
            }

    # Explicit genus-transfer crosswalk: Doré (2021) indexes Placidina euryanassa,
    # whereas Butterflies of America 9-III-2024 places the species in Pagyris.
    for (src_sci, src_ssp), rings in list(MIMICRY_LOOKUP.items()):
        if src_sci == 'placidina euryanassa':
            target = ('pagyris euryanassa', src_ssp)
            if target in MIMICRY_LOOKUP:
                continue
            MIMICRY_LOOKUP[target] = rings
            MIMICRY_PROVENANCE[target] = {
                **MIMICRY_PROVENANCE[(src_sci, src_ssp)],
                'assignment_level': 'species_synonym_crosswalk',
            }


def get_unanimous_subspecies_ring(entries, ring_index):
    """Return a shared non-Unknown ring only if every known subspecies agrees."""
    if not entries:
        return 'Unknown'

    rings = {entry[ring_index] for entry in entries}
    if len(rings) == 1:
        ring = next(iter(rings))
        if ring != 'Unknown':
            return ring
    return 'Unknown'


def lookup_mimicry(scientific_name, subspecies=None):
    """
    Look up mimicry ring for a given species/subspecies.
    Returns (male_mimicry, female_mimicry) tuple.
    
    Matching priority:
    1. Exact match (species + subspecies)
    2. Species-only fallback
    3. Return ('Unknown', 'Unknown') if no match
    """
    if not scientific_name:
        return ('Unknown', 'Unknown')
    
    sci_name_lower = scientific_name.lower().strip()
    
    # Try exact match first (species + subspecies)
    if subspecies:
        ssp_lower = str(subspecies).lower().strip()
        key = (sci_name_lower, ssp_lower)
        if key in MIMICRY_LOOKUP:
            return MIMICRY_LOOKUP[key]
    
    # Fallback to species-only match
    species_key = (sci_name_lower, None)
    if species_key in MIMICRY_LOOKUP:
        return MIMICRY_LOOKUP[species_key]
    
    return ('Unknown', 'Unknown')


def ring_fields(male, female, sex):
    """Preserve the two alternatives when the specimen's sex cannot select one."""
    sex = normalize_sex(sex)
    if sex in ('male', 'female') or male == female:
        return {'mimicry_ring': female if sex == 'female' else male}
    return {
        'mimicry_ring': 'Sex-dependent',
        'mimicry_ring_male': male,
        'mimicry_ring_female': female,
    }


def lookup_mimicry_assignment(scientific_name, subspecies=None, sex=None):
    """
    Resolve the most specific matching taxon before considering sex.

    When a record names a subspecies NOT listed under that species in Doré's
    classification (Zenodo 5777463):
      - If that subspecies epithet appears under another species in the same
        genus with a different ring (e.g., taxonomic transfers such as
        Pteronymia teresita thabena or Melinaea ethra parallelis), return
        Unknown rather than misassigning the parent species' ring.
      - Otherwise (non-conflicting unlisted subspecies falling back to a
        monotypic or unanimous species entry), record propagated confidence
        (`propagated_unambiguous`) instead of `exact`.
    """
    name = str(scientific_name or '').lower().strip()
    epithet = clean_str(subspecies)
    unlisted_subspecies_fallback = False

    if epithet and (name, epithet.lower()) in MIMICRY_LOOKUP:
        key = (name, epithet.lower())
    else:
        key = (name, None)
        if epithet and key in MIMICRY_LOOKUP:
            ssp_lower = epithet.lower()
            species_rings = MIMICRY_LOOKUP[key]
            genus_lower = name.split()[0] if name else ''
            congener_rings = GENUS_SUBSPECIES_RINGS.get((genus_lower, ssp_lower), {})
            congener_species = f"{genus_lower} {ssp_lower}"
            congener_species_rings = (
                MIMICRY_LOOKUP.get((congener_species, None))
                if congener_species != name
                else None
            )
            has_trinomial_conflict = any(
                other_sci != name and other_rings != species_rings
                for other_sci, other_rings in congener_rings.items()
            )
            has_species_conflict = (
                congener_species_rings is not None and congener_species_rings != species_rings
            )
            if has_trinomial_conflict or has_species_conflict:
                return {
                    'mimicry_ring': 'Unknown',
                    'assignment_level': 'unassigned',
                    'confidence': 'unknown',
                    'source_taxon': None,
                }
            unlisted_subspecies_fallback = True

    if key in MIMICRY_LOOKUP:
        fields = ring_fields(*MIMICRY_LOOKUP[key], sex)
        if fields['mimicry_ring'] != 'Unknown':
            provenance = MIMICRY_PROVENANCE[key]
            if fields['mimicry_ring'] == 'Sex-dependent':
                confidence = 'sex_dependent'
            elif unlisted_subspecies_fallback:
                confidence = 'propagated_unambiguous'
            else:
                confidence = provenance['confidence']
            return {
                **provenance,
                **fields,
                'confidence': confidence,
            }
    return {
        'mimicry_ring': 'Unknown',
        'assignment_level': 'unassigned',
        'confidence': 'unknown',
        'source_taxon': None,
    }


# ══════════════════════════════════════════════════════════════════════════════
# HELPER FUNCTIONS
# ══════════════════════════════════════════════════════════════════════════════

def clean_str(x):
    """Clean a string value: strip whitespace, return None for NaN/empty/NA values."""
    if pd.notna(x) and str(x).strip() not in ['nan', '', 'NA']:
        return str(x).strip()
    return None


def clean_id(series):
    """Normalizes IDs: removes spaces, uppercase, handles NaNs."""
    s = series.astype(str).str.upper().str.strip()
    s = s.replace({'NAN': '', 'NONE': '', 'NA': ''})
    return s


# Values the collection sheet uses in the ID column when a specimen has no CAM ID.
PLACEHOLDER_IDS = {
    '', 'NAN', 'NONE', 'NA', 'N/A', 'NULL', '-', '?', 'UNKNOWN',
    'NOT GIVEN', 'NOT_GIVEN', 'NOTGIVEN', 'NO ID', 'NO_ID', 'NOID',
    'TO BE ASSIGNED', 'TBA', 'PENDING',
}

# Synthetic ids start with this. It can never look like a CAM ID (CAM + digits) or a
# DORE_/GBIF id, so the app can show these records as "No ID".
SYNTHETIC_ID_PREFIX = 'NOID-'


def is_placeholder_id(value):
    """True for a missing ID or a placeholder such as 'NOT GIVEN' or 'Unknown'."""
    if value is None or (not isinstance(value, str) and pd.isna(value)):
        return True
    return str(value).strip().upper() in PLACEHOLDER_IDS


def fill_synthetic_ids(ids, df, source_tag, key_columns):
    """
    Give rows without a real ID a stable, unique synthetic one; real IDs are left as they are.

    The id is NOID-<source_tag>-<10 hex of sha1 over the row's own values in key_columns>,
    so it does not depend on the row's position in the sheet. Rows whose key values are all
    identical get -2, -3, ... in sheet order.
    """
    ids = ids.copy()
    missing = ids.apply(is_placeholder_id)
    seen = {}
    present = [c for c in key_columns if c in df.columns]
    for idx in ids.index[missing]:
        parts = [source_tag]
        for col in present:
            v = df.at[idx, col]
            parts.append('' if v is None or (not isinstance(v, str) and pd.isna(v)) else str(v).strip())
        digest = hashlib.sha1('\x1f'.join(parts).encode('utf-8')).hexdigest()[:10]
        base = f"{SYNTHETIC_ID_PREFIX}{source_tag}-{digest.upper()}"
        n = seen.get(base, 0) + 1
        seen[base] = n
        ids.at[idx] = base if n == 1 else f"{base}-{n}"
    return ids, int(missing.sum())


# Raw sheet columns that identify a specimen row without a CAM ID.
SANGER_ROW_KEY_COLUMNS = [
    'Data_entry_order', 'FieldMark_ID', 'Insectary_ID', 'Tube_1_id', 'Tube_2_id',
    'SPECIES', 'Subspecies_Form', 'Sex', 'Collection_date', 'Collection_time',
    'Collection_location', 'DECIMAL_LATITUDE', 'DECIMAL_LONGITUDE',
]


MIMICRY_CANONICAL_NAMES = {
    'Ticidam': 'Ticida-M',
}


def normalize_mimicry(value):
    """Convert mimicry ring to Title Case and normalize canonical spellings (C5: TICIDAM -> Ticida-M)."""
    if pd.isna(value) or value in ['', 'nan', 'NAN', 'Unknown', 'UNKNOWN']:
        return 'Unknown'
    normalized = str(value).strip().title()
    return MIMICRY_CANONICAL_NAMES.get(normalized, normalized)


def normalize_sex(value):
    """
    Normalize sex values to standard format: 'male', 'female', or None.
    Handles variations like 'male ?', 'female_?', 'Male', 'FEMALE', etc.
    """
    if pd.isna(value) or value in ['', 'nan', 'NAN', 'NA', 'NOT_COLLECTED', 'Unknown', 'UNKNOWN']:
        return None

    value_lower = str(value).lower().strip()

    # Check for female (check first to avoid 'female' matching 'male')
    if 'female' in value_lower or value_lower == 'f':
        return 'female'
    # Check for male
    elif 'male' in value_lower or value_lower == 'm':
        return 'male'
    # Hermaphrodite (rare but included in Darwin Core)
    elif 'hermaphrodite' in value_lower:
        return 'hermaphrodite'
    else:
        return None


# Offline, specimen-level evidence. See refresh_sequencing_evidence.py.
_SEQUENCING = json.loads(Path(__file__).with_name("sequencing_evidence.json").read_text())
_MANIFEST_IDS = set(_SEQUENCING['manifest'])
_POSITIVE_YIELD = _SEQUENCING['positive_yield']
# An authorised local refresh can include the complete manifest without
# publishing the private list of identifiers in the repository.
if os.environ.get('SANGER_KEYCHECK'):
    _keys = json.loads(Path(os.environ['SANGER_KEYCHECK']).read_text())
    if _keys['timestamp'] != _SEQUENCING['manifest_snapshot']:
        raise ValueError('Sanger manifest and public evidence dates differ')
    _MANIFEST_IDS.update(set(_keys['manifest']).intersection(_keys['collection']))


WET_PRESERVATION_MEDIA = frozenset({
    'flash frozen',
    'ethanol',
    'dmso buffer',
    'dmso',
    'rnalater',
    'methanol',
    'allprotect & rnalater',
    'ethanol & flash frozen',
    'dmso buffer & flash frozen',
})
RELEASED_COLLECT_VALUES = frozenset({'mark_released', 'released_unmarked'})


def determine_sequencing_status(row):
    """Return the strongest evidence available. Absent yield is not a negative result."""
    tolid = str(row.get('ToLID', '')).strip()
    run = _POSITIVE_YIELD.get(tolid)
    if run and run[0] == str(row.get('SPECIES', '')).strip():
        return 'Sequenced'
    cam = clean_str(row.get('CAM_ID')) or clean_str(row.get('CAM_ID_insectary'))
    if tolid in _MANIFEST_IDS or cam in _SEQUENCING['manifest_records'] or any(
        re.fullmatch(r'MEIER_[0-9]+', str(row.get(f'Tube_{i}_manifest', '')).strip())
        for i in range(1, 5)
    ):
        return 'Manifest only'
    for i in range(1, 5):
        tissue = str(row.get(f'Tube_{i}_tissue', '')).strip().upper()
        if tissue not in {'', 'NA', 'N/A', 'NAN', 'NONE', 'NULL', '<NA>', 'UNKNOWN',
                          'NOT_COLLECTED', 'NOT_PROVIDED', 'NOT_APPLICABLE'}:
            return 'Tissue only'
    medium = str(row.get('Preservation_medium', '')).strip().lower()
    release_collect = str(row.get('Release_Collect', '')).strip().lower()
    if medium in WET_PRESERVATION_MEDIA and release_collect not in RELEASED_COLLECT_VALUES:
        return 'Tissue only'
    return 'Unverified'


def sequencing_fields(row):
    status = determine_sequencing_status(row)
    fields = {'sequencing_status': status}
    if status == 'Sequenced':
        tolid = str(row['ToLID']).strip()
        fields.update(sequencing_tolid=tolid, sequencing_url=_POSITIVE_YIELD[tolid][1])
    return fields


def sanger_ids(df):
    if 'CAM_ID' in df:
        ids = df['CAM_ID']
        if 'CAM_ID_insectary' in df:
            ids = ids.fillna(df['CAM_ID_insectary'])
    else:
        ids = df.iloc[:, 0]
    return fill_synthetic_ids(clean_id(ids), df, 'SANGER', SANGER_ROW_KEY_COLUMNS)


def apply_snapshot(records, collection_csv):
    """Rejoin a frozen Sanger layer without replacing its coordinates, photos or taxonomy."""
    df = pd.read_csv(collection_csv, dtype=str)
    df['id'], _ = sanger_ids(df)
    by_specimen = {}
    for row in df.to_dict('records'):
        try:
            key = (row['id'], float(row['DECIMAL_LATITUDE']), float(row['DECIMAL_LONGITUDE']),
                   clean_str(row.get('Collection_date')))
        except (ValueError, TypeError):
            continue
        fields = sequencing_fields(row)
        if key in by_specimen and by_specimen[key] != fields:
            fields = {'sequencing_status': 'Unverified'}
        by_specimen[key] = fields
    for record in records:
        if record['source'] != SANGER_SOURCE:
            continue
        key = (record['id'], record['lat'], record['lng'], record.get('observation_date'))
        record.pop('sequencing_tolid', None)
        record.pop('sequencing_url', None)
        fields = by_specimen.get(key, {'sequencing_status': 'Unverified'})
        tolid = fields.get('sequencing_tolid')
        if tolid and _POSITIVE_YIELD[tolid][0] not in {
            record.get('scientific_name'),
            record.get('scientific_name_original'),
        }:
            fields = {'sequencing_status': 'Unverified'}
        record.update(fields)


# Higher-rank and placeholder taxonomy constants (aligned with curation/config.py and gbif_download_api.py)
PLACEHOLDER_GENERA = {'Unknown', 'MISSING', 'NOT_FOUND', 'Genus1', 'Genus2'}
PLACEHOLDER_SPECIES = {'species', 'sp.', '(family)', '(tribe)'}
HIGHER_TAXON_RANKS = {
    'GENUS', 'SUBGENUS', 'SUBTRIBE', 'TRIBE', 'SUBFAMILY',
    'FAMILY', 'SUPERFAMILY', 'ORDER', 'CLASS', 'PHYLUM', 'KINGDOM',
}
ABOVE_TRIBE_RANKS = {'SUBFAMILY', 'FAMILY', 'SUPERFAMILY', 'ORDER', 'CLASS', 'PHYLUM', 'KINGDOM'}
ABOVE_FAMILY_RANKS = {'SUPERFAMILY', 'ORDER', 'CLASS', 'PHYLUM', 'KINGDOM'}


def normalize_taxon_rank(value):
    """Normalize explicit taxon_rank to uppercase Darwin Core text, or None if absent."""
    cleaned = clean_str(value)
    if not cleaned:
        return None
    upper = cleaned.upper()
    if upper in {'NONE', 'NULL', 'UNKNOWN'}:
        return None
    return upper


def is_species_level_row(row):
    """True only when a row represents a species/infraspecific taxon, not a genus/higher-rank placeholder."""
    rank = normalize_taxon_rank(row.get('taxon_rank'))
    if rank in HIGHER_TAXON_RANKS:
        return False

    # Legacy unranked safeguard matching src/utils/taxonRank.js:
    # curation flagged higher_rank_only on an unranked row (e.g. old "Epityches d'Almeida, 1938").
    curation_status = clean_str(row.get('curation_status'))
    if not rank and curation_status and curation_status.lower() == 'higher_rank_only':
        return False

    sci_name = clean_str(row.get('scientific_name'))
    if not sci_name or sci_name.lower() == 'unknown species':
        return False

    parts = sci_name.split()
    has_genus_key = 'genus' in row
    has_species_key = 'species' in row
    genus = clean_str(row.get('genus')) if has_genus_key else None
    species = clean_str(row.get('species')) if has_species_key else None

    if has_genus_key:
        # A failed collection genus lookup need not invalidate a complete binomial.
        if genus in {'NOT_FOUND', 'Unknown'} and len(parts) == 2 and parts[1] == species:
            genus = parts[0]
        if not genus or genus in PLACEHOLDER_GENERA:
            return False
    elif parts[0] in PLACEHOLDER_GENERA:
        return False

    if has_species_key:
        if not species or species in PLACEHOLDER_SPECIES:
            return False
    elif len(parts) < 2 or parts[1] in PLACEHOLDER_SPECIES:
        return False

    return True


def count_species_and_genera(df):
    """Compute species and genus counts without counting genus-only, higher-rank, or placeholder rows as species."""
    if df is None or df.empty:
        return {
            'total_records': 0,
            'species_level_records': 0,
            'higher_rank_records': 0,
            'unique_species': 0,
            'unique_genera': 0,
        }

    species_mask = df.apply(is_species_level_row, axis=1)
    unique_species = int(df.loc[species_mask, 'scientific_name'].apply(clean_str).dropna().nunique())

    if 'genus' in df.columns:
        genera = df['genus'].apply(clean_str).dropna()
        unique_genera = int(genera[~genera.isin(PLACEHOLDER_GENERA)].nunique())
    else:
        unique_genera = 0

    species_level_records = int(species_mask.sum())
    total_records = int(len(df))
    return {
        'total_records': total_records,
        'species_level_records': species_level_records,
        'higher_rank_records': total_records - species_level_records,
        'unique_species': unique_species,
        'unique_genera': unique_genera,
    }


def get_mimicry_for_row(row):
    """Look up the relevant mimicry ring for a DataFrame row using Dore data."""
    return get_mimicry_assignment_for_row(row)['mimicry_ring']


def get_mimicry_assignment_for_row(row):
    """Look up mimicry ring and assignment provenance for a DataFrame row."""
    in_scope = is_species_level_row(row) if row.get('tribe') is None else in_mimicry_scope(row)
    if not in_scope:
        return {
            'mimicry_ring': 'Unknown',
            'assignment_level': 'unassigned',
            'confidence': 'unknown',
            'source_taxon': None,
        }
    sci_name = row.get('scientific_name', '')
    subspecies = row.get('subspecies')
    sex = row.get('sex')
    return lookup_mimicry_assignment(sci_name, subspecies, sex)


# The curated target and its original label must agree with the reviewed
# transition. In particular, a Thyridia aedesia record labelled melantho
# cannot be resolved by the name match alone. Targets checked against
# https://www.butterfliesofamerica.com/L/Nymphalidae.htm and the Doré workbook.
REVIEWED_SYNONYMS = {
    'Mechanitis polymnia lycidice', 'Thyridia psidii aedesia',
    'Thyridia psidii melantho', 'Callithomia alexirrhoe zeuxippe',
    'Napeogenes inachia sulphurina', 'Napeogenes tolosa amara',
    'Hypothyris lycaste dionaea', 'Hyposcada virginiana adelphina',
}
REVIEWED_SYNONYM_ORIGINALS = {
    'Thyridia psidii aedesia': {'Thyridia aedessa'},
}
REVIEWED_SPELLINGS = {
    'Mechanitis lysimnia nesaea': 'neseaea',
    'Ithomia salapia aquinia': 'aquina',
    'Melinaea satevis cydon': 'cydo',
}


def reconcile_map_record(row):
    """Repair a legacy rank or rejoin an audited label after curation, in place."""
    name = row.get('scientific_name')
    if (name == "Epityches d'Almeida, 1938" and row.get('genus') == 'Epityches'
            and row.get('curation_status') == 'higher_rank_only' and not row.get('subspecies')):
        row.update(scientific_name_original=name, scientific_name='Epityches sp.',
                   species='sp.', taxon_rank='GENUS')
        return True

    ssp = row.get('subspecies')
    if not ssp or row.get('mimicry_ring') != 'Unknown' or not is_species_level_row(row):
        return False

    # Older builds let frequency-based typo detection merge these two valid
    # names. Restore the publisher's epithet before consulting Doré.
    restored = (name == 'Greta andromica' and ssp == 'andromica'
                and row.get('subspecies_original') == 'dromica'
                and row.get('curation_basis') == 'Typo Detection')
    if restored:
        row.update(subspecies='dromica', subspecies_before_reconciliation=ssp,
                   curation_basis='Butterflies of America')
        ssp = 'dromica'

    key = (name.lower(), ssp.lower())
    rings = MIMICRY_LOOKUP.get(key)
    if not rings or 'Unknown' in rings or rings[0] != rings[1]:
        return restored
    provenance = MIMICRY_PROVENANCE[key]
    level = provenance['assignment_level']
    if level != 'exact_subspecies_crosswalk':
        taxon = f'{name} {ssp}'
        expected_originals = {f"{row.get('genus')} {ssp}"} | REVIEWED_SYNONYM_ORIGINALS.get(taxon, set())
        synonym = (taxon in REVIEWED_SYNONYMS
                   and row.get('curation_status') in {'synonym_resolved', 'corrected_literature'}
                   and row.get('scientific_name_original') in expected_originals)
        spelling = (taxon in REVIEWED_SPELLINGS and row.get('curation_basis') == 'Typo Detection'
                    and row.get('subspecies_original') == REVIEWED_SPELLINGS[taxon])
        if not (synonym or spelling):
            return restored
        # Older curation joined the accepted trinomial and the source
        # epithet twice, or left the pre-correction spelling in curated_name.
        if row.get('curated_name') != taxon:
            row['curated_name_before_reconciliation'] = row.get('curated_name')
            row['curated_name'] = taxon
        level = 'exact_subspecies_post_curation'

    row.update(mimicry_ring=rings[0], mimicry_assignment_level=level,
               mimicry_assignment_confidence=provenance['confidence'],
               mimicry_source_taxon=provenance['source_taxon'])
    return True


def assign_post_curation_mimicry(rec):
    """Assign mimicry ring after prep-time backbone curation, with pre-rename fallback.

    Runs only on non-Doré species-level records of Ithomiini and Heliconiini s.s.:
      1. Look up the post-curation canonical `(scientific_name, subspecies, sex)`.
      2. If Unknown and the record was renamed, fall back to the pre-rename
         `(scientific_name_original, subspecies_original or subspecies, sex)` so
         no valid ring is lost when Doré's 2021 table indexes an older name.
    Returns True if a non-Unknown ring was assigned/updated, False otherwise.
    """
    if rec.get("source") == DORE_SOURCE or not in_mimicry_scope(rec):
        return False

    cur_sci = " ".join(str(rec.get("scientific_name") or "").split())
    cur_ssp = clean_str(rec.get("subspecies"))
    sex = rec.get("sex")

    assign = lookup_mimicry_assignment(cur_sci, cur_ssp, sex)
    if assign["mimicry_ring"] == "Unknown":
        orig_sci = clean_str(rec.get("scientific_name_original"))
        orig_ssp = clean_str(rec.get("subspecies_original"))
        if orig_sci or orig_ssp:
            fb_sci = orig_sci or cur_sci
            fb_ssp = orig_ssp if orig_ssp is not None else cur_ssp
            fb_assign = lookup_mimicry_assignment(fb_sci, fb_ssp, sex)
            if fb_assign["mimicry_ring"] == "Unknown" and orig_sci and orig_ssp and cur_ssp and orig_ssp != cur_ssp:
                fb_assign = lookup_mimicry_assignment(orig_sci, cur_ssp, sex)
            if fb_assign["mimicry_ring"] != "Unknown":
                assign = fb_assign

    if assign["mimicry_ring"] == "Unknown":
        return False

    rec.update(
        mimicry_ring=assign["mimicry_ring"],
        mimicry_assignment_level=assign["assignment_level"],
        mimicry_assignment_confidence=assign["confidence"],
        mimicry_source_taxon=assign["source_taxon"],
    )
    if "mimicry_ring_male" in assign:
        rec["mimicry_ring_male"] = assign["mimicry_ring_male"]
        rec["mimicry_ring_female"] = assign["mimicry_ring_female"]
    else:
        rec.pop("mimicry_ring_male", None)
        rec.pop("mimicry_ring_female", None)
    return True


def load_display_name_rules(name_corr_path=None):
    """Load old_name -> current_name rules from taxonomy_search_aliases.json (or a custom alias JSON)."""
    path = Path(name_corr_path) if name_corr_path else (Path(__file__).resolve().parents[1] / OUTPUT_DIR / "taxonomy_search_aliases.json")
    display_rules = {}
    if path.exists():
        payload = json.loads(path.read_text(encoding="utf-8"))
        entries = payload.get("aliases") if "aliases" in payload else payload.get("corrections", [])
        for entry in entries:
            old_n = " ".join(str(entry.get("old_name") or "").split())
            cur_n = " ".join(str(entry.get("current_name") or "").split())
            if old_n and cur_n and old_n != cur_n:
                display_rules[old_n] = cur_n
    return display_rules


def apply_display_rule_mimicry(rec, display_rules):
    """
    C1 pipeline-order fix: evaluate mimicry lookup against the post-display-rule
    taxon for non-Doré species-level records of Ithomiini and Heliconiini s.s.
    without mutating stored source names.

    Intentional fallback: if the target display name has no lookup entry in
    Zenodo 5777463 (e.g., Placidina euryanassa -> Pagyris euryanassa, where
    Doré's classification indexes the older genus Placidina), this function
    returns False and retains the valid ring already resolved under the
    pre-rename synonym rather than blanking it to Unknown.
    """
    if not display_rules:
        return False
    if rec.get("source") == DORE_SOURCE or not in_mimicry_scope(rec):
        return False
    sci = " ".join(str(rec.get("scientific_name") or "").split())
    ssp = " ".join(str(rec.get("subspecies") or "").split())
    if ssp in ("", "Unknown", "NA", "nan", "None", sci):
        ssp = ""
    key = f"{sci} {ssp}" if ssp else sci
    target = display_rules.get(key)
    if not target:
        return False
    parts = target.split()
    if len(parts) < 2:
        return False
    assign = lookup_mimicry_assignment(
        f"{parts[0]} {parts[1]}",
        parts[2] if len(parts) >= 3 else None,
        rec.get("sex"),
    )
    if assign["mimicry_ring"] == "Unknown":
        return False
    rec.update(
        mimicry_ring=assign["mimicry_ring"],
        mimicry_assignment_level=assign["assignment_level"],
        mimicry_assignment_confidence=assign["confidence"],
        mimicry_source_taxon=assign["source_taxon"],
    )
    if "mimicry_ring_male" in assign:
        rec["mimicry_ring_male"] = assign["mimicry_ring_male"]
        rec["mimicry_ring_female"] = assign["mimicry_ring_female"]
    else:
        rec.pop("mimicry_ring_male", None)
        rec.pop("mimicry_ring_female", None)
    return True


# ══════════════════════════════════════════════════════════════════════════════
# DATA LOADERS
# ══════════════════════════════════════════════════════════════════════════════

def load_local_data(cache_dir=None, expected_rows=EXPECTED_DORE_RECORDS):
    """
    Load and process public CC-BY-4.0 Doré et al. Zenodo datasets:
      - Grid-cell occurrences (10.5281/zenodo.5777452, 19,271 species-level rows)
      - Subspecies mimicry classification (10.5281/zenodo.5777463, 1,511 rows)

    Fails closed if either archive cannot be verified/loaded or if the grid-cell
    count does not match `expected_rows` (default 19,271).
    """
    print(">> Loading Public Zenodo Doré et al. Data (5777452 + 5777463)...")

    paths = ensure_dore_public_data(cache_dir=cache_dir)
    df = pd.read_excel(paths["grid_xlsx"], sheet_name=DORE_GRID_SHEET)
    print(f"   Loaded {len(df):,} grid-cell records from Zenodo 5777452")

    # Build scientific name from Genus + Species
    df['genus'] = df['Genus'].astype(str).str.strip()
    df['species'] = df['Species'].astype(str).str.strip()  # Just the epithet
    df['scientific_name'] = df['genus'] + ' ' + df['species']

    # Public Zenodo 5777452 is species-level (no Sub.species column); preserve if present in synthetic tests
    if 'Sub.species' in df.columns:
        df['subspecies'] = df['Sub.species'].apply(clean_str)
    elif 'Subspecies' in df.columns:
        df['subspecies'] = df['Subspecies'].apply(clean_str)
    else:
        df['subspecies'] = None

    # All Ithomiini are in Nymphalidae family
    df['family'] = 'Nymphalidae'
    df['tribe'] = 'Ithomiini'

    # Coordinates
    df['lat'] = pd.to_numeric(df['Latitude'], errors='coerce')
    df['lng'] = pd.to_numeric(df['Longitude'], errors='coerce')

    df['mimicry_assignment_level'] = 'dore_record'
    df['mimicry_assignment_confidence'] = 'source'
    df['mimicry_source_taxon'] = (
        df['scientific_name']
        + df['subspecies'].apply(lambda ssp: f" {ssp}" if ssp else "")
    )

    # Metadata
    df['source'] = DORE_SOURCE
    df['sequencing_status'] = "Published"
    df['image_url'] = None
    df['country'] = df['Country']

    # Generate ID
    df['id'] = 'DORE_' + df['ID_obs'].astype(str)

    # Collection location and observation date
    if 'Locality' in df.columns:
        df['collection_location'] = df['Locality'].apply(clean_str)
    else:
        df['collection_location'] = None

    date_col = None
    for col_name in ['Date', 'Collection_date', 'Year', 'Event_date']:
        if col_name in df.columns:
            date_col = col_name
            break

    if date_col:
        df['observation_date'] = df[date_col].apply(clean_str)
    else:
        df['observation_date'] = None

    # Sex field - check if Dore has individual sex data
    if 'Sex' in df.columns:
        df['sex'] = df['Sex'].apply(normalize_sex)
    else:
        df['sex'] = None

    # The two columns describe patterns, not the sex of a record.
    rings = pd.DataFrame([
        ring_fields(normalize_mimicry(m), normalize_mimicry(f), sex)
        for m, f, sex in zip(df['M.mimicry'], df['F.mimicry'], df['sex'])
    ], index=df.index)
    for column in ('mimicry_ring', 'mimicry_ring_male', 'mimicry_ring_female'):
        df[column] = rings.get(column)

    # Published dataset — no coordinate uncertainty or explicit GBIF rank metadata
    df['coordinate_uncertainty'] = None
    df['taxon_rank'] = None

    # Select final columns
    result = df[[
        'id', 'scientific_name', 'genus', 'species', 'subspecies',
        'taxon_rank', 'family', 'tribe', 'lat', 'lng', 'mimicry_ring',
        'mimicry_ring_male', 'mimicry_ring_female',
        'mimicry_assignment_level', 'mimicry_assignment_confidence',
        'mimicry_source_taxon',
        'sequencing_status', 'source', 'image_url', 'country',
        'collection_location', 'observation_date', 'sex',
        'coordinate_uncertainty'
    ]].copy()

    # Drop rows without coordinates
    result = result.dropna(subset=['lat', 'lng'])
    print(f"   Output: {len(result):,} records with coordinates")

    if expected_rows is not None and len(result) != expected_rows:
        raise RuntimeError(
            f"Doré Zenodo 5777452 row count mismatch: got {len(result)}, expected {expected_rows}"
        )

    # Build subspecies mimicry lookup from public Zenodo 5777463 BEFORE returning
    mimicry_df = pd.read_excel(paths["mimicry_xlsx"], sheet_name=DORE_MIMICRY_SHEET)
    build_mimicry_lookup(mimicry_df)

    return result


VALID_DORE_CURATION_STATUSES = {
    "verified",
    "verified_nominotypical",
    "verified_literature",
    "synonym_resolved",
    "spelling_corrected",
    "dore_crosswalk_resolved",
    "corrected_literature",
    "provisional",
    "retained_color_form",
    "subspecies_unresolved",
    "higher_rank_only",
    "not_curated",
    "not_found",
}


def _require_nonempty_str(value, field_name, context):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Invalid Doré curation decision for {context}: '{field_name}' must be a non-empty string")


def load_dore_curation_decisions(decisions_path=None):
    """
    Load and strictly validate the reviewed species-level curation decision
    table for Zenodo 5777452. Fails loud on missing, malformed, or schema-invalid
    metadata/entries so deploy builds never emit incomplete or fabricated metadata.
    """
    path = Path(decisions_path) if decisions_path else DORE_CURATION_DECISIONS_PATH
    if not path.exists():
        raise FileNotFoundError(f"Missing Doré curation decisions table: {path}")
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Malformed JSON in {path}: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError(f"Invalid Doré curation decisions table (expected JSON object): {path}")

    if payload.get("source_doi") != "10.5281/zenodo.5777452":
        raise ValueError(
            f"Invalid Doré curation decisions metadata in {path}: unexpected source_doi={payload.get('source_doi')!r}"
        )
    if payload.get("spatial_check") != DORE_SPATIAL_CHECK:
        raise ValueError(
            f"Invalid Doré curation decisions metadata in {path}: unexpected spatial_check={payload.get('spatial_check')!r}"
        )

    decisions = payload.get("decisions")
    if not isinstance(decisions, dict) or not decisions:
        raise ValueError(f"Invalid Doré curation decisions table (missing 'decisions' map): {path}")
    species_count = payload.get("species_count")
    if isinstance(species_count, bool) or not isinstance(species_count, int) or species_count != len(decisions):
        raise ValueError(
            f"Invalid Doré curation decisions metadata in {path}: species_count={species_count!r} != {len(decisions)}"
        )

    for orig_sci, entry in decisions.items():
        if not isinstance(orig_sci, str) or not orig_sci.strip():
            raise ValueError(f"Invalid Doré curation decision key in {path}: {orig_sci!r}")
        if not isinstance(entry, dict):
            raise ValueError(f"Invalid Doré curation decision for {orig_sci!r}: expected object")
        _require_nonempty_str(entry.get("scientific_name"), "scientific_name", orig_sci)
        _require_nonempty_str(entry.get("genus"), "genus", orig_sci)
        _require_nonempty_str(entry.get("species"), "species", orig_sci)

        status = entry.get("curation_status")
        if status not in VALID_DORE_CURATION_STATUSES:
            raise ValueError(
                f"Invalid Doré curation decision for {orig_sci!r}: unrecognized curation_status={status!r}"
            )

        if "subspecies" not in entry:
            raise ValueError(
                f"Invalid Doré curation decision for {orig_sci!r}: missing required 'subspecies' key"
            )
        subspecies = entry["subspecies"]
        if subspecies is not None:
            _require_nonempty_str(subspecies, "subspecies", orig_sci)

        sci_orig = entry.get("scientific_name_original")
        if sci_orig is not None:
            _require_nonempty_str(sci_orig, "scientific_name_original", orig_sci)

        ssp_orig = entry.get("subspecies_original")
        if ssp_orig is not None:
            _require_nonempty_str(ssp_orig, "subspecies_original", orig_sci)

        taxon_status = entry.get("taxon_status")
        if taxon_status is not None:
            _require_nonempty_str(taxon_status, "taxon_status", orig_sci)

        name_corr = entry.get("name_correction")
        if name_corr is not None:
            if not isinstance(name_corr, dict):
                raise ValueError(f"Invalid Doré curation decision for {orig_sci!r}: 'name_correction' must be an object")
            _require_nonempty_str(name_corr.get("recorded_as"), "name_correction.recorded_as", orig_sci)
            _require_nonempty_str(name_corr.get("reference"), "name_correction.reference", orig_sci)

        lit_action = entry.get("literature_action")
        if lit_action is not None:
            _require_nonempty_str(lit_action, "literature_action", orig_sci)

        if status != "not_curated":
            curated_name = entry.get("curated_name")
            if status in {"higher_rank_only", "not_found"}:
                if curated_name is not None:
                    _require_nonempty_str(curated_name, "curated_name", orig_sci)
            else:
                _require_nonempty_str(curated_name, "curated_name", orig_sci)
            if status != "not_found":
                _require_nonempty_str(entry.get("curation_basis"), "curation_basis", orig_sci)

    return decisions


def build_dore_public_layer(output_path=None, cache_dir=None, decisions_path=None):
    """
    Build the gitignored public/data/map_points_dore.json layer directly from
    verified public CC-BY-4.0 Zenodo 5777452 and the tracked species-level
    curation decision table (`scripts/dore_curation_decisions.json`).

    Emits the exact same schema, curation metadata (including `subspecies` when
    synonym resolution promotes a species to a subspecies, e.g. Mechanitis
    macrinus -> Mechanitis lysimnia macrinus), and spatial flag
    (`Not checked (0.25° grid centroid)`) as the full curation pipeline so
    `update_data.yml` and `deploy.yml` produce identical outputs.
    """
    decisions = load_dore_curation_decisions(decisions_path=decisions_path)
    df = load_local_data(cache_dir=cache_dir, expected_rows=EXPECTED_DORE_RECORDS)
    df = finalize_merged_dataframe(df)
    df['spatial_check'] = DORE_SPATIAL_CHECK

    records = serialize_records_for_json(df)
    if len(records) != EXPECTED_DORE_RECORDS:
        raise RuntimeError(
            f"Expected {EXPECTED_DORE_RECORDS} Doré records, got {len(records)}"
        )

    missing_taxa = sorted({rec["scientific_name"] for rec in records if rec["scientific_name"] not in decisions})
    if missing_taxa:
        raise ValueError(
            f"Unreviewed Doré taxa missing from curation decisions table ({len(missing_taxa)}): "
            f"{', '.join(missing_taxa[:10])}"
        )

    for rec in records:
        orig_sci = rec["scientific_name"]
        entry = decisions[orig_sci]
        rec["scientific_name"] = entry["scientific_name"]
        rec["genus"] = entry["genus"]
        rec["species"] = entry["species"]
        rec["subspecies"] = entry.get("subspecies")
        if entry.get("scientific_name_original"):
            rec["scientific_name_original"] = entry["scientific_name_original"]
        if entry.get("subspecies_original"):
            rec["subspecies_original"] = entry["subspecies_original"]
        rec["curation_status"] = entry["curation_status"]
        if "curated_name" in entry:
            rec["curated_name"] = entry["curated_name"]
        if "curation_basis" in entry:
            rec["curation_basis"] = entry["curation_basis"]
        if "taxon_status" in entry:
            rec["taxon_status"] = entry["taxon_status"]
        if "name_correction" in entry:
            rec["name_correction"] = entry["name_correction"]
        if "literature_action" in entry:
            rec["literature_action"] = entry["literature_action"]

    dest = Path(output_path) if output_path else (Path(__file__).resolve().parents[1] / OUTPUT_DIR / "map_points_dore.json")
    dest.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(records, separators=(",", ":"), ensure_ascii=False, allow_nan=False, default=str)
    dest.write_text(payload, encoding="utf-8")
    print(f">> Built public Zenodo Doré layer: {len(records):,} rows -> {dest} ({dest.stat().st_size:,} bytes)")
    return dest


# Exact accepted Catalogue of Life matches for missing collection labels.
# Keep the usage keys alongside the names for future checklist review.
COL_COLLECTION_MATCHES = {
    "Cithaerias aurora": ("VLVY", "Nymphalidae", "Haeterini"),
    "Melinaea ludovica": ("3ZFF9", "Nymphalidae", "Ithomiini"),
    "Eresia quintilla": ("6GH4S", "Nymphalidae", "Melitaeini"),
    "Eresia mimas": ("6GH56", "Nymphalidae", "Melitaeini"),
    "Notophyson heliconides": ("47XRH", "Erebidae", "Arctiini"),
    "Dysschema buckleyi": ("6DSH5", "Erebidae", "Arctiini"),
    "Dioptis pallene": ("36BRG", "Notodontidae", None),
    "Dioptis charon": ("36BR3", "Notodontidae", None),
    "Agyrtidia uranophila": ("BBVG", "Erebidae", None),
    "Gazera heliconioides": ("3FG3S", "Castniidae", None),
}


def resolve_collection_taxonomy(frame):
    """Only fill missing labels on audited exact matches, preserving other taxa."""
    for field in ("family", "tribe"):
        frame[field] = frame[field].replace({"NOT_FOUND": None, "NA": None})
    for name, (_, family, tribe) in COL_COLLECTION_MATCHES.items():
        match = frame["scientific_name"].eq(name)
        for field, label in [("family", family), ("tribe", tribe), ("genus", name.split()[0])]:
            missing = frame[field].isna() | frame[field].isin(["NOT_FOUND", "Unknown"])
            if label:
                frame.loc[match & missing, field] = label


def sanger_photos_by_id(photos):
    """Prefer the canonical CAM…d.jpg / CAM…v.jpg over copies and numbered retakes."""
    by_id = {}
    for name, url in photos[['Name', 'URL']].itertuples(index=False, name=None):
        name = str(name).strip().lower()
        cam = re.search(r'cam\d+', name)
        file_id = re.search(r'(?:/file/d/|[?&]id=)([\w-]+)', str(url))
        if not cam or not file_id or re.search(r'\.(orf|cr2|nef|arw)$', name):
            continue
        proxy = f"https://wsrv.nl/?url=https://drive.google.com/uc?id={file_id[1]}&w=400&output=webp"
        files = by_id.setdefault(cam[0].upper(), {})
        files.setdefault('first', proxy)
        side = re.fullmatch(r'(?:\.\d+)?[_ -]?(dorsal|ventral|d|v)(?:[ _-]*\(?\d+\)?)?\.(?:jpe?g|png|webp)', name[cam.end():])
        if side:
            key = side[1][0]
            if name != f"{cam[0]}{key}.jpg":
                key += '_alt'
            files.setdefault(key, proxy)

    result = {}
    for cam, files in by_id.items():
        dorsal = files.get('d') or files.get('d_alt')
        ventral = files.get('v') or files.get('v_alt')
        record = {'image_url': dorsal or ventral or files['first']}
        if ventral and not dorsal:
            record['image_side'] = 'ventral'
        elif ventral and ventral != dorsal:
            record['ventral_image_url'] = ventral
        result[cam] = record
    return result


def load_sanger_data():
    """Load and process the Sanger Institute Google Sheets data."""
    print(">> Loading Sanger (Google Sheets) Data...")
    
    try:
        # Reuse local Collection_data CSV from public ToLQC refresh when present;
        # otherwise download live from Google Sheets.
        local_collection = os.environ.get("COLLECTION_DATA_CSV")
        if local_collection and os.path.isfile(local_collection):
            print(f"   Reading Collection_data from local CSV: {local_collection}")
            df_col = pd.read_csv(local_collection, dtype=str)
        else:
            df_col = pd.read_csv(get_google_export_url(SHEET_GIDS["Collection_data"]), dtype=str)
        df_photo = pd.read_csv(get_google_export_url(SHEET_GIDS["Photo_links"]), dtype=str)
        print(f"   Downloaded {len(df_col)} collection records, {len(df_photo)} photo links")
        
        # ── ID Selection (prioritize CAM_ID, fallback to CAM_ID_insectary) ──
        df_col['clean_id'], n_synthetic = sanger_ids(df_col)
        print(f"   {n_synthetic} rows without a CAM ID got a synthetic {SYNTHETIC_ID_PREFIX}SANGER-... id")
        real = df_col.loc[~df_col['clean_id'].str.startswith(SYNTHETIC_ID_PREFIX), 'clean_id']
        repeated = sorted(real[real.duplicated(keep=False)].unique())
        if repeated:
            print(f"   WARNING: {len(repeated)} CAM IDs appear on more than one row (kept, report to the team): {', '.join(repeated[:20])}")
        
        photo_map = sanger_photos_by_id(df_photo)
        for field in ('image_url', 'ventral_image_url', 'image_side'):
            df_col[field] = df_col['clean_id'].map(lambda cam: photo_map.get(cam, {}).get(field))

        # ── Process Collection Data ──
        evidence = pd.DataFrame([sequencing_fields(row) for row in df_col.to_dict('records')])
        for field in ('sequencing_status', 'sequencing_tolid', 'sequencing_url'):
            df_col[field] = evidence.get(field)
        
        # Taxonomy fields (from Google Sheets columns)
        # Never invent family/tribe defaults on placeholder or non-Nymphalidae rows.
        raw_family = df_col.get(' Family', df_col.get('Family', pd.Series([None] * len(df_col))))
        df_col['family'] = raw_family.apply(clean_str)

        raw_tribe = df_col.get('Tribe', pd.Series([None] * len(df_col)))
        df_col['tribe'] = raw_tribe.apply(clean_str)

        df_col['genus'] = df_col.get('Genus', pd.Series(['Unknown'] * len(df_col)))
        df_col['genus'] = df_col['genus'].fillna('Unknown')

        # Scientific name (full binomial from SPECIES column)
        df_col['scientific_name'] = df_col.get('SPECIES', pd.Series(['Unknown species'] * len(df_col)))
        df_col['scientific_name'] = df_col['scientific_name'].fillna('Unknown species')

        resolve_collection_taxonomy(df_col)

        # Extract species epithet from scientific name
        df_col['species'] = df_col['scientific_name'].apply(
            lambda x: str(x).split()[1] if pd.notna(x) and len(str(x).split()) > 1 else 'sp.'
        )

        # Preserve explicit taxon_rank if present; otherwise None (no collision with missing-rank rows)
        df_col['taxon_rank'] = None
        
        # Subspecies
        df_col['subspecies'] = df_col.get('Subspecies_Form', pd.Series([None] * len(df_col)))
        df_col['subspecies'] = df_col['subspecies'].apply(clean_str)

        # Sex from Sanger data (normalize before mimicry lookup)
        if 'Sex' in df_col.columns:
            df_col['sex'] = df_col['Sex'].apply(normalize_sex)
            sex_counts = df_col['sex'].value_counts(dropna=False)
            print(f"   Sex distribution: {sex_counts.to_dict()}")
        else:
            df_col['sex'] = None
            print("   No Sex column found in Sanger data")
        
        # Coordinates (try multiple column names)
        if 'DECIMAL_LATITUDE' in df_col.columns:
            df_col['lat'] = pd.to_numeric(df_col['DECIMAL_LATITUDE'], errors='coerce')
            df_col['lng'] = pd.to_numeric(df_col['DECIMAL_LONGITUDE'], errors='coerce')
        elif 'Latitude' in df_col.columns:
            df_col['lat'] = pd.to_numeric(df_col['Latitude'], errors='coerce')
            df_col['lng'] = pd.to_numeric(df_col['Longitude'], errors='coerce')
        else:
            df_col['lat'] = None
            df_col['lng'] = None
        
        # ═══════════════════════════════════════════════════════════════════
        # MIMICRY RING LOOKUP (from Dore database)
        # ═══════════════════════════════════════════════════════════════════
        print("   Applying mimicry ring lookup from Dore database...")

        mimicry_records = [get_mimicry_assignment_for_row(r) for r in df_col.to_dict('records')]
        mimicry_assignments = (
            pd.DataFrame(mimicry_records, index=df_col.index)
            if mimicry_records
            else pd.DataFrame(
                columns=['mimicry_ring', 'mimicry_ring_male', 'mimicry_ring_female',
                         'assignment_level', 'confidence', 'source_taxon'],
                index=df_col.index,
            )
        )
        for column in ('mimicry_ring', 'mimicry_ring_male', 'mimicry_ring_female'):
            df_col[column] = mimicry_assignments.get(column)
        df_col['mimicry_assignment_level'] = mimicry_assignments['assignment_level']
        df_col['mimicry_assignment_confidence'] = mimicry_assignments['confidence']
        df_col['mimicry_source_taxon'] = mimicry_assignments['source_taxon']
        
        matched = (df_col['mimicry_ring'] != 'Unknown').sum()
        print(f"   Mimicry ring matched for {matched}/{len(df_col)} records")
        
        # Metadata
        df_col['source'] = 'Sanger Institute'
        df_col['country'] = df_col.get('Country', pd.Series([None] * len(df_col)))
        df_col['id'] = df_col['clean_id']

        # Collection location from Sanger data
        if 'Collection_location' in df_col.columns:
            df_col['collection_location'] = df_col['Collection_location'].apply(clean_str)
        elif 'Locality' in df_col.columns:
            df_col['collection_location'] = df_col['Locality'].apply(clean_str)
        else:
            df_col['collection_location'] = None

        # Observation date from Sanger data
        if 'Collection_date' in df_col.columns:
            df_col['observation_date'] = df_col['Collection_date'].apply(clean_str)
        elif 'Date' in df_col.columns:
            df_col['observation_date'] = df_col['Date'].apply(clean_str)
        else:
            df_col['observation_date'] = None

        # Sanger Google Sheets data has no coordinate uncertainty
        df_col['coordinate_uncertainty'] = None

        # Select final columns
        result = df_col[[
            'id', 'scientific_name', 'genus', 'species', 'subspecies',
            'taxon_rank', 'family', 'tribe', 'lat', 'lng', 'mimicry_ring',
            'mimicry_ring_male', 'mimicry_ring_female',
            'mimicry_assignment_level', 'mimicry_assignment_confidence',
            'mimicry_source_taxon',
            'sequencing_status', 'sequencing_tolid', 'sequencing_url',
            'source', 'image_url', 'ventral_image_url', 'image_side', 'country',
            'collection_location', 'observation_date', 'sex',
            'coordinate_uncertainty'
        ]].copy()
        
        # Drop rows without coordinates or with empty IDs
        result = result.dropna(subset=['lat', 'lng'])
        result = result[result['id'] != '']
        
        print(f"   Output: {len(result)} records with coordinates")
        return result
        
    except Exception as e:
        print(f"   ERROR loading Sanger data: {e}")
        import traceback
        traceback.print_exc()
        return pd.DataFrame()


def load_gbif_bulk_download():
    """
    Load pre-downloaded GBIF data from gbif_download.py.
    Applies mimicry ring lookup from Dore database.
    Maps basisOfRecord to user-friendly sequencing_status.
    """
    gbif_path = Path(GBIF_BULK_FILE)
    
    if not gbif_path.exists():
        print(f">> GBIF bulk download not found: {gbif_path}")
        print("   Run `python scripts/gbif_download.py` first to download GBIF data.")
        return pd.DataFrame()
    
    print(f">> Loading GBIF bulk download: {gbif_path}")
    
    try:
        with open(gbif_path, encoding='utf-8') as f:
            records = json.load(f)
        
        df = pd.DataFrame(records)
        print(f"   Loaded {len(df):,} GBIF records")
        
        # ═══════════════════════════════════════════════════════════════════
        # MAP BASIS OF RECORD TO STATUS
        # ═══════════════════════════════════════════════════════════════════
        # GBIF basisOfRecord values:
        # - HUMAN_OBSERVATION: iNaturalist/citizen science (like "Research Grade")
        # - PRESERVED_SPECIMEN: Museum specimens
        # - MACHINE_OBSERVATION: Camera trap, etc.
        # - OCCURRENCE: Generic occurrence
        
        status_map = {
            'HUMAN_OBSERVATION': 'Observation',
            'PRESERVED_SPECIMEN': 'Museum Specimen',
            'MACHINE_OBSERVATION': 'Observation',
            'OCCURRENCE': 'GBIF Record',
            'MATERIAL_SAMPLE': 'Museum Specimen',
            'LIVING_SPECIMEN': 'Living Specimen',
        }
        
        if 'basis_of_record' in df.columns:
            df['sequencing_status'] = df['basis_of_record'].map(status_map).fillna('GBIF Record')
        else:
            df['sequencing_status'] = 'GBIF Record'
        
        # ═══════════════════════════════════════════════════════════════════
        # CLEAN SPECIES NAMES (remove any remaining author citations)
        # ═══════════════════════════════════════════════════════════════════
        def clean_species_name(name):
            if not name or pd.isna(name):
                return None
            name = str(name).strip()
            # Remove author citations
            name = re.sub(r'\s*\([A-Z][a-zA-Z&\s\.\-]+,?\s*\d{4}\)', '', name)
            name = re.sub(r'\s+[A-Z][a-zA-Z&\s\.\-]+,\s*\d{4}$', '', name)
            name = ' '.join(name.split())
            return name if name else None
        
        df['scientific_name'] = df['scientific_name'].apply(clean_species_name)
        
        # Remove rows with invalid species names
        df = df[df['scientific_name'].notna()]
        print(f"   After cleaning species names: {len(df):,} records")
        
        # ═══════════════════════════════════════════════════════════════════
        # CLEAN SUBSPECIES (remove taxonomic status values)
        # ═══════════════════════════════════════════════════════════════════
        def clean_subspecies(ssp):
            if not ssp or pd.isna(ssp):
                return None
            ssp = str(ssp).strip()
            # Remove if it's a taxonomic status
            if ssp.upper() in ['ACCEPTED', 'SYNONYM', 'DOUBTFUL', 'UNKNOWN', 'NA', 'NONE', '']:
                return None
            return ssp
        
        df['subspecies'] = df['subspecies'].apply(clean_subspecies)
        
        # Ensure required columns exist (keep taxon_rank, family, tribe nullable so missing values
        # never invent a tribe/family or collide with prior missing-rank rows)
        required_cols = ['id', 'scientific_name', 'genus', 'species', 'subspecies',
                        'taxon_rank', 'family', 'tribe', 'lat', 'lng', 'mimicry_ring',
                        'mimicry_ring_male', 'mimicry_ring_female',
                        'mimicry_assignment_level', 'mimicry_assignment_confidence',
                        'mimicry_source_taxon',
                        'sequencing_status', 'source', 'image_url', 'country',
                        'collection_location', 'observation_date', 'observation_url', 'sex',
                        'institution_code', 'coordinate_uncertainty', 'subspecies_source']

        nullable_cols = {'subspecies', 'taxon_rank', 'family', 'tribe', 'image_url',
                         'collection_location', 'observation_date', 'observation_url',
                         'sex', 'institution_code', 'coordinate_uncertainty',
                         'mimicry_source_taxon', 'subspecies_source'}
        for col in required_cols:
            if col not in df.columns:
                df[col] = None if col in nullable_cols else 'Unknown'

        # Normalize explicit rank and nullable higher-taxonomy fields without inventing defaults
        df['taxon_rank'] = df['taxon_rank'].apply(normalize_taxon_rank)
        df['family'] = df['family'].apply(clean_str)
        df['tribe'] = df['tribe'].apply(clean_str)
        above_family = df['taxon_rank'].isin(ABOVE_FAMILY_RANKS)
        above_tribe = df['taxon_rank'].isin(ABOVE_TRIBE_RANKS)
        higher_rank = df['taxon_rank'].isin(HIGHER_TAXON_RANKS)
        df.loc[above_family & df['family'].isin({'Unknown', 'Nymphalidae'}), 'family'] = None
        df.loc[above_tribe & df['tribe'].isin({'Unknown', 'Ithomiini'}), 'tribe'] = None
        df.loc[higher_rank, 'subspecies'] = None
        df.loc[higher_rank, 'subspecies_source'] = None

        # Preserve source field from download (iNaturalist or GBIF)
        # If source is not set, default to GBIF
        if 'source' in df.columns:
            df['source'] = df['source'].apply(lambda x: clean_str(x) or 'GBIF')
        else:
            df['source'] = 'GBIF'

        # Convert coordinate uncertainty to numeric (meters)
        if 'coordinate_uncertainty' in df.columns:
            df['coordinate_uncertainty'] = pd.to_numeric(df['coordinate_uncertainty'], errors='coerce')
        else:
            df['coordinate_uncertainty'] = None

        # Process GBIF collection_location (already set by gbif_download.py with fallbacks)
        # Only use locality as fallback if collection_location is not already set
        if 'collection_location' in df.columns:
            df['collection_location'] = df['collection_location'].apply(clean_str)
        elif 'locality' in df.columns:
            df['collection_location'] = df['locality'].apply(clean_str)
        # Handle observation_date from various source columns
        if 'observation_date' not in df.columns or df['observation_date'].isna().all():
            for date_col in ['collection_date', 'event_date']:
                if date_col in df.columns:
                    df['observation_date'] = df[date_col].apply(clean_str)
                    break

        # Clean observation_url
        if 'observation_url' in df.columns:
            df['observation_url'] = df['observation_url'].apply(clean_str)

        # ═══════════════════════════════════════════════════════════════════
        # SEX FIELD (from Darwin Core)
        # ═══════════════════════════════════════════════════════════════════
        if 'sex' in df.columns:
            df['sex'] = df['sex'].apply(normalize_sex)
            sex_counts = df['sex'].value_counts(dropna=False)
            print(f"   Sex distribution: {dict(sex_counts)}")
        else:
            df['sex'] = None
            print("   No sex column found in GBIF data")

        # ═══════════════════════════════════════════════════════════════════
        # MIMICRY RING LOOKUP (from Dore database)
        # ═══════════════════════════════════════════════════════════════════
        print("   Applying mimicry ring lookup from Dore database...")

        mimicry_records = [get_mimicry_assignment_for_row(r) for r in df.to_dict('records')]
        mimicry_assignments = (
            pd.DataFrame(mimicry_records, index=df.index)
            if mimicry_records
            else pd.DataFrame(
                columns=['mimicry_ring', 'mimicry_ring_male', 'mimicry_ring_female',
                         'assignment_level', 'confidence', 'source_taxon'],
                index=df.index,
            )
        )
        for column in ('mimicry_ring', 'mimicry_ring_male', 'mimicry_ring_female'):
            df[column] = mimicry_assignments.get(column)
        df['mimicry_assignment_level'] = mimicry_assignments['assignment_level']
        df['mimicry_assignment_confidence'] = mimicry_assignments['confidence']
        df['mimicry_source_taxon'] = mimicry_assignments['source_taxon']
        
        matched = (df['mimicry_ring'] != 'Unknown').sum()
        print(f"   Mimicry ring matched for {matched:,}/{len(df):,} records")
        
        return df[required_cols]
        
    except Exception as e:
        print(f"   ERROR loading GBIF data: {e}")
        return pd.DataFrame()


# ══════════════════════════════════════════════════════════════════════════════
# MAIN PIPELINE
# ══════════════════════════════════════════════════════════════════════════════


def finalize_merged_dataframe(df_merged, standardize_country_fn=None):
    """Normalize merged records across sources before QC and JSON export.

    Preserves explicit taxon_rank values, keeps missing-rank rows as None, and avoids
    inventing family/tribe values for placeholder or higher-rank rows.
    """
    df = df_merged.copy()

    if standardize_country_fn is None:
        from scripts.country_utils import standardize_country as standardize_country_fn

    if 'country' in df.columns:
        df['country'] = df['country'].apply(standardize_country_fn)

    # Ensure required non-null string fields are properly typed (keep family/tribe nullable)
    str_cols = ['id', 'scientific_name', 'genus', 'species',
                'mimicry_ring', 'sequencing_status', 'source', 'country']
    for col in str_cols:
        if col in df.columns:
            df[col] = df[col].fillna('Unknown').astype(str)

    # Normalize taxon_rank (compatible with prior missing-rank rows)
    if 'taxon_rank' not in df.columns:
        df['taxon_rank'] = None
    else:
        df['taxon_rank'] = df['taxon_rank'].apply(normalize_taxon_rank)

    # Keep family and tribe nullable without inventing defaults
    for col in ('family', 'tribe'):
        if col not in df.columns:
            df[col] = None
        else:
            df[col] = df[col].apply(
                lambda x: None if (pd.isna(x) or str(x).strip() in {'', 'nan', 'None', 'NA', 'Unknown'}) else str(x).strip()
            )

    # Handle nullable metadata columns uniformly
    nullable_text_cols = [
        'subspecies', 'subspecies_source', 'image_url', 'collection_location',
        'observation_date', 'observation_url', 'sex', 'institution_code',
        'sequencing_tolid', 'sequencing_url',
        'mimicry_source_taxon', 'mimicry_ring_male', 'mimicry_ring_female',
    ]
    for col in nullable_text_cols:
        if col not in df.columns:
            df[col] = None
        else:
            df[col] = df[col].apply(
                lambda x: x if pd.notna(x) and x not in ['None', 'nan', ''] else None
            )

    return df


def serialize_records_for_json(df):
    """Convert a finalized DataFrame to JSON-safe dicts with NaN/NA normalized to None."""
    import math
    records = df.to_dict(orient='records')
    for rec in records:
        if rec.get('mimicry_ring') != 'Sex-dependent':
            rec.pop('mimicry_ring_male', None)
            rec.pop('mimicry_ring_female', None)
        for field in ('ventral_image_url', 'image_side'):
            if pd.isna(rec.get(field)):
                rec.pop(field, None)
        for k, v in rec.items():
            if v is None:
                continue
            if isinstance(v, float) and math.isnan(v):
                rec[k] = None
            elif not isinstance(v, (str, bytes, list, dict, bool, int)) and pd.isna(v):
                rec[k] = None
    return records


def validate_required_sources(df_sanger, df_gbif, require_nonempty=None):
    """Fail loudly under REQUIRE_NONEMPTY_SOURCES=1 if Sanger or GBIF loaded empty."""
    if require_nonempty is None:
        require_nonempty = os.environ.get("REQUIRE_NONEMPTY_SOURCES", "").strip().lower() in {
            "1", "true", "yes"
        }
    if not require_nonempty:
        return
    if df_sanger is None or df_sanger.empty:
        raise RuntimeError(
            "REQUIRE_NONEMPTY_SOURCES=1: load_sanger_data() returned empty "
            "(Google Sheet download or local COLLECTION_DATA_CSV failed)"
        )
    if df_gbif is None or df_gbif.empty:
        raise RuntimeError(
            "REQUIRE_NONEMPTY_SOURCES=1: load_gbif_bulk_download() returned empty "
            "(GBIF bulk cache is missing, corrupt, or empty)"
        )


def match_download_audit(existing_audit, gbif_input_ids_sha256, gbif_input_count, raw_dwca_sha256=None):
    """Return existing download audit only when digest-bound to the current GBIF input."""
    if not isinstance(existing_audit, dict):
        return {}
    ik = existing_audit.get("input_key")
    if not isinstance(ik, dict):
        return {}
    expected_ids_sha = ik.get("gbif_ids_sha256")
    if (
        not isinstance(expected_ids_sha, str)
        or not expected_ids_sha.strip()
        or expected_ids_sha != gbif_input_ids_sha256
    ):
        return {}
    if ik.get("gbif_after_verified_dedup") != gbif_input_count:
        return {}
    expected_raw_sha = ik.get("raw_dwca_sha256")
    if expected_raw_sha and raw_dwca_sha256 and expected_raw_sha != raw_dwca_sha256:
        return {}
    return dict(existing_audit)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Ithomiini Maps data processing pipeline")
    parser.add_argument(
        "--build-dore-layer",
        action="store_true",
        help="Build only gitignored public/data/map_points_dore.json from verified Zenodo 5777452",
    )
    parser.add_argument(
        "--dore-cache-dir",
        type=Path,
        default=None,
        help="Override local Doré Zenodo cache directory (default: .cache/dore_public)",
    )
    parser.add_argument(
        "--dore-output",
        type=Path,
        default=None,
        help="Override output path for --build-dore-layer (default: public/data/map_points_dore.json)",
    )
    parser.add_argument(
        "--sanger-json",
        type=Path,
        default=None,
        help="Optional local map_points_sanger.json snapshot to reuse offline instead of Google Sheets",
    )
    parser.add_argument(
        "--gbif-spatial-parity-dir",
        type=Path,
        default=None,
        help="Optional baseline occurrences directory providing GSHHS +5 km ocean-mask ID parity when GSHHS shapefile is absent locally",
    )
    args = parser.parse_args(argv)

    if args.build_dore_layer:
        build_dore_public_layer(output_path=args.dore_output, cache_dir=args.dore_cache_dir)
        return

    print("=" * 70)
    print("ITHOMIINI MAPS - DATA PROCESSING PIPELINE")
    print("=" * 70)
    
    # Ensure output directory exists
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    
    # ═══════════════════════════════════════════════════════════════════════
    # STEP 1: Load Dore data FIRST (builds mimicry lookup table)
    # ═══════════════════════════════════════════════════════════════════════
    df_local = load_local_data(cache_dir=args.dore_cache_dir)
    
    if df_local.empty:
        print("\nWARNING: Dore data not loaded - mimicry lookup will be empty!")
        print("   Other data sources will have 'Unknown' mimicry rings.")
    merge_perochon_mimicry_lookup()
    
    # ═══════════════════════════════════════════════════════════════════════
    # STEP 2: Load other sources (uses mimicry lookup)
    # ═══════════════════════════════════════════════════════════════════════
    if args.sanger_json:
        print(f">> Loading Sanger snapshot from local JSON: {args.sanger_json}")
        sanger_raw = json.loads(Path(args.sanger_json).read_text(encoding="utf-8"))
        df_sanger = pd.DataFrame(sanger_raw)
        print(f"   Loaded {len(df_sanger):,} Sanger records from snapshot")
    else:
        df_sanger = load_sanger_data()

    # ═══════════════════════════════════════════════════════════════════════
    # STEP 3: GBIF Data (uses mimicry lookup)
    # ═══════════════════════════════════════════════════════════════════════
    df_gbif = load_gbif_bulk_download() if USE_GBIF_BULK_DOWNLOAD else pd.DataFrame()

    validate_required_sources(df_sanger, df_gbif)

    # Merge local, sanger, and GBIF
    all_dfs = [df for df in [df_local, df_sanger] if not df.empty]
    
    if not all_dfs and df_gbif.empty:
        print("\nERROR: No data loaded from any source!")
        sys.exit(1)
    
    df_merged = pd.concat(all_dfs, ignore_index=True) if all_dfs else pd.DataFrame()
    print(f"\n>> Merged dataset: {len(df_merged):,} records")
    
    if not df_gbif.empty:
        df_merged = pd.concat([df_merged, df_gbif], ignore_index=True)
        print(f">> After GBIF bulk merge: {len(df_merged):,} records")
    
    # ═══════════════════════════════════════════════════════════════════════
    # FINAL CLEANING
    # ═══════════════════════════════════════════════════════════════════════

    df_merged = finalize_merged_dataframe(df_merged)

    # ═══════════════════════════════════════════════════════════════════════
    # OUTPUT STATISTICS
    # ═══════════════════════════════════════════════════════════════════════

    tax_counts = count_species_and_genera(df_merged)
    print("\n" + "=" * 70)
    print("OUTPUT STATISTICS")
    print("=" * 70)
    print(f"Total Records: {tax_counts['total_records']:,}")
    print(f"Species-Level Records: {tax_counts['species_level_records']:,}")
    print(f"Genus/Higher-Rank/Placeholder Records: {tax_counts['higher_rank_records']:,}")
    print(f"Unique Species: {tax_counts['unique_species']:,}")
    print(f"Unique Genera: {tax_counts['unique_genera']:,}")
    rings = df_merged['mimicry_ring']
    assigned = rings[~rings.isin(['Unknown', 'Sex-dependent'])]
    print(f"Unique assigned mimicry rings: {assigned.nunique()}")
    print(f"Records with a single ring: {len(assigned):,}")
    print(f"Records with sex-dependent rings: {(rings == 'Sex-dependent').sum():,}")
    print(f"Records with Images: {df_merged['image_url'].notna().sum():,}")

    print("\nBy Source:")
    print(df_merged['source'].value_counts().to_string())

    print("\nBy Sequencing Status:")
    print(df_merged['sequencing_status'].value_counts().to_string())

    # Sanger-specific breakdown for manuscript
    sanger = df_merged[df_merged['source'] == 'Sanger Institute']
    print(f"\n--- Sanger Institute Sequencing Breakdown (for manuscript) ---")
    print(f"Total Sanger specimens: {len(sanger)}")
    for status in ['Sequenced', 'Manifest only', 'Tissue only', 'Unverified']:
        count = (sanger['sequencing_status'] == status).sum()
        pct = 100 * count / len(sanger) if len(sanger) > 0 else 0
        print(f"  {status}: {count} ({pct:.1f}%)")

    print("\nBy Sex:")
    sex_counts = df_merged['sex'].value_counts(dropna=False)
    print(sex_counts.to_string())
    male_count = (df_merged['sex'] == 'male').sum()
    female_count = (df_merged['sex'] == 'female').sum()
    unknown_count = df_merged['sex'].isna().sum()
    print(f"  Summary: {male_count:,} male, {female_count:,} female, {unknown_count:,} unknown")

    print("\nTop 10 Mimicry Rings:")
    mim_counts = assigned.value_counts().head(10)
    print(mim_counts.to_string())
    
    # ═══════════════════════════════════════════════════════════════════════
    # SOURCE-SPECIFIC COORDINATE QUALITY HANDLING
    # ═══════════════════════════════════════════════════════════════════════

    initial_count = len(df_merged)
    env_root = Path(__file__).parent.parent / 'sdm' / 'data' / 'env_variables'
    quality = compute_gbif_quality_flags(df_merged)
    spatial = compute_spatial_qc(df_merged, env_root=env_root)

    if os.environ.get('REQUIRE_GSHHS') and not spatial['ocean_mask_label'].startswith('GSHHS'):
        raise RuntimeError('Full-resolution GSHHS mask required for release')

    high_uncert = quality['high_uncertainty']
    bad_locality = quality['no_specific_locality']
    out_of_bbox = spatial['outside_bbox']
    in_ocean = spatial['in_ocean']
    ocean_mask_label = spatial['ocean_mask_label']

    if args.gbif_spatial_parity_dir and ocean_mask_label == 'no mask':
        parity_ids = set()
        for parity_path in sorted(Path(args.gbif_spatial_parity_dir).glob("*.json")):
            for parity_row in json.loads(parity_path.read_bytes()):
                parity_ids.add(str(parity_row["id"]))
        gbif_rows_mask = df_merged['source'].isin(GBIF_SOURCES)
        parity_excluded = gbif_rows_mask & (~df_merged['id'].astype(str).isin(parity_ids))
        in_ocean = (in_ocean | parity_excluded).astype(bool)
        ocean_mask_label = "2c7c07b GSHHS +5km buffer ID parity"
        spatial['ocean_mask_label'] = ocean_mask_label
        # Preserve Sanger's own spatial_check when reused from snapshot
        if not args.sanger_json or 'spatial_check' not in df_merged.columns:
            df_merged['spatial_check'] = spatial['spatial_check']
        else:
            non_sanger = df_merged['source'] != SANGER_SOURCE
            df_merged.loc[non_sanger, 'spatial_check'] = spatial['spatial_check'].loc[non_sanger]
    else:
        df_merged['spatial_check'] = spatial['spatial_check']
    # Doré 5777452 rows are 0.25-deg (~28 km) grid centroids, not point localities;
    # mark consistently so update and deploy builds never diverge on ocean QC.
    df_merged.loc[df_merged['source'] == DORE_SOURCE, 'spatial_check'] = DORE_SPATIAL_CHECK

    gbif_mask = df_merged['source'].isin(GBIF_SOURCES)
    sanger_mask = df_merged['source'] == SANGER_SOURCE
    gbif_flagged = gbif_mask & (high_uncert | bad_locality | out_of_bbox | in_ocean)

    print(f"\n>> Source-specific coordinate quality checks ({spatial['ocean_mask_label']})")
    print(f"   Total records before QC: {initial_count:,}")
    print(f"   GBIF-family records checked for removal: {gbif_mask.sum():,}")
    print(f"     High uncertainty (>10km): {(gbif_mask & high_uncert).sum():,}")
    print(f"     No-specific-locality placeholders: {(gbif_mask & bad_locality).sum():,}")
    print(f"     Outside Neotropical bbox: {(gbif_mask & out_of_bbox).sum():,}")
    print(f"     Ocean points: {(gbif_mask & in_ocean).sum():,}")
    print(f"     Removed from GBIF-family sources: {gbif_flagged.sum():,}")
    print(f"   Sanger records flagged, not removed: {(sanger_mask & (out_of_bbox | in_ocean)).sum():,}")
    print(f"   Dore records preserved regardless of spatial flags")

    gbif_input_ids_sha256 = compute_gbif_ids_sha256(df_merged.loc[gbif_mask, 'id'].tolist())
    gbif_bulk_path = Path(GBIF_BULK_FILE)
    raw_dwca_sha256 = sha256_file(gbif_bulk_path) if gbif_bulk_path.exists() else None

    df_merged = df_merged[~gbif_flagged].copy()
    removed = initial_count - len(df_merged)
    print(f">> Coordinate quality result: {initial_count:,} → {len(df_merged):,} ({removed:,} removed)")

    # Persist digest-bound GBIF spatial QC counts so taxonomic_curation.py reproduces
    # exact QC & deduplication metadata on every normal pipeline run without stale leaks.
    gbif_input_count = int(gbif_mask.sum())
    gbif_removed_spatial = int((gbif_mask & (bad_locality | out_of_bbox | in_ocean)).sum())
    gbif_after_spatial = gbif_input_count - gbif_removed_spatial
    gbif_removed_over_10km = int((gbif_mask & (~(bad_locality | out_of_bbox | in_ocean)) & high_uncert).sum())
    gbif_final_mask = df_merged['source'].isin(GBIF_SOURCES)
    gbif_retained_final = int(gbif_final_mask.sum())
    final_gbif_ids_sha256 = compute_gbif_ids_sha256(df_merged.loc[gbif_final_mask, 'id'].tolist())

    audit_path = Path(OUTPUT_DIR) / "gbif_qc_audit.json"
    audit_payload = {}
    if audit_path.exists():
        try:
            existing_audit = json.loads(audit_path.read_text(encoding='utf-8'))
            audit_payload = match_download_audit(
                existing_audit,
                gbif_input_ids_sha256=gbif_input_ids_sha256,
                gbif_input_count=gbif_input_count,
                raw_dwca_sha256=raw_dwca_sha256,
            )
        except Exception:
            audit_payload = {}

    spatial_qc_meta = {}
    for inherited_key in ("gbif_raw_dwca_records", "gbif_after_verified_dedup"):
        val = (audit_payload.get("spatial_qc") or {}).get(inherited_key)
        if val is not None:
            spatial_qc_meta[inherited_key] = val
    spatial_qc_meta.update({
        "max_uncertainty_m": MAX_UNCERTAINTY_M,
        "missing_uncertainty_retained": True,
        "ocean_mask_label": spatial["ocean_mask_label"],
        "gbif_input_records": gbif_input_count,
        "gbif_removed_ocean_or_bbox": gbif_removed_spatial,
        "gbif_after_spatial_filter": gbif_after_spatial,
        "gbif_removed_over_10km": gbif_removed_over_10km,
        "gbif_retained_final": gbif_retained_final,
    })
    audit_payload["updated_at"] = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())
    if raw_dwca_sha256 is not None:
        audit_payload["raw_dwca_sha256"] = raw_dwca_sha256
    audit_payload["gbif_ids_sha256"] = final_gbif_ids_sha256
    audit_payload["spatial_qc"] = spatial_qc_meta
    audit_payload["map_points_gbif_count"] = gbif_retained_final
    audit_path.parent.mkdir(parents=True, exist_ok=True)
    audit_path.write_text(json.dumps(audit_payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # ═══════════════════════════════════════════════════════════════════════
    # SAVE OUTPUT
    # ═══════════════════════════════════════════════════════════════════════

    output_path = os.path.join(OUTPUT_DIR, "map_points.json")
    
    # Convert to JSON-safe list of dicts
    records = serialize_records_for_json(df_merged)

    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(records, f, ensure_ascii=False)
    
    print(f"\n>> Saved to: {output_path}")
    print(f">> File size: {os.path.getsize(output_path) / 1024:.1f} KB")
    print("\nDone!")


if __name__ == "__main__":
    main()
