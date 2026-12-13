import csv
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts import gbif_download_api
from scripts.verbatim_subspecies import parse_verbatim_subspecies


class VerbatimSubspeciesTests(unittest.TestCase):
    def test_reads_subspecies_from_published_names(self):
        cases = {
            "Ithomia salapia derasa Hewitson, 1855": "derasa",
            "ithomia salapia derasa": "derasa",
            "Ithomia salapia ssp. aquinia": "aquinia",
            "Ithomia salapia subsp. travella": "travella",
            "Ithomia salapia salapia": "salapia",
            "Tithorea harmonia megara (Godart, 1819)": "megara",
            "Olyras crathis weeksi - a rare species!": "weeksi",
            # Real trinomials with author particles (must not be dropped)
            "Ithomia salapia derasa d'Almeida, 1952": "derasa",
            "Ithomia salapia derasa de la Torre, 1950": "derasa",
            "Mechanitis lysimnia utemaia van der Heijden, 2025": "utemaia",
            "ithomia salapia derasa d'almeida, 1952": "derasa",
            "ithomia salapia derasa de la torre, 1950": "derasa",
            # Real patronymic & short epithets
            "Pteronymia zerlina mielkei": "mielkei",
            "Greta ortygia pyrczi": "pyrczi",
            "Methona grandior batesi": "batesi",
            "Napeogenes sylphis ehu": "ehu",
            # ALL-CAPS museum labels with valid epithets
            "ITHOMIA SALAPIA DERASA": "derasa",
            "ITHOMIA SALAPIA DERASA HEWITSON, 1855": "derasa",
            "ITHOMIA SALAPIA DERASA D'ALMEIDA, 1952": "derasa",
            "ITHOMIA SALAPIA SSP. AQUINIA": "aquinia",
            # Explicit rank marker with Title-Case epithet
            "Ithomia salapia ssp. Aquinia": "aquinia",
        }
        for name, expected in cases.items():
            with self.subTest(name=name):
                genus, species = name.split()[:2]
                self.assertEqual(parse_verbatim_subspecies(name, f"{genus} {species}"), expected)

    def test_rejects_authors_qualifiers_and_other_species(self):
        cases = [
            ("Ithomia salapia Hewitson, 1853", "Ithomia salapia"),
            ("Ithomia salapia Hewitson 1853", "Ithomia salapia"),
            ("Ithomia salapia (Hewitson, 1853)", "Ithomia salapia"),
            ("Ithomia salapia \xa0", "Ithomia salapia"),
            ("Oleria agarista v IN", "Oleria agarista"),
            ("Mechanitis polymnia cf. casabranca", "Mechanitis polymnia"),
            ("Mechanitis polymnia f. casabranca", "Mechanitis polymnia"),
            ("Pteronymia sp.nov. RM-2004", "Pteronymia sp.nov."),
            ("Ithomia agnosia derasa", "Ithomia salapia"),
            (None, "Ithomia salapia"),
            # Yearless single capitalized authors
            ("Ithomia iphianassa Doubleday", "Ithomia iphianassa"),
            ("Episcada salvinia Bates", "Episcada salvinia"),
            ("Hypothyris euclea Latreille", "Hypothyris euclea"),
            ("Melinaea mneme Weymer", "Melinaea mneme"),
            # Two-author citations (& / and / et) and curly-brace years
            ("Dircenna relata Butler & Druce, 1862", "Dircenna relata"),
            ("Episcada pichita Lamas & Willmott, 2020", "Episcada pichita"),
            ("Velamysta desmondi Kell & Willmott, 2020", "Velamysta desmondi"),
            ("Aeria eurimedia Godman & Salvin, {1879})", "Aeria eurimedia"),
            ("dircenna relata butler & druce, 1862", "Dircenna relata"),
            ("hyalyris juninensis fox and real 1971", "Hyalyris juninensis"),
            ("episcada pichita lamas et willmott, 2020", "Episcada pichita"),
            # Compound surname in mixed-case
            ("Ithomia arduinna Ferreira d'Almeida, 1952", "Ithomia arduinna"),
            # ALL-CAPS with author syntax
            ("ITHOMIA IPHIANASSA DOUBLEDAY & HEWITSON, 1847", "Ithomia iphianassa"),
            ("ITHOMIA SALAPIA HEWITSON 1853", "Ithomia salapia"),
            # Explicit rank marker followed by author syntax
            ("Ithomia salapia ssp. Doubleday & Hewitson, 1847", "Ithomia salapia"),
            ("Ithomia salapia ssp. Hewitson 1853", "Ithomia salapia"),
            # No silent punctuation/suffix stripping
            ("Ithomia salapia derasa,", "Ithomia salapia"),
            ("Ithomia salapia (derasa)", "Ithomia salapia"),
        ]
        for name, binomial in cases:
            with self.subTest(name=name):
                self.assertIsNone(parse_verbatim_subspecies(name, binomial))

    def test_authorship_parameter_and_ambiguous_all_caps_or_lowercase_author_only(self):
        # Optional authorship guards ALL-CAPS and lowercased yearless author strings
        self.assertIsNone(
            parse_verbatim_subspecies("ITHOMIA IPHIANASSA DOUBLEDAY", "Ithomia iphianassa", authorship="Doubleday")
        )
        self.assertIsNone(
            parse_verbatim_subspecies("ithomia iphianassa doubleday", "Ithomia iphianassa", authorship="Doubleday")
        )
        # Known conservative boundary: without authorship, year, or connector, ALL-CAPS or
        # all-lowercase author-only strings are syntactically indistinguishable from real epithets.
        self.assertEqual(
            parse_verbatim_subspecies("ITHOMIA IPHIANASSA DOUBLEDAY", "Ithomia iphianassa"),
            "doubleday",
        )
        self.assertEqual(
            parse_verbatim_subspecies("ithomia iphianassa doubleday", "Ithomia iphianassa"),
            "doubleday",
        )


class OccurrenceSubspeciesTests(unittest.TestCase):
    def _run_importer(self, columns, rows):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'occurrence.txt'
            with open(path, 'w', encoding='utf-8', newline='') as handle:
                writer = csv.writer(handle, delimiter='\t')
                writer.writerow(columns)
                writer.writerows(rows)
            records, _ = gbif_download_api.process_occurrence_file(path)
        return {record['id']: record for record in records}

    def test_falls_back_to_verbatim_name_when_backbone_lacks_the_subspecies(self):
        columns = ['gbifID', 'decimalLatitude', 'decimalLongitude', 'genus', 'specificEpithet',
                   'infraspecificEpithet', 'scientificName', 'verbatimScientificName']
        rows = [
            ['1', '-1', '-77', 'Ithomia', 'salapia', 'travella', 'Ithomia salapia travella Haensch, 1903', ''],
            ['2', '-1', '-77', 'Ithomia', 'salapia', '', 'Ithomia salapia Hewitson, 1852', 'Ithomia salapia derasa'],
            ['3', '-1', '-77', 'Ithomia', 'salapia', '', 'Ithomia salapia Hewitson, 1852', 'Ithomia salapia Hewitson, 1853'],
        ]
        by_id = self._run_importer(columns, rows)
        self.assertEqual((by_id['1']['subspecies'], by_id['1']['subspecies_source']), ('travella', 'gbif_interpreted'))
        self.assertEqual((by_id['2']['subspecies'], by_id['2']['subspecies_source']), ('derasa', 'verbatim_name'))
        self.assertEqual((by_id['3']['subspecies'], by_id['3']['subspecies_source']), (None, None))

    def test_dwca_importer_handles_authors_ranks_particles_conflicts_and_missing_fields(self):
        # Full DWCA occurrence.txt schema columns
        columns = [
            'gbifID', 'decimalLatitude', 'decimalLongitude', 'genus', 'specificEpithet',
            'infraspecificEpithet', 'taxonRank', 'scientificName', 'scientificNameAuthorship',
            'verbatimScientificName',
        ]
        rows = [
            # 1. iNaturalist species-only record with yearless GBIF scientificName author
            ['101', '5', '-74', 'Ithomia', 'iphianassa', '', 'SPECIES',
             'Ithomia iphianassa Doubleday', 'Doubleday', 'Ithomia iphianassa'],
            # 2. Museum specimen whose genuine verbatim subspecies was previously masked by scientificName author
            ['102', '5', '-74', 'Ithomia', 'iphianassa', '', 'SPECIES',
             'Ithomia iphianassa Doubleday', 'Doubleday', 'Ithomia iphianassa alienassa'],
            # 3. Two-author citation in scientificName (iNaturalist)
            ['103', '-1', '-77', 'Velamysta', 'desmondi', '', 'SPECIES',
             'Velamysta desmondi Kell & Willmott, 2020', 'Kell & Willmott, 2020', 'Velamysta desmondi'],
            # 4. Two-author citation in verbatimScientificName (museum)
            ['104', '10', '-84', 'Aeria', 'eurimedia', '', 'SPECIES',
             'Aeria eurimedia (Cramer, 1779)', '(Cramer, 1779)', 'Aeria eurimedia Godman & Salvin, {1879})'],
            # 5. Compound surname in verbatimScientificName
            ['105', '-3', '-60', 'Ithomia', 'arduinna', '', 'SPECIES',
             "Ithomia arduinna d'Almeida, 1952", "d'Almeida, 1952", "Ithomia arduinna Ferreira d'Almeida, 1952"],
            # 6. Real trinomial with author particles in verbatimScientificName (must be preserved)
            ['106', '-1', '-77', 'Ithomia', 'salapia', '', 'SPECIES',
             'Ithomia salapia Hewitson, 1852', 'Hewitson, 1852', "Ithomia salapia derasa d'Almeida, 1952"],
            # 7. Real trinomial with multi-word author particle
            ['107', '-1', '-77', 'Ithomia', 'salapia', '', 'SPECIES',
             'Ithomia salapia Hewitson, 1852', 'Hewitson, 1852', 'Ithomia salapia derasa de la Torre, 1950'],
            # 8. ALL-CAPS valid trinomial in verbatimScientificName
            ['108', '-1', '-77', 'Ithomia', 'salapia', '', 'SPECIES',
             'Ithomia salapia Hewitson, 1852', 'Hewitson, 1852', 'ITHOMIA SALAPIA DERASA'],
            # 9. Conflicting species in verbatimScientificName vs interpreted genus/species -> rejected
            ['109', '-1', '-77', 'Ithomia', 'salapia', '', 'SPECIES',
             'Ithomia salapia Hewitson, 1852', 'Hewitson, 1852', 'Ithomia agnosia derasa'],
            # 10. Explicit rank SUBSPECIES with empty verbatimScientificName falls back safely to scientificName
            ['110', '-1', '-77', 'Ithomia', 'salapia', '', 'SUBSPECIES',
             'Ithomia salapia derasa Hewitson, 1855', 'Hewitson, 1855', ''],
            # 11. Explicit rank SPECIES with empty verbatimScientificName never parses scientificName authorship
            ['111', '5', '-74', 'Ithomia', 'iphianassa', '', 'SPECIES',
             'ITHOMIA IPHIANASSA DOUBLEDAY', 'Doubleday', ''],
            # 12. Explicit rank marker ssp. in verbatimScientificName
            ['112', '-1', '-77', 'Ithomia', 'salapia', '', 'SPECIES',
             'Ithomia salapia Hewitson, 1852', 'Hewitson, 1852', 'Ithomia salapia ssp. aquinia'],
            # 13. Non-subspecific form qualifier rejected even with explicit SUBSPECIES/FORM rank
            ['113', '-1', '-77', 'Mechanitis', 'polymnia', '', 'FORM',
             'Mechanitis polymnia f. casabranca', '', 'Mechanitis polymnia f. casabranca'],
        ]
        by_id = self._run_importer(columns, rows)
        expected = {
            '101': (None, None),
            '102': ('alienassa', 'verbatim_name'),
            '103': (None, None),
            '104': (None, None),
            '105': (None, None),
            '106': ('derasa', 'verbatim_name'),
            '107': ('derasa', 'verbatim_name'),
            '108': ('derasa', 'verbatim_name'),
            '109': (None, None),
            '110': ('derasa', 'verbatim_name'),
            '111': (None, None),
            '112': ('aquinia', 'verbatim_name'),
            '113': (None, None),
        }
        for rec_id, exp in expected.items():
            with self.subTest(gbifID=rec_id):
                self.assertEqual((by_id[rec_id]['subspecies'], by_id[rec_id]['subspecies_source']), exp)

    def test_importer_with_missing_optional_columns(self):
        # Minimal occurrence.txt lacking taxonRank, scientificNameAuthorship, and verbatimScientificName
        columns = ['gbifID', 'decimalLatitude', 'decimalLongitude', 'genus', 'specificEpithet', 'scientificName']
        rows = [
            ['201', '5', '-74', 'Ithomia', 'iphianassa', 'Ithomia iphianassa Doubleday'],
            ['202', '9', '-79', 'Dircenna', 'relata', 'Dircenna relata Butler & Druce, 1862'],
            ['203', '-1', '-77', 'Ithomia', 'salapia', 'Ithomia salapia derasa Hewitson, 1855'],
        ]
        by_id = self._run_importer(columns, rows)
        self.assertEqual((by_id['201']['subspecies'], by_id['201']['subspecies_source']), (None, None))
        self.assertEqual((by_id['202']['subspecies'], by_id['202']['subspecies_source']), (None, None))
        self.assertEqual((by_id['203']['subspecies'], by_id['203']['subspecies_source']), ('derasa', 'verbatim_name'))


if __name__ == '__main__':
    unittest.main()
