"""Summarise public Meier sequencing reports and the collection reconciliation.

Run with the review directory, local collection CSV, species report cache and output path.
Only per-taxon counts, public report locations and positive public run IDs are exported.
"""
import csv
import json
from pathlib import Path
import re
import sys
from collections import defaultdict

from scripts.refresh_sequencing_evidence import REPORTS, fetch_reports


def build_coverage(review, collection, cache):
    keys = json.loads((review / 'keycheck.json').read_text())
    manifest = set(keys['manifest'])
    known = set(keys['collection'])
    with (review / 'manifest-review.csv').open() as f:
        unmatched = {r['ToLID']: r['Manifest names'] for r in csv.DictReader(f)}
    if manifest - known != set(unmatched):
        raise ValueError('Manifest review and keys disagree')
    names = dict(unmatched)
    with collection.open() as f:
        for row in csv.DictReader(f):
            code = row['ToLID'].strip()
            if code not in known:
                continue
            name = row['SPECIES'].strip()
            if names.setdefault(code, name) != name:
                raise ValueError('Inconsistent collection species')
    if not manifest <= names.keys():
        raise ValueError('Incomplete collection snapshot')

    groups = defaultdict(lambda: dict(manifest=0, missing=0, matched=0, conflicts=0, absent=[], aliases=0))
    for label in manifest:
        group = groups[names[label]]
        group['manifest'] += 1
        group['missing'] += int(label in unmatched)

    # Each positive label is counted once. Prefer a species report to a platform table.
    evidence = {}
    for platform, rows in json.loads((review / 'meier-runs.json').read_text()).items():
        if platform.lower() not in {'pacbio', 'illumina', 'ont'}:
            raise ValueError('Unexpected platform')
        for label, name, _, bases, _ in rows:
            if bases > 0:
                evidence[label] = (name, 'https://tolqc.cog.sanger.ac.uk/' + platform.lower() + '/')
    taxa = set(names.values()) | {item[0] for item in evidence.values()}
    if not all(re.fullmatch(r'[A-Z][a-z]+ (?:[a-z]+|sp[.])', name) for name in taxa):
        raise ValueError('Review unexpected taxon text before publishing')
    stats = fetch_reports(taxa, cache)
    for name in sorted(taxa):
        if name.endswith(' sp.'):
            continue
        slug = name.replace(' ', '_')
        cache_file = cache / (slug + '.json')
        if slug in stats['errors'] or not cache_file.exists():
            raise RuntimeError(f'Missing or failed ToLQC report for {slug}')
        runs = json.loads(cache_file.read_text())
        if runs is None:
            continue
        url = REPORTS + slug + '/'
        groups[name]['report'] = url
        for label in runs:
            if label in evidence and evidence[label][0] != name:
                raise ValueError('Conflicting ToLQC species labels')
            evidence[label] = (name, url)

    for label, (name, url) in sorted(evidence.items()):
        group = groups[name]
        if url != group.get('report'):
            group.setdefault('platforms', {})[url] = group.get('platforms', {}).get(url, 0) + 1
        if not re.fullmatch(r'il[A-Za-z]+[0-9]+', label):
            group['aliases'] += 1
        elif label not in known:
            group['absent'].append(label)
        else:
            group['matched'] += 1
            group['conflicts'] += int(name != names[label])
    return {'date': keys['timestamp'][:10], 'taxa': dict(sorted(groups.items()))}


if __name__ == '__main__':
    review, collection, cache, output = map(Path, sys.argv[1:])
    result = build_coverage(review, collection, cache)
    output.parent.mkdir(exist_ok=True, parents=True)
    output.write_text(json.dumps(result, indent=2) + '\n')
