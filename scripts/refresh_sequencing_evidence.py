"""Rebuild the offline Maps evidence from the Meier review and public species reports.

Usage: python scripts/refresh_sequencing_evidence.py REVIEW_DIR Collection_data.csv CACHE_DIR
The cache holds only positive run labels, platforms and report outcomes, never raw pages.
"""
import argparse
import csv
import json
from pathlib import Path
import re

import requests

REPORTS = 'https://tolqc.cog.sanger.ac.uk/meier/insects/'
YIELD_FIELDS = {'illumina': 'total_length', 'pacbio': 'sum', 'ont': 'sum'}


def read_runs(html):
    """Read the three run tables only. STS and assembly tables are not run evidence."""
    result = {}
    for platform, field in YIELD_FIELDS.items():
        match = re.search(r'var\s+' + platform + r'\s*=\s*(\[.*?\]);\s*$', html, re.M)
        if not match and platform == 'ont' and 'ont_table' not in html:
            continue  # Older reports predate ONT.
        if not match:
            raise ValueError(f'Missing {platform} table')
        for row in json.loads(match[1]):
            if row.get('specimen') and float(row.get(field) or 0) > 0:
                result.setdefault(row['specimen'], []).append(platform)
    return result


def fetch_reports(names, cache):
    cache.mkdir(parents=True, exist_ok=True)
    session = requests.Session()
    for name in sorted(names):
        slug = name.replace(' ', '_')
        if not re.fullmatch('[A-Z][a-z]+_[a-z]+', slug):
            continue
        path = cache / (slug + '.json')
        if path.exists():
            continue
        try:
            response = session.get(REPORTS + slug + '/', timeout=30)
            if response.status_code == 404:
                runs = None
            else:
                response.raise_for_status()
                runs = read_runs(response.text)
        except (ValueError, requests.RequestException) as error:
            print(slug, error, flush=True)
            continue
        path.write_text(json.dumps(runs, sort_keys=True))


def coverage_summary(review, cache):
    """Publish counts and public run labels only. Collection and alias keys stay private."""
    keys = json.loads((review / 'keycheck.json').read_text())
    manifest, collection = set(keys['manifest']), set(keys['collection'])
    with (review / 'manifest-review.csv').open() as f:
        rows = list(csv.DictReader(f))
    unmatched = manifest - collection
    if len(rows) != len(unmatched) or {row['ToLID'] for row in rows} != unmatched:
        raise ValueError('Manifest review and keycheck belong to different snapshots')
    likely = [r for r in rows if r['Genus in Ithomiini reference'] == 'Yes']
    species = {}
    for path in sorted(cache.glob('Mechanitis_*.json')):
        if not re.fullmatch('Mechanitis_[a-z]+', path.stem):
            continue
        runs = json.loads(path.read_text())
        if runs is None:
            continue
        ids = {k for k in runs if re.fullmatch(r'il[A-Za-z]+[0-9]+', k)}
        species[path.stem.replace('_', ' ')] = {
            'matched': len(ids & collection),
            'missing': sorted(ids - collection),
            'aliases': len(runs) - len(ids),
        }
    return {
        'date': keys['timestamp'][:10],
        'manifest': len(manifest),
        'unmatched': len(unmatched),
        'likelyIthomiini': len(likely),
        'noOtherKey': sum(r['Other matching fields'] == 'None' for r in likely),
        'mechanitis': species,
    }


def build_snapshot(review, collection, cache):
    keys = json.loads((review / 'keycheck.json').read_text())
    manifest = set(keys['manifest'])
    with (review / 'manifest-review.csv').open() as f:
        unmatched = {row['ToLID'] for row in csv.DictReader(f)}
    # This CSV is the manifest's unmatched subset, not a list of sequenced IDs.
    if manifest - set(keys['collection']) != unmatched:
        raise ValueError('Manifest review and keycheck belong to different snapshots')
    public_layer = Path(__file__).resolve().parents[1] / 'public/data/map_points_sanger.json'
    public_ids = {row['id'] for row in json.loads(public_layer.read_text())}
    specimens, manifest_records = {}, {}
    with collection.open() as f:
        for row in csv.DictReader(f):
            label = row['ToLID']
            if not re.fullmatch(r'il[A-Za-z]+[0-9]+', label):
                continue
            specimens[label] = row['SPECIES']
            # Some specimens lack a tube reference. Only carry forward their
            # public map ID, never the private manifest identifier.
            cam = row.get('CAM_ID')
            if not cam or cam == 'NA':
                cam = row.get('CAM_ID_insectary')
            if cam in public_ids and label in manifest and not any(
                re.fullmatch(r'MEIER_[0-9]+', row.get(f'Tube_{i}_manifest', '').strip())
                for i in range(1, 5)
            ):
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
    names = set(specimens.values()) | {v[0] for v in positive.values()}
    fetch_reports(names, cache)
    found = missing = 0
    for name in sorted(names):
        slug = name.replace(' ', '_')
        if not re.fullmatch('[A-Z][a-z]+_[a-z]+', slug):
            continue
        runs = json.loads((cache / (slug + '.json')).read_text())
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


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('review', type=Path)
    parser.add_argument('collection', type=Path)
    parser.add_argument('cache', type=Path)
    args = parser.parse_args()
    snapshot = build_snapshot(args.review, args.collection, args.cache)
    summary = coverage_summary(args.review, args.cache)
    tracker = Path(__file__).resolve().parents[1] / 'src/data/sequencingCoverage.json'
    tracker.write_text(json.dumps(summary, indent=2) + '\n')
    output = Path(__file__).with_name('sequencing_evidence.json')
    output.write_text(json.dumps(snapshot, sort_keys=True, indent=2) + '\n')
