import io
import sys
import unittest
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'scripts'))

from scripts import process_data as pipeline
from scripts.refresh_sequencing_evidence import read_runs


class SequencingEvidenceTests(unittest.TestCase):
    def test_positive_yield_only_uses_the_run_table_and_platform_yield_field(self):
        html = """
        var sts = [{"specimen":"listed"}];
        var pacbio = [{"specimen":"zero", "sum":0}, {"specimen":"a","sum":1}];
        var illumina = [{"specimen":"wrong_field","sum":5}, {"specimen":"b","total_length":3}];
        var ont = [{"specimen":"c","sum":4}];
        var asm = [{"specimen":"assembly","sum":6}];
        """
        self.assertEqual(read_runs(html), {'a': ['pacbio'], 'b': ['illumina'], 'c': ['ont']})

    def test_verified_run_has_specific_positive_source(self):
        row = {'ToLID': 'ilMecMess1', 'SPECIES': 'Mechanitis messenoides'}
        self.assertEqual(pipeline.sequencing_fields(row), {
            'sequencing_status': 'Sequenced',
            'sequencing_tolid': 'ilMecMess1',
            'sequencing_url': 'https://tolqc.cog.sanger.ac.uk/meier/insects/Mechanitis_messenoides/',
        })

    def test_species_conflict_has_no_verified_yield_link(self):
        row = {'ToLID': 'ilMecMess2', 'SPECIES': 'Cithaerias aurorina'}
        self.assertEqual(pipeline.sequencing_fields(row), {'sequencing_status': 'Manifest only'})

    def test_collection_and_manifest_evidence_do_not_imply_a_run_or_a_negative(self):
        row = {'ToLID': 'ilNotRun1', 'Tube_1_rack': 'FK00268450', 'Tube_1_tissue': 'NOT_COLLECTED'}
        self.assertEqual(pipeline.determine_sequencing_status(row), 'Unverified')
        row['Tube_2_tissue'] = 'THORAX'
        self.assertEqual(pipeline.determine_sequencing_status(row), 'Tissue only')
        row['Tube_2_manifest'] = 'MEIER_000071'
        self.assertEqual(pipeline.determine_sequencing_status(row), 'Manifest only')

    def test_frozen_layer_requires_same_specimen_and_holds_ambiguous_joins(self):
        sheet = io.StringIO(
            'CAM_ID,DECIMAL_LATITUDE,DECIMAL_LONGITUDE,Collection_date,SPECIES,ToLID\n'
            'CAM001,1,2,,Mechanitis messenoides,ilMecMess1\n'
            'CAM002,1,2,,Mechanitis messenoides,ilMecMess1\n'
            'CAM002,1,2,,Mechanitis messenoides,Not in STS\n'
        )
        first = {'id': 'CAM001', 'lat': 1, 'lng': 2, 'source': 'Sanger Institute',
                 'scientific_name': 'Mechanitis messenoides', 'sequencing_status': 'Sequenced'}
        records = [first, dict(first, id='CAM002'), dict(first, lat=9, sequencing_url='stale')]
        pipeline.apply_snapshot(records, sheet)
        self.assertEqual([x['sequencing_status'] for x in records],
                         ['Sequenced', 'Unverified', 'Unverified'])
        self.assertNotIn('sequencing_url', records[2])

    def test_public_manifest_identifiers_are_limited_to_public_positive_reports(self):
        self.assertTrue(pipeline._SEQUENCING['manifest'])
        self.assertTrue(set(pipeline._SEQUENCING['manifest']) <= pipeline._POSITIVE_YIELD.keys())
        with patch.dict(pipeline._SEQUENCING, manifest_records=['CAM000001']):
            self.assertEqual(pipeline.determine_sequencing_status(
                {'CAM_ID': 'NA', 'CAM_ID_insectary': 'CAM000001'}), 'Manifest only')

    def test_tracker_counts_unmatched_manifest_ids_and_excludes_aliases(self):
        import json
        import tempfile
        from scripts.refresh_sequencing_evidence import coverage_summary
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            (base / 'keycheck.json').write_text(json.dumps({
                'timestamp': '2026-12-11', 'manifest': ['private', 'ilMec1'], 'collection': ['ilMec1'],
            }))
            (base / 'manifest-review.csv').write_text(
                'ToLID,Genus in Ithomiini reference,Other matching fields\nprivate,Yes,None\n')
            (base / 'Mechanitis_lysimnia.json').write_text(json.dumps(
                {'ilMec1': ['pacbio'], 'ilMec2': ['illumina'], 'alias': ['ont']}))
            summary = coverage_summary(base, base)
            self.assertEqual(summary['unmatched'], 1)
            self.assertEqual(summary['noOtherKey'], 1)
            self.assertEqual(summary['mechanitis']['Mechanitis lysimnia'], {
                'matched': 1, 'missing': ['ilMec2'], 'aliases': 1,
            })
            self.assertNotIn('private', json.dumps(summary))
