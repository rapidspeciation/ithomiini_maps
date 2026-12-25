"""Check tracked atlas data or the final static build before publication."""
import json
import sys
from collections import Counter
from pathlib import Path


def validate(root):
    data = root / 'data'
    manifest = json.loads((data / 'data_manifest.json').read_text())
    assert manifest['version'] == 2
    assert set(manifest['tribes']) == {'Ithomiini', 'Heliconiini', 'Haeterini'}
    citation = json.loads((data / 'gbif_citation.json').read_text())
    validation = json.loads((data / 'gbif_taxon_key_validation.json').read_text())
    assert validation['download'] == citation['download_key']
    assert sum(row['raw_records'] for row in validation['validation']) == citation['total_records']
    rings = {tribe: {'Unknown', 'Sex-dependent'} for tribe in manifest['tribes']}
    for ring, tribes in manifest['ring_tribes'].items():
        for tribe in tribes:
            rings[tribe].add(ring)
    totals = Counter()
    ring_counts = Counter()
    by_tribe = Counter()
    ids, paths = set(), set()
    for chunk in manifest['chunks']:
        path = data / chunk['path']
        assert chunk['id'] not in ids and path not in paths
        ids.add(chunk['id'])
        paths.add(path)
        assert path.stat().st_size == chunk['bytes'] <= 20_000_000
        assert chunk['tribe'] in manifest['tribes']
        rows = json.loads(path.read_bytes())
        assert len(rows) == chunk['count'] > 0
        assert 0 <= chunk['species_count'] <= len(rows)
        assert all(row['tribe'] == chunk['tribe'] and row['source'] == chunk['source']
                   for row in rows), path
        used = {row.get(field) for row in rows
                for field in ('mimicry_ring', 'mimicry_ring_male', 'mimicry_ring_female')} - {None}
        assert used <= rings[chunk['tribe']], (path, used - rings[chunk['tribe']])
        totals[chunk['source']] += len(rows)
        ring_counts.update(row['mimicry_ring'] for row in rows)
        by_tribe[chunk['tribe']] += len(rows)
    assert set(by_tribe) == set(manifest['tribes'])
    for row in validation['validation']:
        assert 0 < by_tribe[row['tribe']] <= row['raw_records']
    assert paths == set((data / 'occurrences').glob('*.json'))
    for source, info in manifest['sources'].items():
        if 'file' in info:
            rows = json.loads((data / info['file']).read_bytes())
            totals[source] = len(rows)
            ring_counts.update(row['mimicry_ring'] for row in rows)
        else:
            assert info['chunks'] == [c['id'] for c in manifest['chunks'] if c['source'] == source]
        assert totals[source] == info['records'], source
    if 'ring_counts' in manifest:
        assert set(manifest['ring_counts']) == {*manifest['ring_tribes'], 'Sex-dependent'}
        for ring, count in manifest['ring_counts'].items():
            assert ring_counts[ring] == count, (ring, count, ring_counts[ring])
    assert totals.get('Dore et al. (2022)') == 19271, totals.get('Dore et al. (2022)')
    assert set(totals) == set(manifest['sources'])
    assert set(totals) == {'Sanger Institute', 'Dore et al. (2022)', 'iNaturalist', 'GBIF (Museums & other)'}, set(totals)
    assert (data / 'taxonomy_search_aliases.json').exists(), 'Missing taxonomy_search_aliases.json'
    taxonomy_dir = root.parent / 'data' / 'taxonomy'
    if taxonomy_dir.exists():
        for csv_name in ('backbone_taxa.csv', 'synonym_map.csv', 'provisional_taxa.csv', 'retained_color_forms.csv'):
            csv_path = taxonomy_dir / csv_name
            assert csv_path.exists() and csv_path.stat().st_size > 0, f'Missing taxonomy table: {csv_path}'
    caches = {'gbif_occurrences.json', 'map_points.json', 'gbif_taxonomy_cache.json',
              'gbif_taxon_keys.json', 'host_plant_occurrences.json'}
    for path in data.rglob('*.json'):
        if path.name not in caches:
            assert path.stat().st_size <= 25_000_000, path
    if root.name == 'dist':
        files = [p for p in root.rglob('*') if p.is_file()]
        assert not any(p.name in caches for p in files)
        assert sum(p.stat().st_size for p in files) <= 750_000_000
    print(dict(totals))


if __name__ == '__main__':
    validate(Path(sys.argv[1]))
