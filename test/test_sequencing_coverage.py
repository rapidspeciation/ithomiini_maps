import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from build_sequencing_coverage import build_coverage


def test_source_totals_keep_aggregate_only_and_deduplicate_positive_labels(tmp_path):
    def write(name, data):
        (tmp_path / name).write_text(json.dumps(data))

    write('keycheck.json', dict(manifest=['ilG1', 'ilG2', 'ilPrivate3'],
                                collection=['ilG1'], timestamp='2026-12-11'))
    (tmp_path / 'manifest-review.csv').write_text(
        'ToLID,Manifest names,Notes\nilG2,Godyris duillia,secret\nilPrivate3,Ithomia salapia,secret\n')
    sheet = tmp_path / 'collection.csv'
    sheet.write_text('ToLID,SPECIES\nilG1,Ithomia salapia\n')
    write('meier-runs.json', {'PacBio': [
        ['ilG1', 'Godyris duillia', '', 10, ''],
        ['ilG2', 'Godyris duillia', '', 10, ''],
        ['ilG3', 'Ithomia salapia', '', 15, ''],
        ['ilG4', 'Ithomia salapia', '', 0, ''],
    ]})
    write('Godyris_duillia.json', {'ilG1': ['illumina'], 'ilG2': ['pacbio'], 'alias': ['ont']})
    write('Ithomia_salapia.json', None)
    result = build_coverage(tmp_path, sheet, tmp_path)
    assert 'secret' not in json.dumps(result)
    assert 'ilPrivate3' not in json.dumps(result)
    assert 'ilG4' not in json.dumps(result)
    first = result['taxa']['Godyris duillia']
    assert first['absent'] == ['ilG2']
    assert first['matched'] == first['conflicts'] == first['aliases'] == 1
    assert first['report'].endswith('/Godyris_duillia/')
    assert 'platforms' not in first
    second = result['taxa']['Ithomia salapia']
    assert second['manifest'] == 2 and second['missing'] == 1
    assert second['absent'] == ['ilG3']
    assert second['platforms'] == {'https://tolqc.cog.sanger.ac.uk/pacbio/': 1}
    (tmp_path / 'manifest-review.csv').write_text('ToLID,Manifest names\n')
    with pytest.raises(ValueError, match='disagree'):
        build_coverage(tmp_path, sheet, tmp_path)
