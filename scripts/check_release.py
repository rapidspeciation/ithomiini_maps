"""Check tracked atlas data (`public`) or the final static build (`dist`) before publication."""
import hashlib
import json
import re
import struct
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.host_plants.build_hostplant_offline_pack import (  # noqa: E402
    FOLDER as HOST_GUIDE_FOLDER, expand_association, read_thumbs, thumb_errors)
from scripts.host_plants.publish_audited_associations import EVIDENCE_TIERS, private_text  # noqa: E402
from scripts.topojson_codec import topology_features  # noqa: E402
from scripts.wbin_codec import decode_wbin, gunzip_if_needed  # noqa: E402

SANGER = 'Sanger Institute'
DORE = 'Dore et al. (2022)'
SOURCES = {SANGER, DORE, 'iNaturalist', 'GBIF (Museums & other)'}
COMPACT_CHUNKS = {f'{tribe}_{source}' for tribe in ('ithomiini', 'heliconiini', 'haeterini')
                  for source in ('gbif_other', 'inaturalist')}
PACKS = {'lite-field', 'region-ecuador', 'region-tropical-andes', 'clade-ithomiini', 'clade-heliconiini',
         'clade-haeterini', 'full-atlas', 'basemap-neotropics', 'host-plants-guide'}
DORE_RECORDS = 19271
HOST_RECORDS = 2546
PLANT_PHOTOS = 481
DIST_LIMIT = 750_000_000
ICONS = {'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'}


def unpack(path, size, raw_size, raw_sha256):
    """The checked content of a content-hashed .gz file."""
    packed = path.read_bytes()
    assert len(packed) == size, f'{path}: {len(packed)} bytes, expected {size}'
    raw = gunzip_if_needed(packed)
    assert packed != raw, f'{path} is not gzip'
    assert len(raw) == raw_size, path
    digest = hashlib.sha256(raw).hexdigest()
    assert digest == raw_sha256, path
    assert path.name.split('.')[1] == digest[:12], f'{path} is not named after its content'
    return raw


def validate_guide_core(raw, file, data, host_records):
    """The records of the offline host-plant guide against the table and the photo counts shipped beside it."""
    core = json.loads(raw)
    table = json.loads((data / 'host_plants' / 'host_plant_associations.json').read_bytes())['associations']
    taxa = json.loads((data / 'host_plants' / 'host_plant_layers_manifest.json').read_bytes())['taxa']
    assert len(core['associations']) == len(table) == file['host_record_count'] == host_records, len(core['associations'])
    assert [tier['key'] for tier in core['evidence_tiers']] == list(EVIDENCE_TIERS)
    for row, entry in zip(table, core['associations']):
        for field, value in expand_association(core, entry).items():
            assert (value or None) == (row[field] or None), f"{row['id']}: {field} differs from the table"
    assert not private_text(core), private_text(core)
    counts = {taxon['slug']: {'total': taxon['eligible_photo_count'], 'commercial_safe': taxon['commercial_safe_photo_count']}
              for taxon in taxa if taxon.get('eligible_photo_count')}
    assert core['gallery_photo_counts'] == counts, 'Photo counts of the host-plant guide'
    return {plant['slug'] for plant in core['plants'] if plant['thumb']}


def validate_guide_photos(raw, file, data, plant_photos):
    """The offline plant photos: whole, licensed and credited, and the same as the single files."""
    header, images = read_thumbs(raw)
    assert len(images) == file['photo_count'] == plant_photos, len(images)
    assert not thumb_errors(header['entries']), thumb_errors(header['entries'])[:5]
    folder = data.parent / HOST_GUIDE_FOLDER / 'thumbs'
    assert {path.stem: path.read_bytes() for path in folder.iterdir()} == images, 'Single plant photos differ from the pack'
    return set(images)


def validate_compact(root, manifest, dore_records=DORE_RECORDS, host_records=HOST_RECORDS, plant_photos=PLANT_PHOTOS):
    """Every compact file of a build, against the manifest, the pack catalog and the plain JSON kept beside them."""
    data = root / 'data'
    assert manifest['compact_format'] == 'wbin-gz-v1'
    chunk_ids = [chunk['id'] for chunk in manifest['chunks']]
    assert len(chunk_ids) == len(set(chunk_ids)) and set(chunk_ids) == COMPACT_CHUNKS, chunk_ids

    referenced, contents = set(), {}
    for chunk in manifest['chunks']:
        assert chunk['format'] == 'wbin-gz-v1' and chunk['bytes'] == chunk['gzip_bytes']
        url = f"data/{chunk['path']}"
        rows = decode_wbin(unpack(root / url, chunk['bytes'], chunk['raw_bytes'], chunk['raw_sha256']))
        assert len(rows) == chunk['count'] > 0, url
        assert {(row['tribe'], row['source']) for row in rows} == {(chunk['tribe'], chunk['source'])}, url
        referenced.add(url)
        contents[url] = Counter({(chunk['tribe'], chunk['source']): len(rows)})
        regional = Counter((row['country'], row['tribe'], row['source']) for row in rows)
        contents.setdefault('by_country', Counter()).update(regional)
    for source, file in ((SANGER, 'map_points_sanger.json'), (DORE, 'map_points_dore.json')):
        info = manifest['sources'][source]
        # The lab app (ithomiini_database/server/maps-tools.mjs) reads these two as plain JSON.
        assert info['file'] == file and (data / file).is_file(), f'Missing {file}'
        url = f"data/{info['compact_path']}"
        rows = decode_wbin(unpack(root / url, info['compact_bytes'], info['raw_bytes'], info['raw_sha256']))
        assert rows == json.loads((data / file).read_bytes()), f'{url} differs from {file}'
        assert len(rows) == info['records'] and {row['source'] for row in rows} == {source}, url
        referenced.add(url)
        if source == DORE:
            assert len(rows) == dore_records, len(rows)
            contents['by_country'].update((row['country'], row['tribe'], source) for row in rows)

    catalog = json.loads((data / 'offline_packs.json').read_bytes())
    assert catalog['compact_format'] == manifest['compact_format'] and re.fullmatch(r'[0-9a-f]{16}', catalog['build_id'])
    packs = {pack['id']: pack for pack in catalog['packs']}
    assert set(packs) == PACKS and len(catalog['packs']) == len(PACKS), sorted(packs)
    checked, pictured = {}, {}
    for pack in catalog['packs']:
        files = pack['files']
        assert files and len({file['url'] for file in files}) == len(files), pack['id']
        assert pack['download_bytes'] == sum(file['download_bytes'] for file in files) > 0, pack['id']
        assert pack['raw_bytes'] == sum(file['raw_bytes'] for file in files) > 0, pack['id']
        assert pack['record_count'] == sum(file.get('record_count') or 0 for file in files), pack['id']
        for file in files:
            assert checked.setdefault(file['url'], file) == file, f"{file['url']} is described in two ways"
    for url, file in checked.items():
        if file['kind'] == 'json':
            raw = (root / url).read_bytes()
            assert len(raw) == file['raw_bytes'] and hashlib.sha256(raw).hexdigest() == file['raw_sha256'], url
            continue
        if file['kind'] == 'hostplant-thumbs':
            raw = (root / url).read_bytes()
            digest = hashlib.sha256(raw).hexdigest()
            assert len(raw) == file['raw_bytes'] == file['download_bytes'] and digest == file['raw_sha256'], url
            assert url.endswith(f'.{digest[:12]}.himg'), f'{url} is not named after its content'
            referenced.add(url)
            pictured['photos'] = validate_guide_photos(raw, file, data, plant_photos)
            continue
        raw = unpack(root / url, file['download_bytes'], file['raw_bytes'], file['raw_sha256'])
        referenced.add(url)
        if file['kind'] == 'regional-occurrences':
            rows = decode_wbin(raw)
            assert len(rows) == file['record_count'] > 0, url
            assert SANGER not in {row['source'] for row in rows}, f'{url} repeats Sanger records'
            assert {row['country'] for row in rows} <= set(file['countries']), url
            counts = Counter((row['tribe'], row['source']) for row in rows)
            assert counts == Counter({(c['tribe'], c['source']): c['count'] for c in file['record_counts']}), url
            expected = Counter()
            for (country, tribe, source), count in contents['by_country'].items():
                if country in file['countries']:
                    expected[tribe, source] += count
            assert counts == expected, f'{url} is incomplete'
        elif file['kind'] == 'area-cells':
            cells = json.loads(raw)
            assert len(cells) == file['cell_count'] > 0, url
            folder = data / 'host_plants' / 'area_cells'
            assert all(cell == json.loads((folder / f'{name}.json').read_bytes()) for name, cell in cells.items()), url
        elif file['kind'] == 'summary':
            summary = json.loads(raw)
            assert summary['record_count'] == sum(info['records'] for info in manifest['sources'].values()), url
            assert len(summary['species']) == file['species_count'], url
        elif file['kind'] == 'basemap':
            topology = json.loads(raw)
            assert all(topology_features(topology, layer) for layer in topology['objects']), url
        elif file['kind'] == 'hostplant-core':
            pictured['core'] = validate_guide_core(raw, file, data, host_records)
        else:
            assert file['kind'] == 'occurrences', file['kind']
    assert pictured['core'] == pictured['photos'], 'The guide and its photo file name different plants'
    guide = manifest['host_plant_guide_pack']
    assert [f"data/{guide[part]['path']}" for part in ('core', 'thumbs')] == [
        file['url'] for file in packs[guide['id']]['files']], 'host_plant_guide_pack'
    assert set(manifest['basemaps']) == {'americas_offline', 'world_offline', 'neotropics_relief'}
    assert {info['path'] for info in manifest['basemaps'].values()} <= set(checked)
    assert f"data/{manifest['lite_field_summary']['path']}" in checked

    present = {path.relative_to(root).as_posix() for path in root.rglob('*')
               if path.is_file() and re.search(r'\.((wbin|topojson|json)(\.gz)?|himg)$', path.name)
               and (path.suffix in {'.gz', '.himg'} or path.parent == data / 'occurrences')}
    assert present == referenced, f'Unreferenced or missing files: {sorted(present ^ referenced)}'


def png_size(path):
    """Width and height of a PNG, or None for any other file."""
    head = path.read_bytes()[:24]
    return struct.unpack('>II', head[16:24]) if head[:8] == b'\x89PNG\r\n\x1a\n' else None


def validate_app(root):
    """The files that make a build installable and usable offline."""
    app = json.loads((root / 'manifest.webmanifest').read_text())
    # The site lives in a sub-folder, so every address has to be relative.
    for key in ('start_url', 'scope'):
        assert app[key].startswith('./'), f'{key} is not relative: {app[key]}'
    assert app['name'] and app['short_name'] and app['display'] == 'standalone'
    for name in sorted(ICONS):
        icon = root / 'icons' / name
        assert icon.is_file() and icon.stat().st_size > 0, f'Missing icon {name}'
        assert name.endswith('.svg') or png_size(icon), f'{name} is not a PNG'
    for icon in app['icons']:
        assert not re.match(r'/|[a-z]+:', icon['src']), f"Icon address is not relative: {icon['src']}"
        path = root / icon['src']
        assert path.is_file(), f"Missing icon {icon['src']}"
        if path.suffix == '.png':
            assert icon['sizes'] == '{}x{}'.format(*png_size(path)), f"{icon['src']} is not {icon['sizes']}"
    assert {'192x192', '512x512'} <= {icon['sizes'] for icon in app['icons']}, 'Browsers ask for 192 and 512 px icons'
    assert any('maskable' in icon.get('purpose', '') for icon in app['icons'])
    page = (root / 'index.html').read_text()
    assert 'rel="manifest"' in page and 'rel="apple-touch-icon"' in page

    worker = (root / 'sw.js').read_text()
    for placeholder in ('__BUILD_HASH__', '__CRITICAL_SHELL_ASSETS__'):
        assert placeholder not in worker, f'sw.js still has {placeholder}'
    build = json.loads((root / 'version.json').read_text())['build']
    assert re.fullmatch(r'[0-9a-f]{12}', build), build
    assert f'${{SHELL_PREFIX}}{build}`' in worker, 'sw.js and version.json are of different builds'
    shell = json.loads(re.search(r'^const CRITICAL_SHELL_ASSETS = (\[.*?\])$', worker, re.S | re.M).group(1))
    assert len(shell) == len(set(shell)) and shell[0] == './', 'Offline file list'
    missing = [url for url in shell[1:] if not url.startswith('./') or not (root / url).is_file()]
    assert not missing, f'The offline file list names files that are not in the build: {missing}'
    manifest = json.loads((root / 'data' / 'data_manifest.json').read_text())
    startup = next(info for info in manifest['sources'].values() if info.get('default'))
    needed = {'./index.html', './manifest.webmanifest', './data/data_manifest.json', './data/offline_packs.json',
              f"./data/{startup['compact_path']}", f"./data/{manifest['lite_field_summary']['path']}",
              f"./data/{manifest['host_plant_guide_pack']['core']['path']}",
              *(f"./{manifest['basemaps'][name]['path']}" for name in ('americas_offline', 'world_offline')),
              *(f'./icons/{name}' for name in ICONS), *(f'./{url}' for url in local_photos(root)),
              *(f'./assets/{path.name}' for path in (root / 'assets').iterdir() if path.suffix in {'.js', '.css'})}
    assert needed <= set(shell), f'Not kept for offline use: {sorted(needed - set(shell))}'


def local_photos(root):
    """Mimicry photos that ship with the atlas, as addresses relative to the site root."""
    rings = json.loads((root / 'data' / 'mimicry_representatives.json').read_bytes())['rings']
    return {rep['image_url'] for reps in rings.values() for rep in reps if not re.match(r'[a-z]+:|//', rep['image_url'])}


def validate(root):
    data = root / 'data'
    manifest = json.loads((data / 'data_manifest.json').read_text())
    compact = root.name == 'dist'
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
        assert 0 <= chunk['species_count'] <= chunk['count']
        # The final build holds the record chunks in their compact form only.
        packed = path.read_bytes()
        rows = decode_wbin(gunzip_if_needed(packed)) if compact else json.loads(packed)
        assert len(rows) == chunk['count'] > 0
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
    assert set((data / 'occurrences').glob('*.json')) == (set() if compact else paths)
    for source, info in manifest['sources'].items():
        if 'file' in info:
            rows = json.loads((data / info['file']).read_bytes())
            totals[source] = len(rows)
            # map_points_dore.json is not in git, so a local copy can be older than the code that builds it.
            assert source != DORE or all('taxon_status' in row for row in rows), (
                f"{info['file']} predates the current taxonomy: run python scripts/process_data.py --build-dore-layer")
            ring_counts.update(row['mimicry_ring'] for row in rows)
        else:
            assert info['chunks'] == [c['id'] for c in manifest['chunks'] if c['source'] == source]
        assert totals[source] == info['records'], source
    if 'ring_counts' in manifest:
        assert set(manifest['ring_counts']) == {*manifest['ring_tribes'], 'Sex-dependent'}
        for ring, count in manifest['ring_counts'].items():
            assert ring_counts[ring] == count, (ring, count, ring_counts[ring])
    assert totals.get(DORE) == DORE_RECORDS, totals.get(DORE)
    assert set(totals) == set(manifest['sources'])
    assert set(totals) == SOURCES, set(totals)
    assert (data / 'taxonomy_search_aliases.json').exists(), 'Missing taxonomy_search_aliases.json'
    shipped = {path.relative_to(root).as_posix() for path in (root / 'images' / 'mimicry').iterdir()}
    assert local_photos(root) == shipped, f'Mimicry photos: {sorted(local_photos(root) ^ shipped)}'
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
    if compact:
        files = [p for p in root.rglob('*') if p.is_file()]
        unwanted = caches | {'taxonomic_corrections_applied.json', 'taxonomic_curation_report.json', '.build_state.json'}
        assert not any(p.name in unwanted for p in files)
        validate_compact(root, manifest)
        validate_app(root)
        size = sum(p.stat().st_size for p in files)
        assert size <= DIST_LIMIT, size
        print(f'{len(files)} files, {size / 1e6:.1f} MB')
    print(dict(totals))


if __name__ == '__main__':
    validate(Path(sys.argv[1]))
