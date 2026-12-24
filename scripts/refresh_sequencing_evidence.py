"""Rebuild offline Maps sequencing evidence from public ToLQC reports.

Legacy private rebuild (requires local Sanger review files):
  python scripts/refresh_sequencing_evidence.py REVIEW_DIR Collection_data.csv CACHE_DIR

Zero-auth public refresh (safe for unattended GitHub Actions):
  python scripts/refresh_sequencing_evidence.py --public-refresh --cache CACHE_DIR

The cache holds only positive run labels, platforms, report outcomes, and HTTP
validators (sidecar `<slug>.http.json`), never raw HTML pages.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
import io
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import time

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from scripts.sheet_config import SHEET_GIDS, get_google_export_url

REPORTS = 'https://tolqc.cog.sanger.ac.uk/meier/insects/'
YIELD_FIELDS = {'illumina': 'total_length', 'pacbio': 'sum', 'ont': 'sum'}
DEFAULT_WORKERS = 6
MAX_WORKERS = 8
REQUEST_TIMEOUT = (5, 20)
COLLECTION_TIMEOUT = (5, 60)
USER_AGENT = 'ithomiini-maps-tolqc-refresh/1.0 (+https://github.com/rapidspeciation/ithomiini_maps)'

SLUG_RE = re.compile(r'[A-Z][a-z]+_[a-z]+')
TOLID_RE = re.compile(r'il[A-Za-z]+[0-9]+')
MEIER_TUBE_RE = re.compile(r'MEIER_[0-9]+')


def _atomic_write_text(path, text):
    """Write text atomically to `path` via a temp file in the same directory."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode='w',
            encoding='utf-8',
            dir=path.parent,
            prefix=path.name + '.',
            suffix='.tmp',
            delete=False,
        ) as tmp:
            tmp.write(text)
            tmp.flush()
            tmp_path = Path(tmp.name)
        os.replace(tmp_path, path)
    except Exception:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


def _strip_weak_etag(etag):
    """Strip a leading weak validator prefix (`W/`) before caching/sending."""
    if not etag or not isinstance(etag, str):
        return None
    cleaned = etag.strip()
    if cleaned.startswith(('W/', 'w/')):
        cleaned = cleaned[2:].strip()
    return cleaned or None


def _make_session(workers=DEFAULT_WORKERS):
    """Create a requests.Session with retries, connection pooling, and User-Agent."""
    pool_size = max(1, min(int(workers), MAX_WORKERS))
    retry = Retry(
        total=3,
        connect=1,
        read=1,
        status=3,
        backoff_factor=1.0,
        status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=['GET', 'HEAD'],
    )
    adapter = HTTPAdapter(
        max_retries=retry,
        pool_connections=pool_size,
        pool_maxsize=pool_size,
    )
    session = requests.Session()
    session.mount('https://', adapter)
    session.headers['User-Agent'] = USER_AGENT
    return session


def read_runs(html):
    """Read the three run tables only. STS and assembly tables are not run evidence."""
    result = {}
    for platform, field in YIELD_FIELDS.items():
        match = re.search(r'var\s+' + platform + r'\s*=\s*(\[.*?\]);\s*$', html, re.M)
        if not match and platform == 'ont' and 'ont_table' not in html:
            continue  # Older reports predate ONT.
        if not match:
            raise ValueError(f'Missing {platform} table')
        rows = json.loads(match[1])
        if not isinstance(rows, list):
            raise ValueError(f'Malformed {platform} table: expected list')
        for row in rows:
            if not isinstance(row, dict):
                raise ValueError(f'Malformed {platform} row: expected dict, got {type(row).__name__}')
            specimen = row.get('specimen')
            if specimen is None or specimen == '':
                continue
            if not isinstance(specimen, str):
                raise ValueError(
                    f'Malformed {platform} specimen: expected str, got {type(specimen).__name__}'
                )
            raw_yield = row.get(field)
            if isinstance(raw_yield, bool):
                raise ValueError(f'Malformed {platform} yield for {specimen}: {raw_yield!r}')
            if raw_yield is None or raw_yield == '':
                yield_val = 0.0
            else:
                try:
                    yield_val = float(raw_yield)
                except (TypeError, ValueError, OverflowError) as exc:
                    raise ValueError(f'Malformed {platform} yield for {specimen}: {raw_yield!r}') from exc
                if not math.isfinite(yield_val):
                    raise ValueError(f'Malformed {platform} yield for {specimen}: {raw_yield!r}')
            if yield_val > 0:
                result.setdefault(specimen, []).append(platform)
    return result


def _read_http_meta(meta_path):
    """Read sidecar HTTP validator metadata safely, returning a dict or None."""
    if not meta_path.exists():
        return None
    try:
        meta = json.loads(meta_path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    return meta if isinstance(meta, dict) else None


def _read_cached_runs_dict(data_path):
    """Read cached `<slug>.json` and confirm it is a valid dict (not null/corrupt)."""
    if not data_path.exists():
        return None
    try:
        data = json.loads(data_path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _build_validator_meta(response, prior_meta=None):
    """Build atomic sidecar metadata for a 200/304 response."""
    meta = {'status': 200}
    etag = _strip_weak_etag(response.headers.get('ETag'))
    if not etag and prior_meta:
        etag = _strip_weak_etag(prior_meta.get('etag'))
    if etag:
        meta['etag'] = etag
    last_modified = response.headers.get('Last-Modified')
    if last_modified:
        meta['last_modified'] = last_modified.strip()
    elif prior_meta and prior_meta.get('last_modified'):
        meta['last_modified'] = str(prior_meta['last_modified']).strip()
    return meta


def _fetch_one_slug(slug, cache, session, refresh):
    """Fetch or revalidate a single species report, preserving last-known-good on error."""
    data_path = cache / f'{slug}.json'
    meta_path = cache / f'{slug}.http.json'

    if not refresh and data_path.exists():
        return ('cached', slug, None)

    url = REPORTS + slug + '/'
    headers = {}
    prior_meta = None
    if refresh:
        prior_meta = _read_http_meta(meta_path)
        # Only send conditional validators for cached 200 responses with a readable data file.
        # Always recheck 404s so newly published reports are discovered.
        if prior_meta and prior_meta.get('status') == 200 and data_path.exists():
            strong_etag = _strip_weak_etag(prior_meta.get('etag'))
            if strong_etag:
                headers['If-None-Match'] = strong_etag
            last_modified = prior_meta.get('last_modified')
            if last_modified:
                headers['If-Modified-Since'] = str(last_modified).strip()

    try:
        response = session.get(url, headers=headers or None, timeout=REQUEST_TIMEOUT)

        if response.status_code == 304:
            cached_runs = _read_cached_runs_dict(data_path)
            if cached_runs is not None:
                updated_meta = _build_validator_meta(response, prior_meta=prior_meta)
                if updated_meta != prior_meta:
                    _atomic_write_text(meta_path, json.dumps(updated_meta, sort_keys=True))
                return ('not_modified', slug, cached_runs)
            # Cache file missing, null, or corrupt on 304 -> unconditional retry!
            response = session.get(url, timeout=REQUEST_TIMEOUT)

        if response.status_code == 404:
            _atomic_write_text(data_path, json.dumps(None))
            _atomic_write_text(meta_path, json.dumps({'status': 404}, sort_keys=True))
            return ('not_found', slug, None)

        response.raise_for_status()
        runs = read_runs(response.text)
    except (ValueError, TypeError, AttributeError, requests.RequestException, OSError) as error:
        print(slug, error, flush=True)
        return ('error', slug, str(error))

    _atomic_write_text(data_path, json.dumps(runs, sort_keys=True))
    _atomic_write_text(meta_path, json.dumps(_build_validator_meta(response), sort_keys=True))
    return ('ok', slug, runs)


def fetch_reports(names, cache, *, refresh=False, workers=DEFAULT_WORKERS, session=None):
    """Fetch public ToLQC species reports into `cache`.

    When `refresh=False` (legacy rebuild mode), existing `<slug>.json` files are reused
    without network calls. When `refresh=True` (public auto-refresh mode), every slug is
    checked concurrently using conditional GET (`If-None-Match` with strong ETag +
    `If-Modified-Since`) and sidecar `<slug>.http.json` validators.

    Returns a deterministic stats dict with `ok`, `not_modified`, `not_found`, `cached`,
    `errors` (sorted dict), `results` (sorted dict), and `statuses` (sorted dict).
    """
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)

    slugs = sorted({
        name.replace(' ', '_')
        for name in names
        if SLUG_RE.fullmatch(name.replace(' ', '_'))
    })
    max_workers = max(1, min(int(workers), MAX_WORKERS))
    owned_session = session is None
    if owned_session:
        session = _make_session(workers=max_workers)

    outcomes = []
    try:
        if max_workers == 1 or len(slugs) <= 1:
            for slug in slugs:
                outcomes.append(_fetch_one_slug(slug, cache, session, refresh))
        else:
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                future_map = {
                    pool.submit(_fetch_one_slug, slug, cache, session, refresh): slug
                    for slug in slugs
                }
                for future in as_completed(future_map):
                    outcomes.append(future.result())
    finally:
        if owned_session:
            session.close()

    # Sort by slug so downstream processing is strictly independent of thread completion order.
    outcomes.sort(key=lambda item: item[1])

    stats = {
        'ok': 0,
        'not_modified': 0,
        'not_found': 0,
        'cached': 0,
        'errors': {},
        'results': {},
        'statuses': {},
    }
    for outcome, slug, payload in outcomes:
        stats['statuses'][slug] = outcome
        if outcome == 'error':
            stats['errors'][slug] = payload
        else:
            stats[outcome] += 1
            if outcome in ('ok', 'not_modified', 'not_found'):
                stats['results'][slug] = payload
    return stats


def _extract_cam_id(row):
    """Extract stripped public CAM ID from a Collection_data row, or empty string."""
    cam = (row.get('CAM_ID') or '').strip()
    if not cam or cam == 'NA':
        cam = (row.get('CAM_ID_insectary') or '').strip()
    if not cam or cam == 'NA':
        return ''
    return cam


def _has_meier_tube(row):
    """Return True if any Tube_1..4_manifest cell contains a MEIER_<digits> reference."""
    return any(
        MEIER_TUBE_RE.fullmatch((row.get(f'Tube_{i}_manifest') or '').strip())
        for i in range(1, 5)
    )


def _parse_collection_csv_text(text):
    """Parse and validate Collection_data CSV text into row dicts."""
    reader = csv.DictReader(io.StringIO(text))
    fieldnames = reader.fieldnames or []
    if 'ToLID' not in fieldnames or 'SPECIES' not in fieldnames:
        raise ValueError(
            f'Collection_data CSV missing required columns ToLID/SPECIES (found: {fieldnames[:10]})'
        )
    rows = list(reader)
    if not rows:
        raise ValueError('Collection_data CSV contains no data rows')
    return rows


def load_collection_rows(source, *, save_path=None, session=None):
    """Load Collection_data CSV from a URL or local path and optionally save it atomically."""
    if source is None:
        source = get_google_export_url(SHEET_GIDS['Collection_data'])

    source_str = str(source)
    if source_str.startswith(('http://', 'https://')):
        owned_session = session is None
        if owned_session:
            session = _make_session(workers=1)
        try:
            response = session.get(source_str, timeout=COLLECTION_TIMEOUT)
            response.raise_for_status()
            text = response.content.decode('utf-8-sig')
        finally:
            if owned_session:
                session.close()
    else:
        text = Path(source_str).read_text(encoding='utf-8-sig')

    rows = _parse_collection_csv_text(text)
    if save_path is not None:
        _atomic_write_text(save_path, text)
    return rows


DEFAULT_COVERAGE_PATH = Path(__file__).resolve().parents[1] / 'src' / 'data' / 'sequencingCoverage.json'


def load_coverage_report_taxa(coverage_path=DEFAULT_COVERAGE_PATH):
    """Return valid Genus species names with ToLQC reports recorded in sequencingCoverage.json.

    Ensures public refresh probes synonym / manifest-only ToLQC report slugs (such as
    `Neruda aoede` for `ilNerAoed3`, recorded as `Heliconius aoede` in Collection_data)
    so `sequencing_evidence.json` and `sequencingCoverage.json` share identical ToLQC
    conflict coverage.
    """
    if not coverage_path:
        return set()
    path = Path(coverage_path)
    if not path.exists():
        return set()
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return set()
    taxa = data.get('taxa')
    if not isinstance(taxa, dict):
        return set()
    out = set()
    for taxon, info in taxa.items():
        if not isinstance(info, dict):
            continue
        if info.get('report'):
            name = str(taxon).strip()
            if SLUG_RE.fullmatch(name.replace(' ', '_')):
                out.add(name)
    return out


def refresh_public_snapshot(
    collection_rows,
    existing_evidence,
    cache,
    *,
    workers=DEFAULT_WORKERS,
    prune_withdrawn=False,
    session=None,
    fetch_fn=None,
    extra_taxa=None,
):
    """Deterministically refresh `sequencing_evidence.json` from public ToLQC reports.

    Never reads private review files or `SANGER_KEYCHECK`. Preserves platform-level
    entries (e.g., `/pacbio/`), failed-slug entries, `manifest_snapshot`, and by default
    preserves confirmed withdrawals with a named `WITHDRAWN_RUN` warning unless
    `prune_withdrawn=True`.
    """
    tolid_species = {}
    cam_all_tolids = {}
    tolid_cams = {}
    tolid_has_meier_tube = {}

    for row in collection_rows:
        label = (row.get('ToLID') or '').strip()
        species = (row.get('SPECIES') or '').strip()
        cam = _extract_cam_id(row)
        has_meier = _has_meier_tube(row)

        if cam and label and label.upper() != 'NA':
            cam_all_tolids.setdefault(cam, set()).add(label)

        if not TOLID_RE.fullmatch(label):
            continue

        tolid_species.setdefault(label, set())
        if species:
            tolid_species[label].add(species)
        if cam:
            tolid_cams.setdefault(label, set()).add(cam)
        if has_meier:
            tolid_has_meier_tube[label] = True
        else:
            tolid_has_meier_tube.setdefault(label, False)

    specimens = {
        label: next(iter(sps))
        for label, sps in tolid_species.items()
        if len(sps) == 1
    }
    ambiguous_tolids = {
        label: sorted(sps)
        for label, sps in tolid_species.items()
        if len(sps) > 1
    }

    existing_positive = existing_evidence.get('positive_yield', {})
    existing_species = set()
    for val in existing_positive.values():
        if isinstance(val, list) and val:
            if val[0]:
                existing_species.add(str(val[0]).strip())
            if len(val) >= 2 and isinstance(val[1], str) and val[1].startswith(REPORTS):
                slug_from_url = val[1][len(REPORTS):].strip('/')
                if SLUG_RE.fullmatch(slug_from_url):
                    existing_species.add(slug_from_url.replace('_', ' '))

    sheet_species = {sp for sps in tolid_species.values() for sp in sps}
    extra_species = {str(sp).strip() for sp in (extra_taxa or ()) if str(sp).strip()}
    target_names = sorted(sheet_species | existing_species | extra_species)
    target_slugs = sorted({
        name.replace(' ', '_')
        for name in target_names
        if SLUG_RE.fullmatch(name.replace(' ', '_'))
    })

    fetcher = fetch_fn or fetch_reports
    stats = fetcher(target_names, cache, refresh=True, workers=workers, session=session)
    errors = stats.get('errors', {})
    error_threshold = max(5, int(len(target_slugs) * 0.10))

    warnings = []
    if len(errors) > error_threshold:
        summary = {
            'outage': True,
            'target_slugs': len(target_slugs),
            'ok': stats.get('ok', 0),
            'not_modified': stats.get('not_modified', 0),
            'not_found': stats.get('not_found', 0),
            'error_count': len(errors),
            'error_threshold': error_threshold,
            'errors': dict(sorted(errors.items())),
            'warnings': warnings,
            'added': [],
            'updated': [],
            'withdrawn': [],
            'pruned': [],
            'promoted_cams': [],
            'restored_cams': [],
        }
        return existing_evidence, summary

    # Collect positive candidates deterministically in sorted slug order.
    candidates = {}
    succeeded_slugs = set()
    all_seen_in_slug = {}
    results_map = stats.get('results', {})
    statuses_map = stats.get('statuses', {})

    for slug in sorted(results_map):
        runs = results_map[slug]
        status = statuses_map.get(slug)
        if status in ('ok', 'not_modified') and isinstance(runs, dict):
            succeeded_slugs.add(slug)
            all_seen_in_slug[slug] = set(runs.keys())
            species_name = slug.replace('_', ' ')
            url = REPORTS + slug + '/'
            for label in sorted(runs):
                if label in tolid_species:
                    candidates.setdefault(label, []).append((species_name, url))

    positive = {k: list(v) for k, v in existing_positive.items()}
    added = []
    updated = []

    # Protect platform-level entries (e.g. /pacbio/) and entries whose existing
    # species report failed fetch before applying fetched candidate updates.
    protected_labels = set()
    for label, old_val in existing_positive.items():
        if not isinstance(old_val, list) or len(old_val) < 2:
            continue
        old_url = old_val[1]
        if not isinstance(old_url, str) or not old_url.startswith(REPORTS):
            protected_labels.add(label)
            continue
        old_slug = old_url[len(REPORTS):].strip('/')
        if old_slug in errors:
            protected_labels.add(label)

    for label in sorted(candidates):
        if label in protected_labels:
            continue
        entries = sorted(set(candidates[label]))
        if label in ambiguous_tolids:
            warnings.append(
                f'AMBIGUOUS_SHEET_TOLID: {label} maps to multiple Sheet species '
                f'{ambiguous_tolids[label]}; preserving existing evidence'
            )
            continue

        sheet_sp = specimens.get(label)
        if len(entries) == 1:
            sp_name, url = entries[0]
            if sheet_sp and sp_name == sheet_sp:
                new_val = [sp_name, url]
                if label not in positive:
                    added.append(label)
                elif positive[label] != new_val:
                    updated.append(label)
                positive[label] = new_val
            else:
                warnings.append(
                    f'SPECIES_MISMATCH: {label} listed in {sp_name} ({url}) '
                    f'but Sheet species is {sheet_sp!r}; preserving existing evidence'
                )
        else:
            matching = [(sp, url) for sp, url in entries if sheet_sp and sp == sheet_sp]
            if len(matching) == 1:
                sp_name, url = matching[0]
                new_val = [sp_name, url]
                if label not in positive:
                    added.append(label)
                elif positive[label] != new_val:
                    updated.append(label)
                positive[label] = new_val
            else:
                warnings.append(
                    f'AMBIGUOUS_REPORT: {label} listed in multiple reports '
                    f'{[sp for sp, _ in entries]} (Sheet species: {sheet_sp!r}); '
                    f'preserving existing evidence'
                )

    # Check confirmed withdrawals on succeeded reports.
    withdrawn = []
    pruned = []
    for label in sorted(existing_positive):
        old_val = existing_positive[label]
        if not isinstance(old_val, list) or len(old_val) < 2:
            continue
        old_sp, old_url = old_val[0], old_val[1]
        if not isinstance(old_url, str) or not old_url.startswith(REPORTS):
            # Platform-level URL (e.g. /pacbio/): always preserve unchanged.
            continue
        old_slug = old_url[len(REPORTS):].strip('/')
        if old_slug in errors or old_slug not in succeeded_slugs:
            # Failed or non-200/304 slug: preserve unchanged.
            continue
        if label in all_seen_in_slug.get(old_slug, set()):
            continue
        if positive.get(label) != list(old_val):
            # Re-matched to another valid species report in this run.
            continue

        withdrawn.append(label)
        if prune_withdrawn:
            positive.pop(label, None)
            pruned.append(label)
            warnings.append(
                f'WITHDRAWN_RUN: pruned {label} ({old_sp}, {old_url}) no longer listed on {old_slug}'
            )
        else:
            warnings.append(
                f'WITHDRAWN_RUN: {label} ({old_sp}, {old_url}) no longer listed on {old_slug}; '
                f'preserved (use --prune-withdrawn to remove)'
            )

    # Reconcile manifest and manifest_records cleanly.
    manifest = set(existing_evidence.get('manifest', []))
    manifest_records = set(existing_evidence.get('manifest_records', []))
    restored_cams = []

    if prune_withdrawn:
        pruned_manifest_labels = sorted(manifest - set(positive.keys()))
        manifest &= set(positive.keys())
        for label in pruned_manifest_labels:
            cams = tolid_cams.get(label, set())
            if len(cams) == 1:
                cam = next(iter(cams))
                if cam_all_tolids.get(cam) == {label} and not tolid_has_meier_tube.get(label, False):
                    if cam not in manifest_records:
                        manifest_records.add(cam)
                        restored_cams.append(cam)

    promoted_cams = []
    for cam in sorted(list(manifest_records)):
        tolids = cam_all_tolids.get(cam, set())
        if len(tolids) > 1:
            warnings.append(
                f'AMBIGUOUS_SHEET_CAM: {cam} maps to multiple ToLIDs {sorted(tolids)}; '
                f'holding in manifest_records'
            )
        elif len(tolids) == 1:
            tolid = next(iter(tolids))
            if tolid in ambiguous_tolids:
                warnings.append(
                    f'AMBIGUOUS_SHEET_TOLID: {cam} maps to ambiguous ToLID {tolid} '
                    f'({ambiguous_tolids[tolid]}); holding in manifest_records'
                )
            elif TOLID_RE.fullmatch(tolid) and tolid in positive:
                manifest_records.remove(cam)
                manifest.add(tolid)
                promoted_cams.append(cam)

    if not (manifest <= set(positive.keys())):
        extra = sorted(manifest - set(positive.keys()))
        raise AssertionError(f'Manifest invariant violated (labels absent from positive_yield): {extra}')

    snapshot = {
        'manifest_snapshot': existing_evidence['manifest_snapshot'],
        'manifest': sorted(manifest),
        'manifest_records': sorted(manifest_records),
        'positive_yield': dict(sorted(positive.items())),
    }
    summary = {
        'outage': False,
        'target_slugs': len(target_slugs),
        'ok': stats.get('ok', 0),
        'not_modified': stats.get('not_modified', 0),
        'not_found': stats.get('not_found', 0),
        'error_count': len(errors),
        'error_threshold': error_threshold,
        'errors': dict(sorted(errors.items())),
        'warnings': warnings,
        'added': added,
        'updated': updated,
        'withdrawn': withdrawn,
        'pruned': pruned,
        'promoted_cams': promoted_cams,
        'restored_cams': restored_cams,
    }
    return snapshot, summary


def build_snapshot(review, collection, cache):
    keys = json.loads((review / 'keycheck.json').read_text())
    manifest = set(keys['manifest'])
    with (review / 'manifest-review.csv').open() as f:
        review_rows = list(csv.DictReader(f))
    unmatched = {row['ToLID'] for row in review_rows}
    unmatched_taxa = {
        (row.get('Manifest names') or '').strip()
        for row in review_rows
        if (row.get('Manifest names') or '').strip()
    }
    # This CSV is the manifest's unmatched subset, not a list of sequenced IDs.
    if manifest - set(keys['collection']) != unmatched:
        raise ValueError('Manifest review and keycheck belong to different snapshots')
    public_layer = Path(__file__).resolve().parents[1] / 'public/data/map_points_sanger.json'
    public_ids = {row['id'] for row in json.loads(public_layer.read_text())}
    specimens, manifest_records = {}, {}
    with collection.open() as f:
        for row in csv.DictReader(f):
            label = (row.get('ToLID') or '').strip()
            if not TOLID_RE.fullmatch(label):
                continue
            specimens[label] = (row.get('SPECIES') or '').strip()
            # Some specimens lack a tube reference. Only carry forward their
            # public map ID, never the private manifest identifier.
            cam = _extract_cam_id(row)
            if cam in public_ids and label in manifest and not _has_meier_tube(row):
                manifest_records[label] = cam

    positive = {}
    for platform, rows in json.loads((review / 'meier-runs.json').read_text()).items():
        for label, name, _, bases, _ in rows:
            if label in specimens and bases > 0:
                positive[label] = [name, f'https://tolqc.cog.sanger.ac.uk/{platform.lower()}/']
    with (review / 'tolqc-mechanitis.csv').open() as f:
        for row in csv.DictReader(f):
            label = row['Specimen label']
            platforms = {p.strip().lower() for p in row['Positive yield reported'].split(',')}
            if label in specimens and platforms.intersection(YIELD_FIELDS) and row['Source'].startswith(REPORTS):
                positive[label] = [row['Species'], row['Source']]

    # Prefer a species report over the platform-wide table when both show yield.
    # Include manifest-review taxa (matching build_sequencing_coverage.py) so synonym/re-ID
    # ToLQC reports such as Neruda_aoede are always probed for conflicts.
    names = set(specimens.values()) | {v[0] for v in positive.values()} | unmatched_taxa
    stats = fetch_reports(names, cache)
    found = missing = 0
    for name in sorted(names):
        slug = name.replace(' ', '_')
        if not SLUG_RE.fullmatch(slug):
            continue
        cache_file = cache / (slug + '.json')
        if slug in stats['errors'] or not cache_file.exists():
            raise RuntimeError(f'Missing or failed ToLQC report for {slug}')
        runs = json.loads(cache_file.read_text())
        if runs is None:
            missing += 1
            continue
        found += 1
        for label in runs:
            if label in specimens:
                positive[label] = [name, REPORTS + slug + '/']
    print(f'{found} reports found, {missing} unavailable, {len(positive)} positive labels in collection')
    return {
        'manifest_snapshot': keys['timestamp'],
        # Unpublished manifest labels stay in the local review. The collection
        # also carries its own manifest references for individual tubes.
        'manifest': sorted(manifest.intersection(positive)),
        'manifest_records': sorted(cam for label, cam in manifest_records.items() if label not in positive),
        'positive_yield': positive,
    }


def build_arg_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('review', nargs='?', type=Path, help='Private review directory (legacy mode)')
    parser.add_argument('collection_pos', nargs='?', metavar='Collection_data.csv', type=Path,
                        help='Local Collection_data.csv path (legacy mode)')
    parser.add_argument('cache_pos', nargs='?', metavar='CACHE_DIR', type=Path,
                        help='Report cache directory (legacy mode)')
    parser.add_argument('--public-refresh', action='store_true',
                        help='Zero-auth refresh from public ToLQC reports and Collection_data')
    parser.add_argument('--cache', dest='cache_opt', type=Path, default=None,
                        help='Report cache directory (public refresh mode)')
    parser.add_argument('--collection', dest='collection_opt', type=str, default=None,
                        help='Path or URL to Collection_data CSV (default: public Google Sheet)')
    parser.add_argument('--save-collection', type=Path, default=None,
                        help='Write validated Collection_data CSV here immediately after download')
    parser.add_argument('--evidence', type=Path, default=Path(__file__).with_name('sequencing_evidence.json'),
                        help='Path to sequencing_evidence.json')
    parser.add_argument('--workers', type=int, default=DEFAULT_WORKERS,
                        help=f'Concurrent ToLQC fetch workers (default {DEFAULT_WORKERS}, max {MAX_WORKERS})')
    parser.add_argument('--dry-run', action='store_true',
                        help='Compute refreshed evidence without writing to --evidence')
    parser.add_argument('--warn-on-outage', action='store_true',
                        help='Emit ::warning:: and exit 0 on Sheet/ToLQC outage instead of failing')
    parser.add_argument('--prune-withdrawn', action='store_true',
                        help='Remove entries no longer listed on a succeeded ToLQC report')
    return parser


def main(argv=None):
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.public_refresh:
        if args.review is not None:
            parser.error('Do not pass legacy REVIEW_DIR positional arguments with --public-refresh')
        cache_dir = args.cache_opt
        if cache_dir is None:
            parser.error('--public-refresh requires --cache CACHE_DIR')

        t0 = time.monotonic()
        try:
            collection_rows = load_collection_rows(
                args.collection_opt,
                save_path=args.save_collection,
            )
        except Exception as error:
            if args.warn_on_outage:
                print(
                    f'::warning::Public ToLQC refresh skipped because Collection_data download failed: {error}',
                    flush=True,
                )
                return 0
            print(f'ERROR: Failed to load Collection_data: {error}', file=sys.stderr)
            return 1

        existing_text = args.evidence.read_text(encoding='utf-8')
        existing_evidence = json.loads(existing_text)

        snapshot, summary = refresh_public_snapshot(
            collection_rows,
            existing_evidence,
            cache_dir,
            workers=args.workers,
            prune_withdrawn=args.prune_withdrawn,
            extra_taxa=load_coverage_report_taxa(),
        )
        elapsed = time.monotonic() - t0

        for warning in summary['warnings']:
            print(f'::warning::{warning}', flush=True)

        if summary['outage']:
            msg = (
                f"ToLQC outage guard triggered ({summary['error_count']}/{summary['target_slugs']} "
                f"errors > {summary['error_threshold']}); keeping existing {args.evidence}"
            )
            if args.warn_on_outage:
                print(f'::warning::{msg}', flush=True)
                return 0
            print(f'ERROR: {msg}', file=sys.stderr)
            return 1

        print(
            f"Public ToLQC refresh finished in {elapsed:.1f}s: "
            f"{summary['target_slugs']} slugs "
            f"(200={summary['ok']}, 304={summary['not_modified']}, "
            f"404={summary['not_found']}, errors={summary['error_count']}); "
            f"positive={len(snapshot['positive_yield'])} "
            f"(+{len(summary['added'])} added, {len(summary['updated'])} updated, "
            f"{len(summary['withdrawn'])} withdrawn, {len(summary['pruned'])} pruned, "
            f"{len(summary['promoted_cams'])} CAMs promoted)",
            flush=True,
        )

        new_text = json.dumps(snapshot, sort_keys=True, indent=2) + '\n'
        if args.dry_run:
            changed = new_text != existing_text
            print(f"Dry-run complete (changes_detected={changed}); {args.evidence} not modified.", flush=True)
            return 0

        if new_text != existing_text:
            _atomic_write_text(args.evidence, new_text)
            print(f'Updated {args.evidence}', flush=True)
        else:
            print(f'No changes to {args.evidence}', flush=True)
        return 0

    if args.review is None or args.collection_pos is None or args.cache_pos is None:
        parser.error('Legacy mode requires REVIEW_DIR Collection_data.csv CACHE_DIR (or pass --public-refresh)')

    snapshot = build_snapshot(args.review, args.collection_pos, args.cache_pos)
    _atomic_write_text(args.evidence, json.dumps(snapshot, sort_keys=True, indent=2) + '\n')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
