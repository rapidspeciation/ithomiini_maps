import csv
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pandas as pd

from scripts import gbif_download_api, process_data
from scripts.curation import apply as curation_apply
from scripts.curation import classify as curation_classify


class SangerPhotoTests(unittest.TestCase):
    def test_pairs_canonical_files_and_keeps_single_sides(self):
        photos = pd.DataFrame([
            ('CAM000001_v.jpg', 'copy'), ('CAM000001v.JPG', 'v'),
            ('CAM000001d2.JPG', 'retake'), ('cam000001D.jpg', 'd'),
            ('CAM000002_d.JPG', 'only-d'), ('CAM000002v.ORF', 'raw'),
            ('CAM000003_ventral.jpeg', 'only-v'), ('CAM000003d.JPG', None),
            ('CAM000004.jpg', 'unknown'), ('CAM000005d.JPG', 'same'),
            ('CAM000005v.JPG', 'same'),
        ], columns=['Name', 'URL'])
        photos['URL'] = photos['URL'].map(lambda key: f'https://drive.google.com/file/d/{key}/view' if pd.notna(key) else None)
        photos.loc[6, 'URL'] = 'https://drive.google.com/uc?id=only-v&export=view'
        rows = process_data.sanger_photos_by_id(photos)

        def proxy(key):
            return f'https://wsrv.nl/?url=https://drive.google.com/uc?id={key}&w=400&output=webp'

        self.assertEqual(rows['CAM000001'], {'image_url': proxy('d'), 'ventral_image_url': proxy('v')})
        self.assertEqual(rows['CAM000002'], {'image_url': proxy('only-d')})
        self.assertEqual(rows['CAM000003'], {'image_url': proxy('only-v'), 'image_side': 'ventral'})
        self.assertEqual(rows['CAM000004'], {'image_url': proxy('unknown')})
        self.assertEqual(rows['CAM000005'], {'image_url': proxy('same')})
        self.assertEqual(process_data.serialize_records_for_json(pd.DataFrame(rows.values())), list(rows.values()))


class MimicryLookupTests(unittest.TestCase):
    def setUp(self):
        process_data.MIMICRY_LOOKUP.clear()

    def test_unknown_sex_preserves_the_two_patterns_in_dore_and_lookups(self):
        frame = pd.DataFrame([{
            "ID_obs": 1, "Genus": "Testus", "Species": "mixed", "Sub.species": "alpha",
            "M.mimicry": "orange", "F.mimicry": "blue", "Latitude": 1, "Longitude": 2,
            "Country": "Ecuador",
        }])
        with patch.object(pd, "read_excel", return_value=frame):
            record = process_data.load_local_data(expected_rows=None).iloc[0].to_dict()
        for result in [record, process_data.lookup_mimicry_assignment("Testus mixed", "alpha"),
                       process_data.lookup_mimicry_assignment("Testus mixed", None, "unknown")]:
            self.assertEqual(result["mimicry_ring"], "Sex-dependent")
            self.assertEqual(result["mimicry_ring_male"], "Orange")
            self.assertEqual(result["mimicry_ring_female"], "Blue")
        self.assertEqual(process_data.ring_fields("Blue", "Blue", None), {"mimicry_ring": "Blue"})
        self.assertEqual(process_data.ring_fields("Orange", "Blue", "M"), {"mimicry_ring": "Orange"})
        self.assertEqual(process_data.ring_fields("Orange", "Blue", "F"), {"mimicry_ring": "Blue"})

    def test_conflicting_taxon_patterns_never_select_the_first_row(self):
        rows = [{"Genus": "Testus", "Species": "mixed", "Sub.species": "alpha",
                 "M.mimicry": pattern, "F.mimicry": pattern} for pattern in ("orange", "blue")]
        for order in (rows, rows[::-1]):
            process_data.build_mimicry_lookup(pd.DataFrame(order))
            self.assertEqual(process_data.lookup_mimicry_assignment("Testus mixed", "alpha")["mimicry_ring"], "Unknown")

    def test_species_fallback_requires_all_subspecies_to_share_ring_for_sex(self):
        dore_df = pd.DataFrame([
            {
                "Genus": "Testus",
                "Species": "mixed",
                "Sub.species": "alpha",
                "M.mimicry": "orange",
                "F.mimicry": "blue",
            },
            {
                "Genus": "Testus",
                "Species": "mixed",
                "Sub.species": "beta",
                "M.mimicry": "orange",
                "F.mimicry": "green",
            },
        ])

        process_data.build_mimicry_lookup(dore_df)

        self.assertEqual(
            process_data.get_mimicry_for_row({
                "scientific_name": "Testus mixed",
                "subspecies": "alpha",
                "sex": "female",
            }),
            "Blue",
        )
        self.assertEqual(
            process_data.get_mimicry_for_row({
                "scientific_name": "Testus mixed",
                "subspecies": None,
                "sex": "male",
            }),
            "Orange",
        )
        self.assertEqual(
            process_data.get_mimicry_for_row({
                "scientific_name": "Testus mixed",
                "subspecies": None,
                "sex": "female",
            }),
            "Unknown",
        )

        partial = process_data.lookup_mimicry_assignment("Testus mixed")
        self.assertEqual(partial["mimicry_ring"], "Sex-dependent")
        self.assertEqual(partial["mimicry_ring_female"], "Unknown")
        reverse = process_data.ring_fields("Unknown", "Green", None)
        self.assertEqual(reverse["mimicry_ring"], "Sex-dependent")
        self.assertEqual(reverse["mimicry_ring_female"], "Green")
        assignment = process_data.lookup_mimicry_assignment(
            "Testus mixed",
            subspecies=None,
            sex="male",
        )
        self.assertEqual(assignment["assignment_level"], "species_unambiguous_subspecies")
        self.assertEqual(assignment["confidence"], "propagated_unambiguous")
        self.assertEqual(assignment["source_taxon"], "Testus mixed")


class PlaceholderIdTests(unittest.TestCase):
    # Synthetic-id numbering and stability: test_process_data_fields.py.
    def test_placeholder_detection(self):
        for value in [None, float("nan"), "", " NOT GIVEN ", "unknown", "NA", "N/A", "TO BE ASSIGNED"]:
            self.assertTrue(process_data.is_placeholder_id(value), value)
        for value in ["CAM071479", "ME22_100", "DORE_12", "4123456789"]:
            self.assertFalse(process_data.is_placeholder_id(value), value)


class RankPropagationAndCountsTests(unittest.TestCase):
    def setUp(self):
        process_data.MIMICRY_LOOKUP.clear()
        process_data.MIMICRY_PROVENANCE.clear()

    def test_gbif_rank_propagates_through_process_data_without_invented_taxonomy_or_species_counts(self):
        # Populate mimicry lookup with a species in Epityches to ensure Epityches sp. never matches it.
        dore_lookup_df = pd.DataFrame([
            {
                "Genus": "Epityches",
                "Species": "eupompe",
                "Sub.species": "eupompe",
                "M.mimicry": "clearwing",
                "F.mimicry": "clearwing",
            },
        ])
        process_data.build_mimicry_lookup(dore_lookup_df)

        columns = [
            "gbifID", "decimalLatitude", "decimalLongitude", "countryCode",
            "genus", "specificEpithet", "infraspecificEpithet", "species",
            "taxonRank", "scientificName", "scientificNameAuthorship",
            "verbatimScientificName", "order", "family", "subfamily", "tribe",
            "basisOfRecord", "datasetKey",
        ]
        rows = [
            ["4936052866", "-11.035425", "-75.3638", "PE", "Epityches", "", "", "", "GENUS",
             "Epityches d'Almeida, 1938", "d'Almeida, 1938", "Epityches",
             "Lepidoptera", "Nymphalidae", "Danainae", "Ithomiini",
             "HUMAN_OBSERVATION", gbif_download_api.INATURALIST_DATASET_KEY],
            ["9101", "-1.0", "-77.0", "EC", "", "", "", "", "SUBTRIBE",
             "Godyridina d'Almeida, 1941", "d'Almeida, 1941", "Godyridina",
             "Lepidoptera", "Nymphalidae", "Danainae", "Ithomiini",
             "PRESERVED_SPECIMEN", ""],
            ["9102", "-1.0", "-77.0", "PE", "", "", "", "", "TRIBE",
             "Ithomiini Godman & Salvin, 1879", "Godman & Salvin, 1879", "Ithomiini",
             "Lepidoptera", "Nymphalidae", "Danainae", "Ithomiini",
             "PRESERVED_SPECIMEN", ""],
            ["9103", "-1.0", "-77.0", "PE", "", "", "", "", "SUBFAMILY",
             "Danainae Boisduval, 1833", "Boisduval, 1833", "Danainae",
             "Lepidoptera", "Nymphalidae", "Danainae", "",
             "PRESERVED_SPECIMEN", ""],
            ["9104", "-1.0", "-77.0", "PE", "", "", "", "", "FAMILY",
             "Nymphalidae Rafinesque, 1815", "Rafinesque, 1815", "Nymphalidae",
             "Lepidoptera", "Nymphalidae", "", "",
             "PRESERVED_SPECIMEN", ""],
            ["9105", "-1.0", "-77.0", "PE", "", "", "", "", "ORDER",
             "Lepidoptera Linnaeus, 1758", "Linnaeus, 1758", "Lepidoptera",
             "Lepidoptera", "", "", "",
             "PRESERVED_SPECIMEN", ""],
            ["9106", "-23.5", "-46.6", "BR", "Epityches", "eupompe", "", "Epityches eupompe", "SPECIES",
             "Epityches eupompe (Geyer, 1832)", "(Geyer, 1832)", "Epityches eupompe",
             "Lepidoptera", "Nymphalidae", "Danainae", "Ithomiini",
             "HUMAN_OBSERVATION", gbif_download_api.INATURALIST_DATASET_KEY],
            ["9107", "-1.0", "-77.0", "EC", "Ithomia", "salapia", "derasa", "Ithomia salapia", "SUBSPECIES",
             "Ithomia salapia derasa Hewitson, 1855", "Hewitson, 1855", "Ithomia salapia derasa",
             "Lepidoptera", "Nymphalidae", "Danainae", "Ithomiini",
             "PRESERVED_SPECIMEN", ""],
        ]

        with TemporaryDirectory() as directory:
            tmp = Path(directory)
            occ_path = tmp / "occurrence.txt"
            with open(occ_path, "w", encoding="utf-8", newline="") as handle:
                writer = csv.writer(handle, delimiter="\t")
                writer.writerow(columns)
                writer.writerows(rows)

            imported, _ = gbif_download_api.process_occurrence_file(occ_path)
            gbif_json = tmp / "gbif_occurrences.json"
            gbif_json.write_text(json.dumps(imported), encoding="utf-8")

            with patch.object(process_data, "GBIF_BULK_FILE", str(gbif_json)):
                df_gbif = process_data.load_gbif_bulk_download()

            # Legacy GBIF JSON lacking taxon_rank, family, and tribe columns completely
            legacy_gbif_json = tmp / "legacy_gbif.json"
            legacy_gbif_json.write_text(json.dumps([
                {
                    "id": "legacy_1",
                    "scientific_name": "Dircenna dero",
                    "genus": "Dircenna",
                    "species": "dero",
                    "subspecies": None,
                    "lat": -1.5,
                    "lng": -77.5,
                    "country": "EC",
                    "source": "GBIF (Other Institutions)",
                },
                {
                    "id": "legacy_genus_1",
                    "scientific_name": "Melinaea sp.",
                    "genus": "Melinaea",
                    "species": "sp.",
                    "subspecies": None,
                    "lat": -1.5,
                    "lng": -77.5,
                    "country": "PE",
                    "source": "GBIF (Other Institutions)",
                },
            ]), encoding="utf-8")
            with patch.object(process_data, "GBIF_BULK_FILE", str(legacy_gbif_json)):
                df_legacy = process_data.load_gbif_bulk_download()

            # Synthetic prior missing-rank rows (Dore + Sanger higher-rank/placeholder)
            df_prior = pd.DataFrame([
                {
                    "id": "DORE_1",
                    "scientific_name": "Ithomia salapia",
                    "genus": "Ithomia",
                    "species": "salapia",
                    "subspecies": "salapia",
                    "family": "Nymphalidae",
                    "tribe": "Ithomiini",
                    "lat": -1.0,
                    "lng": -77.0,
                    "mimicry_ring": "Clearwing",
                    "sequencing_status": "Published",
                    "source": "Dore et al. (2022)",
                    "country": "Ecuador",
                },
                {
                    "id": "CAM_HESP",
                    "scientific_name": "Hesperiidae (family)",
                    "genus": "Unknown",
                    "species": "(family)",
                    "subspecies": None,
                    "family": "Hesperiidae",
                    "tribe": None,
                    "lat": -1.0,
                    "lng": -77.0,
                    "mimicry_ring": "Unknown",
                    "sequencing_status": "Preserved Specimen",
                    "source": "Sanger Institute",
                    "country": "Peru",
                },
                {
                    "id": "CAM_UNK",
                    "scientific_name": "Unknown species",
                    "genus": "Unknown",
                    "species": "species",
                    "subspecies": None,
                    "family": None,
                    "tribe": None,
                    "lat": -1.0,
                    "lng": -77.0,
                    "mimicry_ring": "Unknown",
                    "sequencing_status": "Preserved Specimen",
                    "source": "Sanger Institute",
                    "country": "Peru",
                },
            ])

            df_merged = pd.concat([df_prior, df_gbif, df_legacy], ignore_index=True)
            df_final = process_data.finalize_merged_dataframe(df_merged)
            counts = process_data.count_species_and_genera(df_final)

            # Write and reload synthetic map_points.json to prove JSON round-trip and curation compatibility
            map_json = tmp / "map_points.json"
            serialized = process_data.serialize_records_for_json(df_final)
            map_json.write_text(json.dumps(serialized, ensure_ascii=False), encoding="utf-8")
            reloaded = json.loads(map_json.read_text(encoding="utf-8"))

            curation_records, preset, _ = curation_apply.load_data(str(map_json))
            unique_curatable = curation_classify.extract_unique_names(curation_records)

        by_id = {r["id"]: r for r in reloaded}

        # 1. Explicit GBIF ranks preserved without collisions
        self.assertEqual(by_id["4936052866"]["taxon_rank"], "GENUS")
        self.assertEqual(by_id["4936052866"]["scientific_name"], "Epityches sp.")
        self.assertEqual(by_id["4936052866"]["country"], "Peru")
        self.assertEqual(by_id["4936052866"]["mimicry_ring"], "Unknown")
        self.assertEqual(by_id["9101"]["taxon_rank"], "SUBTRIBE")
        self.assertEqual(by_id["9102"]["taxon_rank"], "TRIBE")
        self.assertEqual(by_id["9103"]["taxon_rank"], "SUBFAMILY")
        self.assertEqual(by_id["9104"]["taxon_rank"], "FAMILY")
        self.assertEqual(by_id["9105"]["taxon_rank"], "ORDER")
        self.assertEqual(by_id["9106"]["taxon_rank"], "SPECIES")
        self.assertEqual(by_id["9106"]["mimicry_ring"], "Clearwing")
        self.assertEqual(by_id["9106"]["country"], "Brazil")
        self.assertEqual(by_id["9107"]["taxon_rank"], "SUBSPECIES")

        # 2. Prior missing-rank rows stay None (JSON null) without collisions
        for missing_rank_id in ("DORE_1", "CAM_HESP", "CAM_UNK", "legacy_1", "legacy_genus_1"):
            self.assertIsNone(by_id[missing_rank_id]["taxon_rank"], missing_rank_id)

        # 3. Placeholder/higher-rank defaults never invent tribe or family
        self.assertEqual(by_id["9103"]["family"], "Nymphalidae")
        self.assertIsNone(by_id["9103"]["tribe"])
        self.assertEqual(by_id["9104"]["family"], "Nymphalidae")
        self.assertIsNone(by_id["9104"]["tribe"])
        self.assertIsNone(by_id["9105"]["family"])
        self.assertIsNone(by_id["9105"]["tribe"])
        self.assertIsNone(by_id["legacy_1"]["family"])
        self.assertIsNone(by_id["legacy_1"]["tribe"])
        self.assertEqual(by_id["CAM_HESP"]["family"], "Hesperiidae")
        self.assertIsNone(by_id["CAM_HESP"]["tribe"])
        self.assertIsNone(by_id["CAM_UNK"]["family"])
        self.assertIsNone(by_id["CAM_UNK"]["tribe"])

        # 4. Accurate species & genus counts: only Epityches eupompe, Ithomia salapia, Dircenna dero are species (3);
        #    genera are Epityches, Ithomia, Dircenna, Melinaea (4) — never Unknown or higher ranks.
        self.assertEqual(counts["total_records"], 13)
        self.assertEqual(counts["species_level_records"], 4)
        self.assertEqual(counts["higher_rank_records"], 9)
        self.assertEqual(counts["unique_species"], 3)
        self.assertEqual(counts["unique_genera"], 4)

        # 5. Curation loader keeps taxon_rank and skips all 9 higher-rank/placeholder rows from species curation
        self.assertEqual(preset, "map_points")
        curation_by_id = {r["id"]: r for r in curation_records}
        self.assertEqual(curation_by_id["4936052866"]["taxon_rank"], "GENUS")
        self.assertEqual(curation_by_id["9105"]["taxon_rank"], "ORDER")
        curatable_names = {u["scientific_name"] for u in unique_curatable}
        self.assertEqual(curatable_names, {"Epityches eupompe", "Ithomia salapia", "Dircenna dero"})

    def test_sanger_loader_does_not_invent_family_or_tribe_for_blank_or_higher_rank_rows(self):
        collection_df = pd.DataFrame([
            {
                "CAM_ID": "CAM000001",
                "Family": "Hesperiidae",
                "Tribe": "",
                "Genus": "Unknown",
                "SPECIES": "Hesperiidae (family)",
                "Subspecies_Form": "",
                "DECIMAL_LATITUDE": "-1.0",
                "DECIMAL_LONGITUDE": "-77.0",
                "Country": "Peru",
            },
            {
                "CAM_ID": "CAM000002",
                "Family": "",
                "Tribe": "",
                "Genus": "Unknown",
                "SPECIES": "Unknown species",
                "Subspecies_Form": "",
                "DECIMAL_LATITUDE": "-1.0",
                "DECIMAL_LONGITUDE": "-77.0",
                "Country": "Peru",
            },
            {
                "CAM_ID": "CAM000003",
                "Family": "Nymphalidae",
                "Tribe": "Ithomiini",
                "Genus": "Ithomia",
                "SPECIES": "Ithomia salapia",
                "Subspecies_Form": "derasa",
                "DECIMAL_LATITUDE": "-1.0",
                "DECIMAL_LONGITUDE": "-77.0",
                "Country": "Ecuador",
            },
        ])
        photo_df = pd.DataFrame({"Name": pd.Series(dtype=str), "URL": pd.Series(dtype=str)})

        with patch.object(process_data.pd, "read_csv", side_effect=[collection_df, photo_df]):
            df_sanger = process_data.load_sanger_data()

        df_final = process_data.finalize_merged_dataframe(df_sanger)
        by_id = {r["id"]: r for r in process_data.serialize_records_for_json(df_final)}

        self.assertEqual(by_id["CAM000001"]["family"], "Hesperiidae")
        self.assertIsNone(by_id["CAM000001"]["tribe"])
        self.assertIsNone(by_id["CAM000001"]["taxon_rank"])

        self.assertIsNone(by_id["CAM000002"]["family"])
        self.assertIsNone(by_id["CAM000002"]["tribe"])
        self.assertIsNone(by_id["CAM000002"]["taxon_rank"])

        self.assertEqual(by_id["CAM000003"]["family"], "Nymphalidae")
        self.assertEqual(by_id["CAM000003"]["tribe"], "Ithomiini")
        self.assertIsNone(by_id["CAM000003"]["taxon_rank"])

        counts = process_data.count_species_and_genera(df_final)
        self.assertEqual(counts["unique_species"], 1)
        self.assertEqual(counts["unique_genera"], 1)
        self.assertEqual(counts["higher_rank_records"], 2)

    def test_gbif_loader_clears_stale_subspecies_and_lower_defaults_on_higher_rank_rows(self):
        with TemporaryDirectory() as directory:
            gbif_json = Path(directory) / "gbif_occurrences.json"
            gbif_json.write_text(json.dumps([
                {
                    "id": "stale_genus",
                    "scientific_name": "Epityches sp.",
                    "genus": "Epityches",
                    "species": "sp.",
                    "subspecies": "bogus",
                    "subspecies_source": "verbatim_name",
                    "taxon_rank": "genus",
                    "family": "Nymphalidae",
                    "tribe": "Ithomiini",
                    "lat": -1.0,
                    "lng": -77.0,
                    "country": "PE",
                    "source": "iNaturalist",
                },
                {
                    "id": "stale_family",
                    "scientific_name": "Nymphalidae",
                    "genus": "Unknown",
                    "species": "(family)",
                    "subspecies": None,
                    "taxon_rank": "FAMILY",
                    "family": "Nymphalidae",
                    "tribe": "Ithomiini",
                    "lat": -1.0,
                    "lng": -77.0,
                    "country": "PE",
                    "source": "GBIF (Other Institutions)",
                },
                {
                    "id": "stale_order",
                    "scientific_name": "Lepidoptera",
                    "genus": "Unknown",
                    "species": "sp.",
                    "subspecies": None,
                    "taxon_rank": "ORDER",
                    "family": "Nymphalidae",
                    "tribe": "Ithomiini",
                    "lat": -1.0,
                    "lng": -77.0,
                    "country": "PE",
                    "source": "GBIF (Other Institutions)",
                },
            ]), encoding="utf-8")

            with patch.object(process_data, "GBIF_BULK_FILE", str(gbif_json)):
                df_gbif = process_data.load_gbif_bulk_download()

        df_final = process_data.finalize_merged_dataframe(df_gbif)
        by_id = {r["id"]: r for r in process_data.serialize_records_for_json(df_final)}

        self.assertEqual(by_id["stale_genus"]["taxon_rank"], "GENUS")
        self.assertIsNone(by_id["stale_genus"]["subspecies"])
        self.assertIsNone(by_id["stale_genus"]["subspecies_source"])

        self.assertEqual(by_id["stale_family"]["taxon_rank"], "FAMILY")
        self.assertEqual(by_id["stale_family"]["family"], "Nymphalidae")
        self.assertIsNone(by_id["stale_family"]["tribe"])

        self.assertEqual(by_id["stale_order"]["taxon_rank"], "ORDER")
        self.assertIsNone(by_id["stale_order"]["family"])
        self.assertIsNone(by_id["stale_order"]["tribe"])

        counts = process_data.count_species_and_genera(df_final)
        self.assertEqual(counts["unique_species"], 0)
        self.assertEqual(counts["unique_genera"], 1)
        self.assertEqual(counts["higher_rank_records"], 3)

    def test_legacy_unranked_higher_rank_only_matches_js_semantics(self):
        # Populate mimicry lookup to ensure unranked higher_rank_only rows never inherit a species ring
        process_data.build_mimicry_lookup(pd.DataFrame([
            {
                "Genus": "Epityches",
                "Species": "d'Almeida,",
                "Sub.species": "nom",
                "M.mimicry": "clearwing",
                "F.mimicry": "clearwing",
            },
        ]))

        legacy_hr = {
            "id": "4936052866",
            "scientific_name": "Epityches d'Almeida, 1938",
            "genus": "Epityches",
            "species": "d'Almeida,",
            "taxon_rank": None,
            "curation_status": "higher_rank_only",
        }
        explicit_species_hr = {
            "id": "sp_explicit",
            "scientific_name": "Epityches eupompe",
            "genus": "Epityches",
            "species": "eupompe",
            "taxon_rank": "SPECIES",
            "curation_status": "higher_rank_only",
        }
        unranked_no_species_key = {
            "scientific_name": "Epityches sp.",
            "genus": "Epityches",
        }

        failed_genus = dict(genus='NOT_FOUND', scientific_name='Eresia quintilla', species='quintilla')
        self.assertTrue(process_data.is_species_level_row(failed_genus))
        self.assertFalse(process_data.is_species_level_row(dict(failed_genus, scientific_name='NOT_FOUND quintilla')))
        self.assertFalse(process_data.is_species_level_row(legacy_hr))
        self.assertEqual(process_data.get_mimicry_for_row(legacy_hr), "Unknown")
        self.assertTrue(process_data.is_species_level_row(explicit_species_hr))
        self.assertFalse(process_data.is_species_level_row(unranked_no_species_key))

        df = pd.DataFrame([legacy_hr, explicit_species_hr])
        counts = process_data.count_species_and_genera(df)
        self.assertEqual(counts["total_records"], 2)
        self.assertEqual(counts["species_level_records"], 1)
        self.assertEqual(counts["higher_rank_records"], 1)
        self.assertEqual(counts["unique_species"], 1)
        self.assertEqual(counts["unique_genera"], 1)


if __name__ == "__main__":
    unittest.main()
