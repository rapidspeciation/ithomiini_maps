import json
import random
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scripts.host_plants.host_plant_pipeline import (
    GBIF_OCCURRENCE_SEARCH_URL,
    build_association_outputs,
    confidence_allows_default_download,
    attach_multimedia_to_occurrences,
    fetch_occurrences,
    preserve_map_metadata,
    process_download_api_occurrences,
    resolve_taxon,
    selected_taxa_for_download_request,
    select_taxa_for_occurrence_download,
    taxon_key_map,
)
from scripts.host_plants.validate_host_plant_outputs import validate


PROJECT_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = PROJECT_ROOT / "scripts" / "host_plants"
LIVE = PROJECT_ROOT / "public" / "data" / "host_plants"
SOURCES = {
    "paper_a": {"short_citation": "Author 2001", "full_citation": "Author (2001). Paper A.", "url": "https://doi.org/10.1/a"},
    "paper_b": {"short_citation": "Writer 2002", "full_citation": "Writer (2002). Paper B.", "url": None},
}


def ledger_record(number, **changes):
    record = {
        "record_id": f"assoc_{number:04d}", "source_id": "paper_a", "original_source_id": ["paper_a"],
        "butterfly_taxon": "Aeria elara", "butterfly_name_verbatim": "Aeria elara", "butterfly_tribe": "Ithomiini",
        "host_taxon_name": "Prestonia coalita", "host_plant_name_verbatim": "Prestonia coalita",
        "host_taxon_rank": "species", "host_id_level": "species", "host_plant_genus": "Prestonia",
        "host_plant_species": "Prestonia coalita", "host_plant_family": "Apocynaceae", "country_or_region": "Brazil",
        "life_stage": "larva", "interaction_type": "larval_host", "record_setting": "wild",
        "evidence_level": "literature", "evidence_detail": "Listed as a host.", "notes_for_web_app": None,
        "source_refs": "Brazil", "beccaloni_marker": None, "claim_check": "abstract", "page_or_table": None,
        "merged_into": None,
    }
    record.update(changes)
    return record


class HostPlantPipelineTests(unittest.TestCase):

    def test_citation_and_link_always_come_from_the_records_own_source(self):
        associations, _taxa = build_association_outputs(
            [ledger_record(1), ledger_record(2, source_id="paper_b", butterfly_taxon="Aeria olena")], SOURCES)

        by_id = {association["id"]: association for association in associations}
        self.assertEqual(by_id["assoc_0001"]["citation_for_ui"], "Author 2001")
        self.assertEqual(by_id["assoc_0001"]["doi_or_url"], "https://doi.org/10.1/a")
        self.assertEqual(by_id["assoc_0002"]["source_citation"], "Writer (2002). Paper B.")
        self.assertIsNone(by_id["assoc_0002"]["doi_or_url"])

    def test_confidence_follows_the_evidence_level(self):
        levels = {"direct": "high", "literature": "medium", "needs_check": "low"}
        for level, confidence in levels.items():
            associations, taxa = build_association_outputs([ledger_record(1, evidence_level=level)], SOURCES)
            self.assertEqual(associations[0]["confidence"], confidence)
            self.assertEqual(associations[0]["confidence_bucket"], confidence)
            self.assertEqual(associations[0]["use_for_default_download"], level != "needs_check")
            self.assertEqual(taxa[0]["evidence_counts"], {level: 1})

    def test_excluded_records_are_not_published(self):
        associations, taxa = build_association_outputs(
            [ledger_record(1), ledger_record(2, evidence_level="exclude", host_taxon_name="Prestonia bad")], SOURCES)

        self.assertEqual([association["id"] for association in associations], ["assoc_0001"])
        self.assertEqual([taxon["canonical_name"] for taxon in taxa], ["Prestonia coalita"])

    def test_a_tombstoned_pair_stops_the_build_under_any_id_or_source(self):
        stone = {"record_id": "assoc_0190", "butterfly_taxon": "Aeria elara", "host_taxon_name": "Prestonia coalita",
                 "blocks_pair": True, "reason": "refuted"}

        with self.assertRaisesRegex(ValueError, "tombstoned"):
            build_association_outputs([ledger_record(9001, source_id="paper_b")], SOURCES, [stone])

    def test_ledger_order_does_not_change_the_output(self):
        ledger = json.loads((SCRIPTS / "host_plant_ledger.json").read_text(encoding="utf-8"))["records"]
        sources = json.loads((SCRIPTS / "source_registry.json").read_text(encoding="utf-8"))["sources"]
        shuffled = list(ledger)
        random.Random(7).shuffle(shuffled)

        self.assertEqual(build_association_outputs(shuffled, sources), build_association_outputs(ledger, sources))

    def test_repeats_from_one_source_are_shown_once_without_lending_weaker_evidence(self):
        records = [
            ledger_record(1),
            ledger_record(2, merged_into="assoc_0001", country_or_region="Peru", source_refs="Peru"),
            ledger_record(3, merged_into="assoc_0001", country_or_region="Cuba", evidence_level="needs_check"),
        ]

        associations, _taxa = build_association_outputs(records, SOURCES)

        self.assertEqual(len(associations), 1)
        self.assertEqual(associations[0]["merged_record_ids"], ["assoc_0002", "assoc_0003"])
        self.assertEqual(associations[0]["country_or_region"], "Brazil; Peru")
        self.assertIn("2 further entries", associations[0]["evidence_detail"])

    def test_deduplicates_taxa_across_butterflies(self):
        associations, taxa = build_association_outputs(
            [ledger_record(1), ledger_record(2, butterfly_taxon="Aeria olena", evidence_level="direct")], SOURCES)

        self.assertEqual(len(associations), 2)
        self.assertEqual(len(taxa), 1)
        self.assertEqual(taxa[0]["association_count"], 2)
        self.assertEqual(taxa[0]["confidence_counts"], {"medium": 1, "high": 1})
        self.assertEqual(taxa[0]["butterfly_taxa"], ["Aeria elara", "Aeria olena"])

    def test_family_level_records_do_not_become_map_targets(self):
        _associations, taxa = build_association_outputs(
            [ledger_record(1, host_taxon_rank="family", host_id_level="family", host_taxon_name="Apocynaceae")], SOURCES)

        self.assertFalse(taxa[0]["resolvable_to_gbif"])
        self.assertFalse(taxa[0]["use_for_default_download"])

    def test_existing_plant_slugs_do_not_change(self):
        _associations, taxa = build_association_outputs(
            [ledger_record(1, host_taxon_name="Solanum stramonifolium")], SOURCES)

        self.assertEqual(taxa[0]["slug"], "species_solanum_stramonifolium")

    def test_confidence_helper_is_case_insensitive(self):
        self.assertTrue(confidence_allows_default_download("HIGH"))
        self.assertFalse(confidence_allows_default_download("low"))

    def test_map_layers_are_kept_by_slug_and_lost_ones_are_listed(self):
        _associations, taxa = build_association_outputs(
            [ledger_record(1), ledger_record(2, host_taxon_name="Prestonia nova")], SOURCES)
        kept, gone = "species_prestonia_coalita", "species_solanum_sp"
        old = {
            "metadata": {
                "generated_at": "2026-06-13", "occurrence_store_version": 2, "occurrence_chunks": {"c": {"records": 9}},
                "occurrence_refs_by_taxon": {kept: "refs/a.json", gone: "refs/b.json"},
                "gallery_indexes_by_taxon": {kept: "gallery/a.json"},
            },
            "taxa": [{"slug": kept, "occurrence_count": 9, "gbif_taxon_key": 5},
                     {"slug": gone, "occurrence_count": 265}],
        }

        metadata = preserve_map_metadata(taxa, old)

        by_slug = {taxon["slug"]: taxon for taxon in taxa}
        self.assertEqual((by_slug[kept]["occurrence_count"], by_slug[kept]["gbif_taxon_key"]), (9, 5))
        self.assertEqual(by_slug["species_prestonia_nova"]["occurrence_count"], 0)
        self.assertEqual(metadata["occurrence_refs_by_taxon"], {kept: "refs/a.json"})
        self.assertEqual(metadata["occurrence_chunks"], {"c": {"records": 9}})
        self.assertEqual(metadata["removed_map_layers"], [gone])

    def run_build(self, *arguments):
        return subprocess.run([sys.executable, str(SCRIPTS / "host_plant_pipeline.py"), *map(str, arguments)],
                              capture_output=True, text=True, check=False)

    def test_staging_build_writes_only_metadata_and_validates_against_the_live_map_files(self):
        manifest = LIVE / "host_plant_layers_manifest.json"
        before = manifest.read_bytes()
        with TemporaryDirectory() as temp_dir:
            result = self.run_build("--staging-dir", temp_dir, "--preserve-manifest-from", manifest)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(sorted(path.name for path in Path(temp_dir).iterdir()), [
                "host_plant_associations.json", "host_plant_layers_manifest.json", "host_plant_taxa.json"])
            self.assertEqual(validate(Path(temp_dir), LIVE), [])
        self.assertEqual(manifest.read_bytes(), before)

    def test_builds_that_would_empty_or_replace_the_live_maps_are_refused(self):
        before = (LIVE / "host_plant_layers_manifest.json").read_bytes()
        with TemporaryDirectory() as temp_dir:
            for arguments in (
                ["--staging-dir", temp_dir],
                ["--staging-dir", LIVE, "--preserve-manifest-from", LIVE / "host_plant_layers_manifest.json"],
                ["--dry-run"],
            ):
                self.assertNotEqual(self.run_build(*arguments).returncode, 0, arguments)
        self.assertEqual((LIVE / "host_plant_layers_manifest.json").read_bytes(), before)

    def test_select_taxa_can_limit_to_species_rank(self):
        taxa = [
            {
                "canonical_name": "Prestonia coalita",
                "slug": "species_prestonia_coalita",
                "rank": "species",
                "resolvable_to_gbif": True,
                "use_for_default_download": True,
            },
            {
                "canonical_name": "Solanum",
                "slug": "genus_solanum",
                "rank": "genus",
                "resolvable_to_gbif": True,
                "use_for_default_download": True,
            },
        ]

        selected = select_taxa_for_occurrence_download(
            taxa,
            taxon_filters=[],
            rank_filters=["species"],
            max_taxa=None,
            include_low_confidence=False,
        )

        self.assertEqual([taxon["slug"] for taxon in selected], ["species_prestonia_coalita"])

    def test_taxon_key_map_uses_slugs_for_download_cache_matching(self):
        taxa = [
            {"slug": "species_prestonia_coalita", "gbif_taxon_key": 5536637},
            {"slug": "unresolved", "gbif_taxon_key": None},
        ]

        self.assertEqual(taxon_key_map(taxa), {"species_prestonia_coalita": 5536637})

    def test_species_resolution_rejects_higher_rank_gbif_match(self):
        taxon = {
            "canonical_name": "Solanum stramoniifolium",
            "rank": "species",
            "resolvable_to_gbif": True,
        }

        class MockResponse:
            def raise_for_status(self):
                return None

            def json(self):
                return {
                    "usageKey": 2928997,
                    "rank": "GENUS",
                    "kingdom": "Plantae",
                    "scientificName": "Solanum L.",
                    "canonicalName": "Solanum",
                    "matchType": "HIGHERRANK",
                    "confidence": 99,
                }

        with patch(
            "scripts.host_plants.host_plant_pipeline.requests.get",
            return_value=MockResponse(),
        ):
            resolution = resolve_taxon(taxon, {"taxa": {}}, refresh=True)

        self.assertEqual(resolution["status"], "not_resolved")
        self.assertIn("refusing higher-rank occurrence layer", resolution["note"])

    def test_zero_download_limit_keeps_all_unique_coordinates(self):
        taxa = [{
            "slug": "species_prestonia_coalita",
            "canonical_name": "Prestonia coalita",
            "rank": "species",
            "species": "Prestonia coalita",
            "genus": "Prestonia",
            "gbif_taxon_key": 5536637,
        }]
        with TemporaryDirectory() as temp_dir:
            occurrence_path = Path(temp_dir) / "occurrence.txt"
            occurrence_path.write_text(
                "\t".join([
                    "taxonKey",
                    "species",
                    "genus",
                    "decimalLongitude",
                    "decimalLatitude",
                    "occurrenceStatus",
                    "gbifID",
                ])
                + "\n"
                + "5536637\tPrestonia coalita\tPrestonia\t-78.1\t-0.1\tPRESENT\t1\n"
                + "5536637\tPrestonia coalita\tPrestonia\t-78.2\t-0.2\tPRESENT\t2\n"
                + "5536637\tPrestonia coalita\tPrestonia\t-78.3\t-0.3\tPRESENT\t3\n",
                encoding="utf-8",
            )

            results = process_download_api_occurrences(
                Path(temp_dir),
                taxa,
                limit=0,
                download_info={"key": "test-download", "doi": "10.15468/test"},
            )

        records, meta = results["species_prestonia_coalita"]
        self.assertEqual(len(records), 3)
        self.assertIsNone(meta["limit"])

    def test_download_processing_excludes_high_coordinate_uncertainty(self):
        taxa = [{
            "slug": "species_prestonia_coalita",
            "canonical_name": "Prestonia coalita",
            "rank": "species",
            "species": "Prestonia coalita",
            "genus": "Prestonia",
            "gbif_taxon_key": 5536637,
        }]
        with TemporaryDirectory() as temp_dir:
            occurrence_path = Path(temp_dir) / "occurrence.txt"
            occurrence_path.write_text(
                "\t".join([
                    "taxonKey",
                    "species",
                    "genus",
                    "decimalLongitude",
                    "decimalLatitude",
                    "coordinateUncertaintyInMeters",
                    "occurrenceStatus",
                    "gbifID",
                ])
                + "\n"
                + "5536637\tPrestonia coalita\tPrestonia\t-78.1\t-0.1\t100000\tPRESENT\t1\n"
                + "5536637\tPrestonia coalita\tPrestonia\t-78.2\t-0.2\t100001\tPRESENT\t2\n",
                encoding="utf-8",
            )

            results = process_download_api_occurrences(
                Path(temp_dir),
                taxa,
                limit=0,
                download_info={"key": "test-download", "doi": "10.15468/test"},
            )

        records, _meta = results["species_prestonia_coalita"]
        self.assertEqual([record["gbifID"] for record in records], ["1"])

    def test_species_chip_does_not_receive_genus_only_rows(self):
        taxa = [
            {
                "slug": "species_solanum_crinitum",
                "canonical_name": "Solanum crinitum",
                "rank": "species",
                "species": "Solanum crinitum",
                "genus": "Solanum",
                "gbif_taxon_key": 2931012,
            },
            {
                "slug": "genus_solanum",
                "canonical_name": "Solanum",
                "rank": "genus",
                "genus": "Solanum",
                "gbif_taxon_key": 2928997,
            },
        ]
        with TemporaryDirectory() as temp_dir:
            occurrence_path = Path(temp_dir) / "occurrence.txt"
            occurrence_path.write_text(
                "taxonKey\tspecies\tgenus\tscientificName\tdecimalLongitude\tdecimalLatitude\toccurrenceStatus\tgbifID\n"
                "2928997\t\tSolanum\tSolanum L.\t-76.1\t-1.1\tPRESENT\tgenus-row\n"
                "2931012\tSolanum crinitum\tSolanum\tSolanum crinitum Lam.\t-76.2\t-1.2\tPRESENT\tspecies-row\n",
                encoding="utf-8",
            )

            results = process_download_api_occurrences(
                Path(temp_dir),
                taxa,
                limit=0,
                download_info={"key": "test-download", "doi": "10.15468/test"},
            )

        species_records, _ = results["species_solanum_crinitum"]
        genus_records, _ = results["genus_solanum"]
        self.assertEqual([record["gbifID"] for record in species_records], ["species-row"])
        self.assertEqual([record["gbifID"] for record in genus_records], ["genus-row", "species-row"])

    def test_species_download_is_suppressed_when_selected_genus_covers_it(self):
        taxa = [
            {
                "slug": "genus_solanum",
                "canonical_name": "Solanum",
                "rank": "genus",
                "genus": "Solanum",
                "gbif_taxon_key": 2928997,
            },
            {
                "slug": "species_solanum_crinitum",
                "canonical_name": "Solanum crinitum",
                "rank": "species",
                "genus": "Solanum",
                "gbif_taxon_key": 2931012,
            },
            {
                "slug": "species_jaltomata_procumbens",
                "canonical_name": "Solanum procumbens",
                "rank": "species",
                "genus": "Solanum",
                "gbif_taxon_key": 123,
                "gbif_resolution": {"genus": "Jaltomata"},
            },
        ]

        targets, suppressed = selected_taxa_for_download_request(taxa)

        self.assertEqual([taxon["slug"] for taxon in targets], ["genus_solanum", "species_jaltomata_procumbens"])
        self.assertEqual(suppressed, {"species_solanum_crinitum": "covered_by_genus:Solanum"})

    def test_multimedia_fallback_uses_same_species_image(self):
        results = {
            "species_solanum": ([
                {"gbifID": "1", "species": "Solanum testum"},
                {"gbifID": "2", "species": "Solanum testum"},
            ], {})
        }
        with TemporaryDirectory() as temp_dir:
            multimedia_path = Path(temp_dir) / "multimedia.txt"
            multimedia_path.write_text(
                "gbifID\ttype\tformat\tidentifier\treferences\tlicense\n"
                "2\tStillImage\timage/jpeg\thttps://example.test/plant.jpg\thttps://gbif.test/2\tCC_BY_4_0\n",
                encoding="utf-8",
            )

            attach_multimedia_to_occurrences(Path(temp_dir), results)

        records, _meta = results["species_solanum"]
        self.assertEqual(records[1]["media"][0]["url"], "https://example.test/plant.jpg")
        self.assertEqual(records[0]["fallback_media"]["url"], "https://example.test/plant.jpg")

    def test_fetch_occurrences_uses_gbif_search_endpoint_and_deduplicates_coordinates(self):
        class FakeResponse:
            def __init__(self, payload):
                self._payload = payload

            def raise_for_status(self):
                return None

            def json(self):
                return self._payload

        pages = [
            FakeResponse({
                "results": [
                    {
                        "gbifID": "101",
                        "species": "Solanum sessiliflorum",
                        "genus": "Solanum",
                        "family": "Solanaceae",
                        "scientificName": "Solanum sessiliflorum Dunal",
                        "decimalLongitude": -77.1234561,
                        "decimalLatitude": -1.2345671,
                        "occurrenceStatus": "PRESENT",
                        "issues": [],
                    },
                    {
                        # Duplicate coordinate after 6-decimal rounding -> skipped
                        "gbifID": "102",
                        "species": "Solanum sessiliflorum",
                        "decimalLongitude": -77.1234564,
                        "decimalLatitude": -1.2345674,
                        "occurrenceStatus": "PRESENT",
                        "issues": [],
                    },
                    {
                        # Outside study extent -> skipped
                        "gbifID": "103",
                        "species": "Solanum sessiliflorum",
                        "decimalLongitude": 10.0,
                        "decimalLatitude": 50.0,
                        "occurrenceStatus": "PRESENT",
                        "issues": [],
                    },
                    {
                        # Invalid coordinate flag -> skipped
                        "gbifID": "104",
                        "species": "Solanum sessiliflorum",
                        "decimalLongitude": -75.0,
                        "decimalLatitude": -2.0,
                        "occurrenceStatus": "PRESENT",
                        "issues": ["COORDINATE_INVALID"],
                    },
                ],
                "endOfRecords": True,
            }),
        ]

        with (
            patch("scripts.host_plants.host_plant_pipeline.requests.get", side_effect=pages) as mock_get,
            patch("scripts.host_plants.host_plant_pipeline.time.sleep"),
        ):
            records, meta = fetch_occurrences(2931012, limit=5)

        self.assertEqual(GBIF_OCCURRENCE_SEARCH_URL, "https://api.gbif.org/v1/occurrence/search")
        mock_get.assert_called_once()
        self.assertEqual(mock_get.call_args.args[0], GBIF_OCCURRENCE_SEARCH_URL)
        self.assertEqual(mock_get.call_args.kwargs["params"]["taxonKey"], 2931012)
        self.assertEqual([r["gbifID"] for r in records], ["101"])
        self.assertEqual(meta["returned_unique_coordinate_records"], 1)


if __name__ == "__main__":
    unittest.main()
