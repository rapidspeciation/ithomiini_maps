import csv
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scripts import gbif_download_api


class GbifDownloadApiTests(unittest.TestCase):
    def test_validate_genus_match_rejects_higher_rank_and_wrong_family(self):
        ok, reason = gbif_download_api._validate_genus_match(
            "Mechanitis",
            {
                "matchType": "HIGHERRANK",
                "rank": "FAMILY",
                "canonicalName": "Nymphalidae",
                "order": "Lepidoptera",
                "family": "Nymphalidae",
            },
        )
        self.assertFalse(ok)
        self.assertEqual(reason, "matched_higher_rank")

        ok, reason = gbif_download_api._validate_genus_match(
            "Charis",
            {
                "matchType": "EXACT",
                "rank": "GENUS",
                "canonicalName": "Charis",
                "order": "Coleoptera",
                "family": "Cerambycidae",
            },
        )
        self.assertFalse(ok)
        self.assertEqual(reason, "wrong_order:Coleoptera")

        # Dismorphia (Pieridae) mimics ithomiines: a Lepidoptera genus outside Nymphalidae is rejected too.
        ok, reason = gbif_download_api._validate_genus_match(
            "Dismorphia",
            {
                "matchType": "EXACT",
                "rank": "GENUS",
                "canonicalName": "Dismorphia",
                "order": "Lepidoptera",
                "family": "Pieridae",
            },
        )
        self.assertFalse(ok)
        self.assertEqual(reason, "wrong_family:Pieridae")

    def test_get_genus_taxon_key_requires_exact_canonical_name(self):
        class MockResponse:
            def raise_for_status(self):
                return None

            def json(self):
                return {
                    "usageKey": 1920474,
                    "matchType": "FUZZY",
                    "rank": "GENUS",
                    "canonicalName": "Patia",
                    "order": "Lepidoptera",
                    "family": "Pieridae",
                }

        with patch("scripts.gbif_download_api.requests.get", return_value=MockResponse()):
            key, validation = gbif_download_api.get_genus_taxon_key(
                "Patricia",
                expected_family=None,
            )

        self.assertIsNone(key)
        self.assertEqual(validation["reason"], "wrong_name:Patia")

    def test_cached_taxon_keys_are_pruned_to_configured_genera(self):
        genera, validation = gbif_download_api.validate_cached_taxon_keys(
            {"Mechanitis": 1902433, "Charis": 8416631},
            ["Mechanitis"],
        )

        self.assertEqual(genera, {"Mechanitis": 1902433})
        self.assertIn(
            {
                "query": "Charis",
                "usageKey": 8416631,
                "accepted": False,
                "reason": "not_in_configured_download_list",
            },
            validation,
        )



class OccurrenceImportTests(unittest.TestCase):
    def test_import_keeps_each_records_sex_and_collection_date(self):
        # process_data and the map's filters read these two fields from the import.
        columns = ['gbifID', 'decimalLatitude', 'decimalLongitude', 'genus', 'specificEpithet',
                   'scientificName', 'sex', 'eventDate']
        rows = [
            ['11', '-1', '-77', 'Ithomia', 'salapia', 'Ithomia salapia Hewitson, 1852', 'FEMALE', '2019-03-14'],
            ['12', '-1', '-77', 'Ithomia', 'salapia', 'Ithomia salapia Hewitson, 1852', 'MALE', '1997-11-07/1997-11-10'],
            ['13', '-1', '-77', 'Ithomia', 'salapia', 'Ithomia salapia Hewitson, 1852', '', ''],
        ]
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'occurrence.txt'
            with open(path, 'w', encoding='utf-8', newline='') as handle:
                writer = csv.writer(handle, delimiter='\t')
                writer.writerow(columns)
                writer.writerows(rows)
            records, _ = gbif_download_api.process_occurrence_file(path)

        by_id = {record['id']: record for record in records}
        self.assertEqual((by_id['11']['sex'], by_id['11']['collection_date']), ('FEMALE', '2019-03-14'))
        self.assertEqual((by_id['12']['sex'], by_id['12']['collection_date']), ('MALE', '1997-11-07/1997-11-10'))
        # A blank cell stays without a sex or date (None or empty), never another record's value.
        self.assertIn(by_id['13']['sex'], (None, ''))
        self.assertIn(by_id['13']['collection_date'], (None, ''))

    def test_clean_scientific_name_rejects_genus_authorship_and_preserves_binomials(self):
        # Genus-only names with lowercase-particle, curly-apostrophe, or Unicode authorship
        # must NOT become species binomials.
        rejected = [
            "Epityches d'Almeida, 1938",
            "Epityches d’Almeida, 1938",
            "Epityches d'Almeida",
            "Epityches (Epityches) d'Almeida, 1938",
            "Epityches de la Torre, 1950",
            "Epityches de la Torre",
            "Epityches de",
            "Epityches van der Heijden, 2025",
            "Epityches van der Heijden",
            "Epityches cf. eupompe",
            "Melinaea Hübner, 1816",
            "Epityches sp.",
            "Epityches",
            "Ithomiini Godman & Salvin, 1879",
            "Godyridina d'Almeida, 1941",
            "Nymphalidae Rafinesque, 1815",
            "BOLD:AAA1234",
            "",
            None,
        ]
        for raw in rejected:
            with self.subTest(rejected=raw):
                self.assertIsNone(gbif_download_api.clean_scientific_name(raw))

        # Explicit scientificNameAuthorship also strips yearless authorship safely.
        self.assertIsNone(
            gbif_download_api.clean_scientific_name("Epityches d'Almeida", authorship="d'Almeida")
        )

        # Valid species binomials (including particle/Unicode authors and subgenus) remain intact.
        accepted = {
            "Epityches eupompe (Geyer, 1832)": "Epityches eupompe",
            "Epityches (Epityches) eupompe (Geyer, 1832)": "Epityches eupompe",
            "Ithomia arduinna d'Almeida, 1952": "Ithomia arduinna",
            "Ithomia salapia de la Torre, 1950": "Ithomia salapia",
            "Mechanitis lysimnia van der Heijden, 2025": "Mechanitis lysimnia",
            "Dircenna dero (Hübner, [1823])": "Dircenna dero",
            "Ithomia salapia derasa Hewitson, 1855": "Ithomia salapia",
        }
        for raw, expected in accepted.items():
            with self.subTest(accepted=raw):
                self.assertEqual(gbif_download_api.clean_scientific_name(raw), expected)

    def test_higher_match_requires_verified_verbatim_and_explicit_issue(self):
        flag = 'TAXON_MATCH_HIGHERRANK'
        row = dict(taxonRank='GENUS', genus='Oleria', tribe='Ithomiini',
                   taxonomicIssue='OTHER;' + flag, verbatimScientificName='Oleria paula')
        extract = gbif_download_api._extract_taxonomy_fields
        expected = ('Oleria paula', 'Oleria', 'paula', 'SPECIES', True)
        self.assertEqual(extract(row), expected)
        for rank in ('SUBGENUS', 'TRIBE'):
            self.assertEqual(extract(dict(row, taxonRank=rank, genus='', issue=flag,
                                          taxonomicIssue='OTHER')), expected)
        self.assertEqual(extract(dict(row, genus='Melinaea', verbatimScientificName='Melinaea lilis')),
                         ('Melinaea lilis', 'Melinaea', 'lilis', 'SPECIES', True))
        subgenus = dict(row, genus='Dione', tribe='Heliconiini', taxonRank='SUBGENUS',
                        verbatimScientificName='Agraulis vanillae')
        self.assertEqual(extract(subgenus), ('Agraulis vanillae', 'Agraulis', 'vanillae', 'SPECIES', True))
        for change in [{'taxonomicIssue': ''}, {'taxonomicIssue': flag + '_OTHER'},
                       {'tribe': 'Haeterini'}, {'genus': 'Ithomia'},
                       {'taxonRank': 'FAMILY', 'family': 'Nymphalidae'}]:
            self.assertFalse(extract(dict(row, **change))[-1])
        for name in ('Oleria sp.', 'Epityches de la Torre', 'Oleria fakename',
                     'Oleria aff. paula', 'Oleria cf. paula', 'Oleria paula cf.',
                     'Oleria indet.', 'BOLD:AAA1234', 'Oleria paula BOLD:AAA1234',
                     'Oleria paula x onega', 'Oleria paula DHJ01', 'Oleria paula?',
                     'Oleria paula BOLD 1980', 'Oleria paula (Cf. Smith, 1890)'):
            genus = name.split()[0] if not name.startswith('BOLD') else 'Oleria'
            with self.subTest(name=name):
                self.assertEqual(extract(dict(row, genus=genus, verbatimScientificName=name)),
                                 (genus + ' sp.', genus, 'sp.', 'GENUS', False))

    def test_higher_match_subspecies_requires_separate_evidence(self):
        columns = ['gbifID', 'decimalLatitude', 'decimalLongitude', 'taxonRank',
                   'issue', 'verbatimScientificName', 'infraspecificEpithet']
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'occurrence.txt'
            with path.open('w', newline='') as f:
                writer = csv.writer(f, delimiter='\t', quoting=csv.QUOTE_NONE, quotechar=None)
                writer.writerow(columns)
                for i, name in enumerate(['"Melinaea lilis subsp. flavicans (Bates, 1862)"',
                                          'Melinaea lilis fakename', 'Oleria paula Weymer, 1883']):
                    writer.writerow([i, 0, -75, 'GENUS', 'TAXON_MATCH_HIGHERRANK', name, 'junk'])
            rows, _ = gbif_download_api.process_occurrence_file(path)
        self.assertEqual([(r['taxon_rank'], r['subspecies'], r['subspecies_source']) for r in rows],
                         [('SUBSPECIES', 'flavicans', 'verbatim_name'),
                          ('SPECIES', None, None), ('SPECIES', None, None)])

    def test_import_preserves_genus_only_and_higher_rank_without_author_as_species(self):
        columns = [
            'gbifID', 'decimalLatitude', 'decimalLongitude', 'countryCode',
            'genus', 'specificEpithet', 'infraspecificEpithet', 'species',
            'taxonRank', 'scientificName', 'scientificNameAuthorship',
            'verbatimScientificName', 'order', 'family', 'subfamily', 'tribe',
        ]
        rows = [
            # Exact reproduction of the two Epityches d'Almeida, 1938 iNaturalist genus-only records
            ['4936052866', '-11.035425', '-75.3638', 'PE', 'Epityches', '', '', '', 'GENUS',
             "Epityches d'Almeida, 1938", "d'Almeida, 1938", 'Epityches',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Genus-only with missing taxonRank and missing genus column (only scientificName present)
            ['4935878693', '-11.035801', '-75.371901', 'PE', '', '', '', '', '',
             "Epityches d'Almeida, 1938", '', 'Epityches',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Genus-only with Unicode author and verbatim trinomial (e.g. GBIF 1838836240):
            # must stay genus-only, never silently dropped, never invent species or extract subspecies
            ['1838836240', '10.6', '-61.2', 'TT', 'Melinaea', '', '', '', 'GENUS',
             'Melinaea Hübner, 1816', 'Hübner, 1816', '"Melinaea crameri aurantia (Forbes, 1942)"',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Genus-only with lowercase-particle author and missing taxonRank
            ['9001', '-1', '-77', 'EC', 'Epityches', '', '', '', '',
             'Epityches de la Torre, 1950', 'de la Torre, 1950', 'Epityches',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Conflicting GENUS rank with dirty specificEpithet: explicit rank wins, never invents species
            ['9007', '-1', '-77', 'PE', 'Epityches', "d'Almeida,", '', '', 'GENUS',
             "Epityches d'Almeida, 1938", "d'Almeida, 1938", 'Epityches',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Misleading SPECIES rank on genus-only record with qualifier/authorship: downgrades to GENUS
            ['9008', '-1', '-77', 'PE', 'Epityches', '', '', '', 'SPECIES',
             "Epityches d'Almeida, 1938", "d'Almeida, 1938", 'Epityches cf. eupompe',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Higher-rank SUBTRIBE record: preserves subtribe name (not overwritten by tribe)
            ['9009', '-1', '-77', 'PE', '', '', '', '', 'SUBTRIBE',
             "Godyridina d'Almeida, 1941", "d'Almeida, 1941", 'Godyridina',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Higher-rank TRIBE record: preserved without silent drop, no invented genus/species
            ['9002', '-1', '-77', 'PE', '', '', '', '', 'TRIBE',
             'Ithomiini Godman & Salvin, 1879', 'Godman & Salvin, 1879', 'Ithomiini',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Higher-rank SUBFAMILY record: tribe stays None (not falsely defaulted to Ithomiini)
            ['9003', '-1', '-77', 'PE', '', '', '', '', 'SUBFAMILY',
             'Danainae Boisduval, 1833', 'Boisduval, 1833', 'Danainae',
             'Lepidoptera', 'Nymphalidae', 'Danainae', ''],
            # Higher-rank FAMILY record: tribe stays None
            ['9004', '-1', '-77', 'PE', '', '', '', '', 'FAMILY',
             'Nymphalidae Rafinesque, 1815', 'Rafinesque, 1815', 'Nymphalidae',
             'Lepidoptera', 'Nymphalidae', '', ''],
            # Higher-rank ORDER record: family and tribe stay None
            ['9010', '-1', '-77', 'PE', '', '', '', '', 'ORDER',
             'Lepidoptera Linnaeus, 1758', 'Linnaeus, 1758', 'Lepidoptera',
             'Lepidoptera', '', '', ''],
            # Valid species record in same genus must remain completely unaffected
            ['9005', '-23.5', '-46.6', 'BR', 'Epityches', 'eupompe', '', 'Epityches eupompe', 'SPECIES',
             'Epityches eupompe (Geyer, 1832)', '(Geyer, 1832)', 'Epityches eupompe',
             'Lepidoptera', 'Nymphalidae', 'Danainae', 'Ithomiini'],
            # Unparseable barcode-only row with no genus/higher rank is explicitly skipped
            ['9006', '-1', '-77', 'PE', '', '', '', '', '',
             'BOLD:AAA1234', '', 'BOLD:AAA1234', '', '', '', ''],
        ]
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'occurrence.txt'
            with open(path, 'w', encoding='utf-8', newline='') as handle:
                writer = csv.writer(handle, delimiter='\t')
                writer.writerow(columns)
                writer.writerows(rows)
            records, _ = gbif_download_api.process_occurrence_file(path)

        by_id = {r['id']: r for r in records}
        expected_ids = {
            '4936052866', '4935878693', '1838836240', '9001', '9007', '9008',
            '9009', '9002', '9003', '9004', '9010', '9005',
        }
        # All 12 valid taxonomic records preserved (no silent drops); only BOLD barcode skipped
        self.assertEqual(set(by_id.keys()), expected_ids)

        # Genus-only records: no author as species, no invented species, no subspecies, rank preserved
        for gid, exp_genus in [
            ('4936052866', 'Epityches'),
            ('4935878693', 'Epityches'),
            ('1838836240', 'Melinaea'),
            ('9001', 'Epityches'),
            ('9007', 'Epityches'),
            ('9008', 'Epityches'),
        ]:
            rec = by_id[gid]
            self.assertEqual(rec['scientific_name'], f'{exp_genus} sp.')
            self.assertEqual(rec['genus'], exp_genus)
            self.assertEqual(rec['species'], 'sp.')
            self.assertIsNone(rec['subspecies'])
            self.assertIsNone(rec['subspecies_source'])
            self.assertEqual(rec['taxon_rank'], 'GENUS')

        # Higher-rank records preserved cleanly without inventing lower-rank defaults
        self.assertEqual((by_id['9009']['scientific_name'], by_id['9009']['genus'], by_id['9009']['species'], by_id['9009']['taxon_rank'], by_id['9009']['tribe']), ('Godyridina', 'Unknown', '(tribe)', 'SUBTRIBE', 'Ithomiini'))
        self.assertEqual((by_id['9002']['scientific_name'], by_id['9002']['genus'], by_id['9002']['species'], by_id['9002']['taxon_rank'], by_id['9002']['tribe']), ('Ithomiini', 'Unknown', '(tribe)', 'TRIBE', 'Ithomiini'))
        self.assertEqual((by_id['9003']['scientific_name'], by_id['9003']['genus'], by_id['9003']['species'], by_id['9003']['taxon_rank'], by_id['9003']['tribe']), ('Danainae', 'Unknown', '(family)', 'SUBFAMILY', None))
        self.assertEqual((by_id['9004']['scientific_name'], by_id['9004']['genus'], by_id['9004']['species'], by_id['9004']['taxon_rank'], by_id['9004']['tribe']), ('Nymphalidae', 'Unknown', '(family)', 'FAMILY', None))
        self.assertEqual((by_id['9010']['scientific_name'], by_id['9010']['genus'], by_id['9010']['species'], by_id['9010']['taxon_rank'], by_id['9010']['family'], by_id['9010']['tribe']), ('Lepidoptera', 'Unknown', 'sp.', 'ORDER', None, None))

        # Valid species unaffected
        self.assertEqual((by_id['9005']['scientific_name'], by_id['9005']['genus'], by_id['9005']['species'], by_id['9005']['taxon_rank']), ('Epityches eupompe', 'Epityches', 'eupompe', 'SPECIES'))

        # Verify country-code standardization via country_utils / pycountry
        self.assertEqual(by_id['4936052866']['country'], 'Peru')
        self.assertEqual(by_id['9005']['country'], 'Brazil')


    def test_two_layer_gbif_split_and_verified_inat_deduplication(self):
        self.assertEqual(
            gbif_download_api.get_source({'datasetKey': gbif_download_api.INATURALIST_DATASET_KEY}),
            'iNaturalist',
        )
        self.assertEqual(
            gbif_download_api.get_source({'institutionCode': 'MZFC-FC-UNAM'}),
            'GBIF (Museums & other)',
        )
        self.assertEqual(
            gbif_download_api.get_source({'institutionCode': 'USNM'}),
            'GBIF (Museums & other)',
        )

        records = [
            {
                'id': '100',
                'source': 'iNaturalist',
                'observation_url': 'https://www.inaturalist.org/observations/9082373',
                'scientific_name': 'Dione vanillae',
            },
            {
                'id': '2621934341',
                'source': 'GBIF (Museums & other)',
                'institution_code': 'BioDiversity4All',
                'dataset_name': 'BioDiversity4All Research-grade Observations',
                'observation_url': 'https://www.biodiversity4all.org/observations/9082373',
                'image_url': 'https://static.inaturalist.org/photos/12264264/medium.jpg',
                'scientific_name': 'Dione vanillae',
            },
            {
                'id': '5098766390',
                'source': 'GBIF (Museums & other)',
                'institution_code': 'FGA',
                'dataset_name': 'Red de Monitoreo',
                'observation_url': 'https://www.inaturalist.org/projects/red-de-monitoreo-participativo-de-biodiversidad-cartama-suroeste',
                'image_url': None,
                'scientific_name': 'Heliconius erato',
            },
        ]
        kept, dropped = gbif_download_api.drop_verified_inat_duplicates(records)
        self.assertEqual([r['id'] for r in kept], ['100', '5098766390'])
        self.assertEqual([d['gbif_id'] for d in dropped], ['2621934341'])
        self.assertEqual(dropped[0]['matched_inat_observation_id'], '9082373')


if __name__ == "__main__":
    unittest.main()
