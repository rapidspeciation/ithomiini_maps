import gzip
import json

import pandas as pd
import pytest

from scripts import gbif_download_api as gbif, process_data, spatial_qc
from scripts.curation import output
from scripts.check_release import validate


def test_download_scope():
    request = gbif.atlas_request()
    predicates = request['predicate']['predicates']
    taxon = next(q for q in predicates if q.get('key') == 'TAXON_KEY')
    assert request['checklistKey'] == taxon['checklistKey'] == gbif.CHECKLIST
    assert set(taxon['values']) == {'93N4B', '93N48', '93N47'}
    for key, lower, upper in [('DECIMAL_LATITUDE', '-40', '25'), ('DECIMAL_LONGITUDE', '-120', '-30')]:
        assert {p['type']: p['value'] for p in predicates if p.get('key') == key} == {
            'greaterThanOrEquals': lower, 'lessThanOrEquals': upper,
        }


def test_collection_exact_match_only():
    df = pd.DataFrame([
        dict(scientific_name=name, family='NOT_FOUND', tribe='NOT_FOUND', genus='NOT_FOUND')
        for name in ['Cithaerias aurora', 'Unresolved sp.']
    ])
    process_data.resolve_collection_taxonomy(df)
    assert tuple(df.loc[0, ['family', 'tribe', 'genus']]) == ('Nymphalidae', 'Haeterini', 'Cithaerias')
    assert pd.isna(df.loc[1, 'tribe']) and pd.isna(df.loc[1, 'family'])


def test_no_default_tribe(tmp_path):
    path = tmp_path / 'occurrence.txt'
    path.write_text('gbifID\tdecimalLatitude\tdecimalLongitude\tscientificName\ttaxonRank\n'
                    '1\t-1\t-76\tHeliconius melpomene\tSPECIES\n')
    rows, _ = gbif.process_occurrence_file(path)
    assert rows[0]['family'] is None and rows[0]['tribe'] is None


def test_split_by_encoded_size(tmp_path, monkeypatch):
    monkeypatch.setattr(output, 'OUTPUT_DIR', tmp_path)
    rows = [dict(scientific_name='Cithaerias aurora', locality='é' * 20)] * 5
    parts = list(output.write_chunks(rows, 'inat', 'Haeterini', 'iNaturalist', limit=200))
    assert len(parts) > 1
    assert all(part['bytes'] <= 200 for part in parts)
    assert [row for part in parts for row in json.loads((tmp_path / part['path']).read_bytes())] == rows


def test_box_and_quality_boundaries():
    frame = pd.DataFrame(dict(lat=[-40, 25, 25.01, 0], lng=[-120, -30, -29, -75],
                              coordinate_uncertainty=[10000, 10001, 0, None]))
    assert spatial_qc.compute_spatial_qc(frame)['outside_bbox'].tolist() == [False, False, True, False]
    assert spatial_qc.compute_gbif_quality_flags(frame)['high_uncertainty'].tolist() == [False, True, False, False]


def test_manifest_gbif_sources_covered_by_spatial_qc():
    manifest = json.loads((output.OUTPUT_DIR / 'data_manifest.json').read_text())
    manifest_gbif_sources = {
        src for src in manifest['sources']
        if 'GBIF' in src or src == 'iNaturalist'
    }
    assert manifest_gbif_sources == {'iNaturalist', 'GBIF (Museums & other)'}
    assert manifest_gbif_sources <= spatial_qc.GBIF_SOURCES


def test_published_manifest_and_file_sizes():
    validate(output.OUTPUT_DIR.parent)
    data = output.OUTPUT_DIR
    manifest = json.loads((data / 'data_manifest.json').read_text())
    assert manifest['sources']['Sanger Institute']['default']
    assert manifest['sources']['Dore et al. (2022)']['file'] == 'map_points_dore.json'
    for chunk in manifest['chunks']:
        payload = (data / chunk['path']).read_bytes()
        assert chunk['gzip_bytes'] == pytest.approx(len(gzip.compress(payload, compresslevel=6)), rel=0.05)
        rows = json.loads(payload)
        taxa = manifest['taxa'][chunk['tribe']]
        for field, level in [('genus', 'genus'), ('scientific_name', 'species')]:
            assert {row[field] for row in rows if row.get(field)} <= set(taxa[level])
        names = {row['scientific_name'] for row in rows if process_data.is_species_level_row(row)}
        assert chunk['species_count'] == len(names)
        if chunk['tribe'] != 'Ithomiini':
            # Rings exist for Heliconiini s.s. only: not for Argynnina fritillaries or Haeterini.
            with_ring = {row['genus'] for row in rows if row['mimicry_ring'] != 'Unknown'}
            assert with_ring <= process_data.HELICONIINI_SS_GENERA
            assert chunk['tribe'] == 'Heliconiini' or not with_ring


def test_collection_audited_matches_and_missing_tribe():
    df = pd.DataFrame([
        dict(scientific_name=name, family=None, tribe=None, genus='NOT_FOUND')
        for name in ['Melinaea ludovica', 'Ithomia maria', 'Dioptis pallene']
    ])
    process_data.resolve_collection_taxonomy(df)
    assert tuple(df.loc[0, ['tribe', 'genus']]) == ('Ithomiini', 'Melinaea')
    assert pd.isna(df.loc[1, 'tribe'])  # variant match, not exact
    assert df.loc[2, 'family'] == 'Notodontidae' and pd.isna(df.loc[2, 'tribe'])


def test_download_validation_accepts_gbif_status_alias_only():
    request = gbif.atlas_request()
    clauses = request["predicate"]["predicates"]
    next(c for c in clauses if c.get("key") == "OCCURRENCE_STATUS")["value"] = "DETECTED"
    gbif.validate_atlas_request(request)
    clauses.pop(0)
    with pytest.raises(ValueError):
        gbif.validate_atlas_request(request)


def test_archive_barcode_and_literal_quotes(tmp_path):
    path = tmp_path / 'occurrence.txt'
    header = 'gbifID\tdecimalLatitude\tdecimalLongitude\tscientificName\ttaxonRank\tlocality\tfamily\ttribe\ttribeKey\n'
    row = '1\t-1\t-76\tBOLD:AAC7208\tUNRANKED\t"Forest\tNymphalidae\tHeliconiini\t93N48\n'
    path.write_text(header + row)
    rows, _ = gbif.process_occurrence_file(path, verify_scope=True)
    assert rows[0]['taxon_rank'] == 'TRIBE'
    assert rows[0]['tribe'] == rows[0]['scientific_name'] == 'Heliconiini'
    path.write_text(header + row.replace('93N48', '93N4B'))
    with pytest.raises(ValueError):
        gbif.process_occurrence_file(path, verify_scope=True)


def test_failed_submission_redacts_response(monkeypatch, capsys):
    credentials = dict(GBIF_USERNAME='test_account', GBIF_PASSWORD='p+ss', GBIF_EMAIL='mail@example.org')
    response = gbif.requests.Response()
    response.status_code = 400
    response._content = b'Invalid predicate for test_account mail%40example.org p%2Bss Basic abc123'
    monkeypatch.setattr(gbif.requests, 'post', lambda *args, **kwargs: response)
    with pytest.raises(SystemExit):
        gbif.submit_download_request(credentials)
    log = capsys.readouterr().out
    assert 'Invalid predicate' in log and '400' in log
    assert all(secret not in log for secret in [*credentials.values(), 'abc123', 'mail%40', 'p%2B'])
