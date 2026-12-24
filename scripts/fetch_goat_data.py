"""
GoaT (Genomes on a Tree) Data Fetcher
======================================
Fetches genomic data for all Lepidoptera species from GoaT API.
Outputs a species-keyed JSON for use by the Ithomiini Maps frontend.

API: https://goat.genomehubs.org/api/v2/search
Citation: Challis et al. 2023, Wellcome Open Research, 8:24
         DOI: 10.12688/wellcomeopenres.18658.1

Usage:
    python scripts/fetch_goat_data.py
    python scripts/fetch_goat_data.py --test    # Fetch only 10 results for testing
"""

import argparse
import json
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

try:
    import requests
except ImportError:
    print("ERROR: 'requests' package required. Install with: pip install requests")
    sys.exit(1)

# ══════════════════════════════════════════════════════════════════════════════
# CONFIGURATION
# ══════════════════════════════════════════════════════════════════════════════

GOAT_API_BASE = "https://goat.genomehubs.org/api/v2/search"

# Fields to request from GoaT
GOAT_FIELDS = [
    "genome_size",
    "chromosome_number",
    "haploid_number",
    "c_value",
    "assembly_span",
    "assembly_level",
    "bioproject",
    "busco_completeness",
    "gc_percent",
]

# Queries: fetch Nymphalidae (family containing Ithomiini) for focused coverage
# Lepidoptera has 152K+ species which is too large; Nymphalidae gives us all
# Ithomiini plus related butterflies for broader genomic context
GOAT_QUERIES = [
    ("Nymphalidae", "tax_tree(Nymphalidae) AND tax_rank(species)"),
]

OUTPUT_DIR = Path(__file__).parent.parent / "public" / "data"
OUTPUT_FILE = OUTPUT_DIR / "goat_lepidoptera.json"
CACHE_DIR = Path(__file__).parent.parent / ".cache"
NCBI_CACHE_FILE = CACHE_DIR / "ncbi_assembly_chromosomes.json"

# Focal genera with phased chromosome-level assemblies queried for autosome / sex-chromosome breakdown
FOCAL_ASSEMBLY_GENERA = ("Mechanitis", "Melinaea")
NCBI_DATASETS_BASE = "https://api.ncbi.nlm.nih.gov/datasets/v2/genome/accession"
SEX_CHROMOSOME_RE = re.compile(r"^[WZ]\d*$")
NON_NUCLEAR_CHR_NAMES = {"MT", "MITO", "MITOCHONDRION", "CHRM", "M"}

MAX_RETRIES = 3
RETRY_BACKOFF = 2.0
REQUEST_TIMEOUT = 60

# ══════════════════════════════════════════════════════════════════════════════
# API INTERACTION
# ══════════════════════════════════════════════════════════════════════════════


def fetch_goat_data(query, size=5000):
    """
    Fetch species from GoaT API for a given taxonomic query.

    IMPORTANT: GoaT API returns 400 if spaces are encoded as + instead of %20.
    Uses urllib.parse.quote() instead of urlencode() for the query parameter.
    """
    encoded_query = quote(query)
    encoded_fields = quote(",".join(GOAT_FIELDS))

    url = (
        f"{GOAT_API_BASE}"
        f"?query={encoded_query}"
        f"&result=taxon"
        f"&fields={encoded_fields}"
        f"&includeEstimates=true"
        f"&taxonomy=ncbi"
        f"&size={size}"
    )

    print(f">> Fetching GoaT data (size={size})...")
    print(f"   URL: {url[:120]}...")

    for attempt in range(1, MAX_RETRIES + 1):
        try:
            response = requests.get(url, timeout=REQUEST_TIMEOUT)

            if response.status_code == 200:
                data = response.json()
                hits = data.get("status", {}).get("hits", 0)
                results = data.get("results", [])
                print(f"   Success: {hits} species found, {len(results)} returned")

                if hits > size:
                    print(
                        f"   WARNING: {hits} total hits but only {size} returned. "
                        f"Increase size parameter to fetch all."
                    )

                return results

            elif response.status_code == 400:
                print(f"   ERROR: HTTP 400 Bad Request")
                print(f"   Response: {response.text[:500]}")
                # Don't retry 400 - it's a client error (likely URL encoding issue)
                return None

            else:
                wait = RETRY_BACKOFF * attempt
                print(
                    f"   HTTP {response.status_code} (attempt {attempt}/{MAX_RETRIES}), "
                    f"retrying in {wait:.0f}s..."
                )
                time.sleep(wait)

        except requests.Timeout:
            wait = RETRY_BACKOFF * attempt
            print(
                f"   Timeout (attempt {attempt}/{MAX_RETRIES}), "
                f"retrying in {wait:.0f}s..."
            )
            time.sleep(wait)

        except requests.RequestException as e:
            wait = RETRY_BACKOFF * attempt
            print(
                f"   Request error: {e} (attempt {attempt}/{MAX_RETRIES}), "
                f"retrying in {wait:.0f}s..."
            )
            time.sleep(wait)

    print(f"   ERROR: All {MAX_RETRIES} retries exhausted")
    return None


# ══════════════════════════════════════════════════════════════════════════════
# DATA TRANSFORMATION
# ══════════════════════════════════════════════════════════════════════════════


def extract_field(fields_dict, field_name):
    """
    Extract a field from GoaT's nested response structure.

    CRITICAL: aggregation_source can be either a STRING ("direct") or an
    ARRAY (["ancestor"]). The API is inconsistent — direct measurements
    use a bare string, while phylogenetic estimates use an array.
    """
    if not fields_dict or field_name not in fields_dict:
        return None

    field = fields_dict[field_name]
    if not isinstance(field, dict):
        return None

    value = field.get("value")
    if value is None:
        return None

    agg_source = field.get("aggregation_source", [])
    if isinstance(agg_source, str):
        source = agg_source
    elif isinstance(agg_source, list) and agg_source:
        source = agg_source[0]
    else:
        source = "unknown"

    result = {
        "value": value,
        "source": source,
    }

    count = field.get("count")
    if count is not None:
        result["count"] = count

    field_min = field.get("min")
    field_max = field.get("max")
    if field_min is not None and field_max is not None and field_min != field_max:
        result["min"] = field_min
        result["max"] = field_max

    if source == "ancestor" or source == "descendant":
        agg_rank = field.get("aggregation_rank")
        if agg_rank:
            result["aggregation_rank"] = agg_rank

    return result


def compute_haploid_range(species_entry):
    """
    Compute one normalized direct haploid (n) range for a species entry.

    GoaT `chromosome_number` mixes haploid (n, e.g. de Vos et al. 2020) and
    diploid (2n, e.g. Animal Chromosome Counts Database) entries on the same
    taxon. Whenever direct `haploid_number` evidence exists, prefer it (using
    min/max, falling back to scalar value); otherwise fall back to direct
    `chromosome_number` (min/max or scalar value). Species lacking direct
    evidence in either field return None so ancestor estimates remain distinct.
    """
    hap = species_entry.get("haploid_number")
    if isinstance(hap, dict) and hap.get("source") == "direct" and hap.get("value") is not None:
        val = hap["value"]
        lo = hap.get("min", val)
        hi = hap.get("max", val)
        out = {
            "value": val,
            "min": lo,
            "max": hi,
            "source": "direct",
            "basis": "haploid_number",
        }
        if "count" in hap:
            out["count"] = hap["count"]
        return out

    chr_d = species_entry.get("chromosome_number")
    if isinstance(chr_d, dict) and chr_d.get("source") == "direct" and chr_d.get("value") is not None:
        val = chr_d["value"]
        lo = chr_d.get("min", val)
        hi = chr_d.get("max", val)
        out = {
            "value": val,
            "min": lo,
            "max": hi,
            "source": "direct",
            "basis": "chromosome_number",
        }
        if "count" in chr_d:
            out["count"] = chr_d["count"]
        return out

    return None


def extract_haplotype_label(assembly_name):
    """Extract a concise haplotype label (hap1, hap2, alternate, primary) from an assembly name."""
    if not assembly_name:
        return None
    text = str(assembly_name).strip()
    m = re.search(r"(?:^|[.\s_-])(hap\d+)(?:$|[.\s_-])", text, re.IGNORECASE)
    if m:
        return m.group(1).lower()
    if "alternate" in text.lower():
        return "alternate"
    return "primary"


def parse_ncbi_sequence_reports(reports):
    """
    Parse NCBI Datasets v2 `sequence_reports` into nuclear autosome count and
    sex-chromosome names.

    Excludes mitochondrial/organellar sequences and unplaced/unlocalized
    scaffolds. Never subtracts 1 for MT — nuclear chromosomes are counted
    directly by unique assembled nuclear molecule name. Names matching
    `^[WZ]\\d*$` are recorded in `sex_chromosomes`; all other unique assembled
    nuclear chromosomes are counted as `autosomes`.
    """
    seen = set()
    autosomes = []
    sex_chromosomes = []

    for rep in reports or []:
        if not isinstance(rep, dict):
            continue
        role = str(rep.get("role") or "").strip().lower()
        if role and role != "assembled-molecule":
            continue
        unit = str(rep.get("assembly_unit") or "").strip().lower()
        loc_type = str(rep.get("assigned_molecule_location_type") or "").strip().lower()
        if (
            "non-nuclear" in unit
            or "mito" in loc_type
            or "plastid" in loc_type
            or "chloroplast" in loc_type
            or "organelle" in loc_type
        ):
            continue

        name = str(rep.get("chr_name") or rep.get("sequence_name") or "").strip()
        if not name or name.upper() in NON_NUCLEAR_CHR_NAMES:
            continue
        if name in seen:
            continue
        seen.add(name)

        if SEX_CHROMOSOME_RE.fullmatch(name):
            sex_chromosomes.append(name)
        else:
            autosomes.append(name)

    def _sex_sort_key(label):
        prefix = label[0]
        num = int(label[1:]) if len(label) > 1 else 0
        return (prefix, num)

    sex_chromosomes.sort(key=_sex_sort_key)
    return {
        "autosomes": len(autosomes),
        "sex_chromosomes": sex_chromosomes,
    }


def _http_get_json(url, session=None, timeout=REQUEST_TIMEOUT):
    getter = session.get if session is not None else requests.get
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            response = getter(url, timeout=timeout)
            if response.status_code == 200:
                return response.json()
            if response.status_code == 400:
                print(f"   ERROR: HTTP 400 for {url[:120]}")
                return None
            wait = RETRY_BACKOFF * attempt
            print(
                f"   HTTP {response.status_code} for {url[:100]} "
                f"(attempt {attempt}/{MAX_RETRIES}), retrying in {wait:.0f}s..."
            )
            time.sleep(wait)
        except requests.RequestException as e:
            wait = RETRY_BACKOFF * attempt
            print(
                f"   Request error for {url[:100]}: {e} "
                f"(attempt {attempt}/{MAX_RETRIES}), retrying in {wait:.0f}s..."
            )
            time.sleep(wait)
    return None


def fetch_focal_assembly_accessions(genera=FOCAL_ASSEMBLY_GENERA, session=None):
    """
    Query GoaT `result=assembly` strictly for focal genera chromosome-level
    assemblies to obtain accessions and sample metadata (not raw counts).
    """
    fields_param = quote("assembly_level,biosample")
    assemblies = []

    for genus in genera:
        query = quote(f"tax_tree({genus}) AND assembly_level=Chromosome")
        url = (
            f"{GOAT_API_BASE}"
            f"?query={query}"
            f"&result=assembly"
            f"&fields={fields_param}"
            f"&taxonomy=ncbi"
            f"&size=200"
        )
        data = _http_get_json(url, session=session)
        if data is None:
            print(f"   WARNING: Failed to fetch GoaT focal assemblies for {genus}")
            return None

        genus_assemblies = []
        for entry in data.get("results", []):
            res = entry.get("result", {})
            accession = res.get("assembly_id")
            if not accession:
                continue
            raw_name = (res.get("scientific_name") or "").strip()
            species_node = next(
                (
                    node.get("scientific_name")
                    for node in res.get("lineage", [])
                    if node.get("taxon_rank") == "species" and node.get("scientific_name")
                ),
                None,
            )
            species_name = species_node or " ".join(raw_name.split()[:2])
            subspecies = raw_name if raw_name and raw_name != species_name else None
            asm_name = next(
                (
                    ident.get("identifier")
                    for ident in res.get("identifiers", [])
                    if ident.get("class") == "assembly_name"
                ),
                None,
            )
            biosample = res.get("fields", {}).get("biosample", {}).get("value")
            genus_assemblies.append(
                {
                    "accession": str(accession).strip(),
                    "species": species_name,
                    "subspecies": subspecies,
                    "biosample": str(biosample).strip() if biosample else None,
                    "haplotype": extract_haplotype_label(asm_name),
                }
            )

        if not genus_assemblies:
            print(f"   WARNING: GoaT returned no usable focal assemblies for {genus}")
            return None
        assemblies.extend(genus_assemblies)

    return assemblies


def fetch_ncbi_sequence_reports(accession, session=None):
    """Fetch all `assembled-molecule` sequence reports for one NCBI accession."""
    reports = []
    page_token = None

    while True:
        url = (
            f"{NCBI_DATASETS_BASE}/{quote(accession)}/sequence_reports"
            f"?role_filters=assembled-molecule&page_size=100"
        )
        if page_token:
            url += f"&page_token={quote(page_token)}"
        data = _http_get_json(url, session=session, timeout=30)
        if data is None:
            return None
        reports.extend(data.get("reports", []))
        page_token = data.get("next_page_token")
        if not page_token:
            break

    return reports


def _load_json_if_exists(path):
    try:
        if path and Path(path).exists():
            return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        print(f"   WARNING: Could not read {path}: {e}")
    return None


def _atomic_write_json(path, payload):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def attach_focal_assembly_chromosomes(
    species_data,
    existing_species=None,
    cache_path=NCBI_CACHE_FILE,
    session=None,
):
    """
    Attach per-assembly autosome & sex-chromosome breakdowns for the focal
    Mechanitis & Melinaea chromosome-level assemblies via GoaT accessions and
    NCBI Datasets v2 `sequence_reports`.

    Caches NCBI results by accession and falls back to existing
    `assembly_chromosomes` from `public/data/goat_lepidoptera.json` if GoaT or
    NCBI is unavailable.
    """
    existing_species = existing_species or {}
    existing_by_accession = {}
    for sp_entry in existing_species.values():
        asm_block = sp_entry.get("assembly_chromosomes") if isinstance(sp_entry, dict) else None
        if isinstance(asm_block, dict):
            for asm in asm_block.get("assemblies", []):
                if isinstance(asm, dict) and asm.get("accession"):
                    existing_by_accession[asm["accession"]] = asm

    cache = _load_json_if_exists(cache_path)
    if not isinstance(cache, dict):
        cache = {}
    cache_dirty = False

    own_session = session is None
    if own_session:
        session = requests.Session()

    try:
        focal_assemblies = fetch_focal_assembly_accessions(session=session)
        if focal_assemblies is None:
            print("   WARNING: Using existing assembly_chromosomes snapshot due to GoaT assembly failure.")
            for sp_name, prev in existing_species.items():
                if sp_name in species_data and isinstance(prev, dict) and "assembly_chromosomes" in prev:
                    species_data[sp_name]["assembly_chromosomes"] = prev["assembly_chromosomes"]
            return 0, 0

        grouped = {}
        for meta in focal_assemblies:
            acc = meta["accession"]
            parsed = cache.get(acc)
            if not (isinstance(parsed, dict) and isinstance(parsed.get("autosomes"), int) and parsed["autosomes"] > 0):
                reports = fetch_ncbi_sequence_reports(acc, session=session)
                candidate = parse_ncbi_sequence_reports(reports) if reports else None
                if candidate is not None and candidate["autosomes"] > 0:
                    parsed = candidate
                    cache[acc] = parsed
                    cache_dirty = True
                elif acc in existing_by_accession:
                    prev_asm = existing_by_accession[acc]
                    parsed = {
                        "autosomes": prev_asm["autosomes"],
                        "sex_chromosomes": prev_asm.get("sex_chromosomes", []),
                    }
                    print(f"   WARNING: NCBI fetch failed or returned 0 autosomes for {acc}; preserved prior autosome count.")
                else:
                    print(f"   WARNING: Skipping {acc}; NCBI fetch failed or returned 0 autosomes and no cached/prior value.")
                    continue

            sp_name = meta["species"]
            grouped.setdefault(sp_name, []).append(
                {
                    "accession": acc,
                    "biosample": meta["biosample"],
                    "haplotype": meta["haplotype"],
                    "subspecies": meta["subspecies"],
                    "autosomes": parsed["autosomes"],
                    "sex_chromosomes": list(parsed.get("sex_chromosomes", [])),
                }
            )

        if cache_dirty and cache_path is not None:
            _atomic_write_json(cache_path, dict(sorted(cache.items())))

        attached_species = 0
        attached_assemblies = 0
        for sp_name, asm_list in sorted(grouped.items()):
            if sp_name not in species_data:
                continue
            asm_list.sort(key=lambda a: (a.get("biosample") or "", a["accession"]))
            auto_counts = [a["autosomes"] for a in asm_list]
            species_data[sp_name]["assembly_chromosomes"] = {
                "min": min(auto_counts),
                "max": max(auto_counts),
                "assemblies": asm_list,
            }
            attached_species += 1
            attached_assemblies += len(asm_list)

        return attached_species, attached_assemblies
    finally:
        if own_session:
            session.close()


def transform_results(results):
    """
    Transform GoaT API results into a species-keyed dictionary.

    Output format:
    {
        "species": {
            "Mechanitis polymnia": {
                "taxon_id": "12345",
                "genome_size": { "value": 385000000, "source": "direct", "count": 1 },
                "chromosome_number": { "value": 18, "source": "direct", "count": 1 },
                "haploid_range": { "value": 18, "min": 18, "max": 18, "source": "direct", "basis": "chromosome_number", "count": 1 },
                ...
            }
        }
    }
    """
    species_data = {}
    direct_count = 0

    for entry in results:
        result = entry.get("result", {})
        scientific_name = result.get("scientific_name")
        taxon_id = result.get("taxon_id")

        if not scientific_name:
            continue

        fields = result.get("fields", {})

        # Extract all genomic fields
        species_entry = {"taxon_id": str(taxon_id) if taxon_id else None}

        has_any_data = False
        has_direct = False

        for field_name in GOAT_FIELDS:
            extracted = extract_field(fields, field_name)
            if extracted:
                species_entry[field_name] = extracted
                has_any_data = True
                if extracted.get("source") == "direct":
                    has_direct = True

        haploid_range = compute_haploid_range(species_entry)
        if haploid_range is not None:
            species_entry["haploid_range"] = haploid_range

        # Only include species that have at least some data
        if has_any_data:
            species_data[scientific_name] = species_entry
            if has_direct:
                direct_count += 1

    return species_data, direct_count


# ══════════════════════════════════════════════════════════════════════════════
# MAIN
# ══════════════════════════════════════════════════════════════════════════════


def main():
    parser = argparse.ArgumentParser(
        description="Fetch Lepidoptera genomic data from GoaT (Genomes on a Tree)"
    )
    parser.add_argument(
        "--test",
        action="store_true",
        help="Fetch only 10 results for testing",
    )
    parser.add_argument(
        "--size",
        type=int,
        default=10000,
        help="Number of results to request per query (default: 10000)",
    )
    parser.add_argument(
        "--skip-assemblies",
        action="store_true",
        help="Skip focal Mechanitis & Melinaea NCBI assembly autosome queries",
    )
    args = parser.parse_args()

    print("=" * 70)
    print("GoaT (Genomes on a Tree) — Lepidoptera Genomic Data Fetcher")
    print("=" * 70)

    # Ensure output directory exists
    os.makedirs(OUTPUT_DIR, exist_ok=True)

    existing_payload = _load_json_if_exists(OUTPUT_FILE)
    existing_species = existing_payload.get("species", {}) if isinstance(existing_payload, dict) else {}

    size = 10 if args.test else args.size
    all_results = []

    for group_name, query in GOAT_QUERIES:
        print(f"\n>> Fetching {group_name}...")
        results = fetch_goat_data(query, size=size)
        if results is None:
            print(f"   WARNING: Failed to fetch {group_name}, skipping")
            continue
        all_results.extend(results)
        print(f"   Got {len(results)} results for {group_name}")

    if not all_results:
        print("\nERROR: No data fetched from GoaT API — preserving existing output file")
        sys.exit(1)

    print(f"\n>> Transforming {len(all_results)} total results...")
    species_data, direct_count = transform_results(all_results)

    if not args.test and not args.skip_assemblies:
        print(
            f"\n>> Fetching focal chromosome-level assemblies for "
            f"{', '.join(FOCAL_ASSEMBLY_GENERA)} via GoaT + NCBI sequence_reports..."
        )
        sp_asm_count, asm_total = attach_focal_assembly_chromosomes(
            species_data,
            existing_species=existing_species,
            cache_path=NCBI_CACHE_FILE,
        )
        print(f"   Attached {asm_total} focal assemblies across {sp_asm_count} species")

    # Build output
    output = {
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "source": "GoaT (Genomes on a Tree) - goat.genomehubs.org",
        "citation": "Challis et al. 2023, Wellcome Open Research, 8:24. DOI: 10.12688/wellcomeopenres.18658.1",
        "totalSpecies": len(species_data),
        "speciesWithDirectData": direct_count,
        "species": species_data,
    }

    # Save atomically so interrupted/failed runs never corrupt the last-known-good file
    _atomic_write_json(OUTPUT_FILE, output)

    file_size = os.path.getsize(OUTPUT_FILE)

    # Statistics
    print("\n" + "=" * 70)
    print("OUTPUT STATISTICS")
    print("=" * 70)
    print(f"Total species with data:     {len(species_data):,}")
    print(f"Species with direct data:    {direct_count:,}")
    print(f"Species with estimates only:  {len(species_data) - direct_count:,}")
    haploid_direct = sum(1 for sp in species_data.values() if "haploid_range" in sp)
    print(f"Normalized direct haploid:   {haploid_direct:,}")

    # Field coverage
    print("\nField coverage:")
    for field_name in GOAT_FIELDS:
        count = sum(1 for sp in species_data.values() if field_name in sp)
        direct = sum(
            1
            for sp in species_data.values()
            if field_name in sp and sp[field_name].get("source") == "direct"
        )
        print(f"  {field_name:25s}: {count:5,} species ({direct:,} direct)")

    print(f"\n>> Saved to: {OUTPUT_FILE}")
    if file_size > 1024 * 1024:
        print(f">> File size: {file_size / (1024 * 1024):.1f} MB")
    else:
        print(f">> File size: {file_size / 1024:.1f} KB")

    print("\nDone!")


if __name__ == "__main__":
    main()
