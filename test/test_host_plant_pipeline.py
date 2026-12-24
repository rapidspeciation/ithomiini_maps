import json
import random
import subprocess
import sys
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scripts.host_plants.build_host_plant_taxon_shards import build_maps, cell, pack_chunks, thin
from scripts.host_plants.host_plant_pipeline import (
    MAP_EXTENT,
    STUDY_EXTENT,
    build_association_outputs,
    confidence_allows_default_download,
    download_request,
    gbif_key,
    preserve_map_metadata,
    resolve_taxon,
    taxa_to_download,
)
from scripts.host_plants.validate_host_plant_outputs import MAP_BOUNDS, validate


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

    def test_a_record_cannot_be_merged_into_another_butterfly_plant_rank_or_source(self):
        same = ledger_record(1, evidence_level="literature")
        self.assertEqual(len(build_association_outputs([same, ledger_record(2, merged_into="assoc_0001")], SOURCES)[0]), 1)
        for changes in (
            {"butterfly_taxon": "Aeria olena"}, {"host_taxon_name": "Prestonia nova"}, {"host_taxon_rank": "genus"},
            {"source_id": "paper_b"},
        ):
            with self.subTest(changes), self.assertRaisesRegex(ValueError, "another butterfly, plant, rank or source"):
                build_association_outputs([same, ledger_record(2, merged_into="assoc_0001", **changes)], SOURCES)

    def test_the_subspecies_that_decided_the_species_is_shown_with_the_recorded_name(self):
        [row], _taxa = build_association_outputs(
            [ledger_record(1, butterfly_name_verbatim="Aeria olena", butterfly_subspecies_verbatim="elara")], SOURCES)
        self.assertEqual((row["butterfly_taxon"], row["butterfly_name_verbatim"]), ("Aeria elara", "Aeria olena elara"))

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
                [],
            ):
                self.assertNotEqual(self.run_build(*arguments).returncode, 0, arguments)
        self.assertEqual((LIVE / "host_plant_layers_manifest.json").read_bytes(), before)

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

    def test_uncertain_and_unnamed_plants_are_never_looked_up_as_species(self):
        with patch("scripts.host_plants.host_plant_pipeline.requests.get") as get:
            for name in ("Solanum nr nudum", "Solanum cf. nudum", "Solanum sp", "Solanum aff. nudum", "Solanum spp."):
                resolution = resolve_taxon(
                    {"canonical_name": name, "rank": "species", "resolvable_to_gbif": True}, {"taxa": {}})
                self.assertEqual(resolution["status"], "not_resolved", name)
        get.assert_not_called()

    def test_a_doubtful_gbif_match_is_withheld_even_when_it_is_in_the_cache(self):
        name = "Trifolium rubrum"
        cache = {"taxa": {"species:trifolium rubrum": {
            "status": "resolved", "gbif_rank": "SPECIES", "gbif_taxon_key": 5613115, "accepted_usage_key": 7275743}}}
        with patch("scripts.host_plants.host_plant_pipeline.requests.get") as get:
            resolution = resolve_taxon({"canonical_name": name, "rank": "species", "resolvable_to_gbif": True}, cache)
        get.assert_not_called()
        self.assertEqual(resolution["status"], "not_resolved")
        self.assertEqual(cache["taxa"]["species:trifolium rubrum"], resolution)
        self.assertIsNone(gbif_key({"gbif_resolution": resolution, "gbif_taxon_key": resolution.get("gbif_taxon_key")}))
        manifest = json.loads((LIVE / "host_plant_layers_manifest.json").read_text(encoding="utf-8"))
        [plant] = [taxon for taxon in manifest["taxa"] if taxon["canonical_name"] == name]
        self.assertEqual((plant["occurrence_count"], plant["gbif_taxon_key"]), (0, None))
        self.assertNotIn(plant["slug"], manifest["metadata"]["occurrence_refs_by_taxon"])

    def test_every_species_is_downloaded_even_when_its_genus_is_in_the_data(self):
        def plant(rank, name, key):
            return {"slug": f"{rank}_{name}".lower().replace(" ", "_"), "rank": rank, "canonical_name": name,
                    "genus": name.split()[0], "gbif_taxon_key": key}
        taxa = [plant("genus", "Solanum", 1), plant("species", "Solanum crinitum", 2), plant("genus", "Echites", 3),
                plant("genus", "Panicum", 4), plant("species", "Solanum hirsutum", None)]

        targets = taxa_to_download(taxa, {"genus_solanum", "genus_echites"})

        self.assertEqual([taxon["slug"] for taxon in targets], ["species_solanum_crinitum", "genus_echites"])

    def test_a_synonym_is_downloaded_under_its_accepted_key(self):
        self.assertEqual(gbif_key({"gbif_taxon_key": 5, "gbif_resolution": {"accepted_usage_key": 9}}), 9)
        self.assertEqual(gbif_key({"gbif_taxon_key": 5}), 5)

    def test_download_request_has_the_agreed_filters(self):
        predicates = download_request([7, 3, 7])["predicate"]["predicates"]

        self.assertEqual(predicates[0]["values"], ["3", "7"])
        limits = {(p["type"], p["key"]): p["value"] for p in predicates if "value" in p}
        self.assertEqual(limits, {
            ("greaterThanOrEquals", "DECIMAL_LONGITUDE"): "-120", ("lessThanOrEquals", "DECIMAL_LONGITUDE"): "-30",
            ("greaterThanOrEquals", "DECIMAL_LATITUDE"): "-60", ("lessThanOrEquals", "DECIMAL_LATITUDE"): "35",
            ("equals", "HAS_COORDINATE"): "true", ("equals", "HAS_GEOSPATIAL_ISSUE"): "false",
            ("equals", "OCCURRENCE_STATUS"): "PRESENT"})
        self.assertEqual(predicates[-1]["predicate"]["values"], ["FOSSIL_SPECIMEN", "LIVING_SPECIMEN"])


class MapPointTests(unittest.TestCase):

    def test_thinning_keeps_the_outer_limits_and_every_occupied_degree_cell(self):
        rng = random.Random(3)
        records = [{"gbifID": str(i), "lat": round(rng.gauss(0, 0.3), 4), "lng": round(rng.gauss(-78, 0.3), 4)}
                   for i in range(3000)]
        records += [{"gbifID": str(9000 + i), "lat": -20.0 + i, "lng": -60.0 + i} for i in range(20)]

        kept = thin(records, 200)

        self.assertEqual(len(kept), 200)
        self.assertEqual(kept, thin(records, 200))
        self.assertEqual({cell(r, 1) for r in kept}, {cell(r, 1) for r in records})
        for field in ("lat", "lng"):
            for pick in (min, max):
                self.assertEqual(pick(r[field] for r in kept), pick(r[field] for r in records))

    def test_a_plant_is_never_split_over_two_chunks_and_shared_points_are_stored_once(self):
        first = [{"gbifID": str(i)} for i in range(3000)]
        second = [{"gbifID": str(i)} for i in range(5000, 8000)]

        chunks, places = pack_chunks([first, second, first[:10]])

        self.assertEqual([len(chunk) for chunk in chunks], [3000, 3000])
        self.assertEqual({places[record["gbifID"]][0] for record in second}, {1})

    def build(self, folder, rows, media, taxa, kept_genera=frozenset()):
        columns = ["gbifID", "taxonKey", "acceptedTaxonKey", "speciesKey", "genusKey", "species", "acceptedScientificName",
                   "decimalLongitude", "decimalLatitude", "coordinateUncertaintyInMeters", "basisOfRecord", "eventDate",
                   "countryCode", "datasetName", "publisher", "occurrenceStatus"]
        defaults = {"decimalLongitude": "-78", "decimalLatitude": "-1", "basisOfRecord": "HUMAN_OBSERVATION",
                    "eventDate": "2020-01-02T10:00", "countryCode": "EC", "occurrenceStatus": "PRESENT"}
        table = [columns] + [[{**defaults, **row}.get(column, "") for column in columns] for row in rows]
        photos = [["gbifID", "type", "format", "identifier"]] + media
        archive = Path(folder) / "download.zip"
        with zipfile.ZipFile(archive, "w") as handle:
            handle.writestr("occurrence.txt", "".join("\t".join(row) + "\n" for row in table))
            handle.writestr("multimedia.txt", "".join("\t".join(row) + "\n" for row in photos))
        download = {"key": "k", "doi": "10.15468/dl.test", "created": "2026", "license": "x", "totalRecords": len(rows)}
        out = Path(folder) / "out"
        targets = [taxon for taxon in taxa if taxon.get("gbif_taxon_key")]
        metadata = build_maps(archive, download, taxa, targets, set(kept_genera), out)
        shown = {}
        for slug, name in metadata["occurrence_refs_by_taxon"].items():
            chunks = json.loads((out / name).read_text())["chunks"]
            shown[slug] = sorted(
                (json.loads((out / chunk).read_text())["records"][i] for chunk, indexes in chunks.items() for i in indexes),
                key=lambda record: record["gbifID"])
        return metadata, shown, out

    @staticmethod
    def plant(rank, name, key=None):
        return {"slug": f"{rank}_{name}".lower().replace(" ", "_"), "rank": rank, "canonical_name": name,
                "genus": name.split()[0], "family": "Solanaceae", "gbif_taxon_key": key}

    def test_records_are_filtered_and_one_is_kept_per_place(self):
        rows = [
            {"gbifID": "1", "speciesKey": "2", "coordinateUncertaintyInMeters": "100000"},
            {"gbifID": "2", "speciesKey": "2", "decimalLatitude": "-1.00001", "species": 'Solanum "x'},
            {"gbifID": "3", "speciesKey": "2", "decimalLatitude": "-3", "coordinateUncertaintyInMeters": "100001"},
            {"gbifID": "4", "speciesKey": "2", "decimalLatitude": "50"},
            {"gbifID": "5", "taxonKey": "8", "acceptedTaxonKey": "2", "decimalLatitude": "-4", "occurrenceStatus": "DETECTED"},
            {"gbifID": "6", "speciesKey": "99", "decimalLatitude": "-5"},
            {"gbifID": "7", "speciesKey": "2", "decimalLatitude": "-6", "occurrenceStatus": "ABSENT"},
        ]
        with TemporaryDirectory() as folder:
            taxa = [self.plant("species", "Solanum crinitum", 2)]
            metadata, shown, _out = self.build(
                folder, rows, [["2", "StillImage", "image/jpeg", "https://example.test/a.jpg"]], taxa)

        self.assertEqual([r["gbifID"] for r in shown["species_solanum_crinitum"]], ["2", "5"])
        self.assertEqual(shown["species_solanum_crinitum"][0]["country"], "Ecuador")
        self.assertEqual((taxa[0]["occurrence_count"], taxa[0]["gbif_record_count"]), (2, 2))
        self.assertEqual(metadata["gbif_download_doi"], "10.15468/dl.test")

    def test_records_are_cut_to_the_butterfly_grid_before_thinning(self):
        edges = {"south": "-40", "north": "25", "too_south": "-40.0001", "too_north": "25.0001"}
        rows = [{"gbifID": str(i), "speciesKey": "2", "decimalLatitude": lat, "decimalLongitude": "-70"}
                for i, lat in enumerate(edges.values(), 1)]
        # Many places in the United States used to take the places of Neotropical records.
        rows += [{"gbifID": str(100 + i), "speciesKey": "2", "decimalLatitude": f"{26 + i * 0.2:.1f}"} for i in range(40)]
        rows += [{"gbifID": str(200 + i), "speciesKey": "2", "decimalLatitude": f"-{i}"} for i in range(8)]
        rows += [{"gbifID": "300", "speciesKey": "3", "decimalLatitude": "30"}]
        taxa = [self.plant("species", "Solanum crinitum", 2), self.plant("species", "Solanum boreale", 3)]
        with TemporaryDirectory() as folder, \
                patch("scripts.host_plants.build_host_plant_taxon_shards.MAX_POINTS_PER_SPECIES", 10):
            metadata, shown, _out = self.build(folder, rows, [], taxa)

        self.assertEqual([r["gbifID"] for r in shown["species_solanum_crinitum"]],
                         ["1", "2"] + [str(200 + i) for i in range(8)])
        self.assertEqual(taxa[0]["gbif_record_count"], 10)
        self.assertEqual((taxa[1]["occurrence_count"], taxa[1]["occurrence_mode"]), (0, "not_mapped"))
        self.assertNotIn("species_solanum_boreale", shown)
        self.assertEqual(metadata["map_point_rules"]["records"]["outside_extent"], 43)

    def test_the_published_maps_use_the_butterfly_grid_and_the_download_keeps_its_own_area(self):
        metadata = json.loads((LIVE / "host_plant_layers_manifest.json").read_text())["metadata"]

        self.assertEqual(MAP_EXTENT, {"min_lon": -120, "max_lon": -30, "min_lat": -40, "max_lat": 25})
        self.assertEqual(MAP_BOUNDS, MAP_EXTENT)
        self.assertEqual(metadata["study_extent"], MAP_EXTENT)
        self.assertEqual(metadata["gbif_download_extent"], STUDY_EXTENT)
        self.assertEqual(metadata["gbif_download_doi"], "10.15468/dl.vjs4np")

    def test_the_validator_refuses_a_point_or_a_manifest_outside_the_butterfly_grid(self):
        taxa = [self.plant("species", "Solanum crinitum", 2)]
        with TemporaryDirectory() as folder:
            metadata, _shown, out = self.build(folder, [{"gbifID": "1", "speciesKey": "2"}], [], taxa)

            def errors(extent):
                for name, data in {"host_plant_layers_manifest.json": {"metadata": {**metadata, "study_extent": extent}, "taxa": taxa},
                                   "host_plant_taxa.json": {"taxa": taxa}, "host_plant_associations.json": {}}.items():
                    (out / name).write_text(json.dumps(data))
                return validate(out)

            self.assertEqual(errors(MAP_EXTENT), [])
            self.assertIn("Manifest map extent", errors(STUDY_EXTENT)[0])
            chunk = out / "occurrence_chunks" / "chunk_001.json"
            chunk.write_text(json.dumps({"records": [{"gbifID": "1", "lat": 30.0, "lng": -78.0}]}))
            self.assertIn("1 points outside the map extent", errors(MAP_EXTENT)[0])

    def test_a_kept_genus_map_shows_only_its_named_species_and_others_have_none(self):
        rows = [{"gbifID": "1", "speciesKey": "2", "genusKey": "1"},
                {"gbifID": "2", "speciesKey": "77", "genusKey": "1", "decimalLatitude": "-2"}]
        taxa = [self.plant("genus", "Solanum"), self.plant("species", "Solanum crinitum", 2), self.plant("genus", "Viola")]
        with TemporaryDirectory() as folder:
            _metadata, shown, _out = self.build(folder, rows, [], taxa, {"genus_solanum"})

        self.assertEqual([r["gbifID"] for r in shown["genus_solanum"]], ["1"])
        self.assertEqual([t["occurrence_mode"] for t in taxa], ["points_of_named_species", "chunked_refs", "not_mapped"])

    def test_photos_are_capped_and_every_record_gets_one_before_any_gets_two(self):
        rows = [{"gbifID": str(i), "speciesKey": "2", "decimalLatitude": f"-{i}"} for i in range(1, 4)]
        media = [[str(i), "StillImage", "image/jpeg", f"https://example.test/{i}{letter}.jpg"]
                 for i in range(1, 4) for letter in "ab"]
        with TemporaryDirectory() as folder, \
                patch("scripts.host_plants.build_host_plant_taxon_shards.MAX_PHOTOS_PER_SPECIES", 4):
            _metadata, _shown, out = self.build(folder, rows, media, [self.plant("species", "Solanum crinitum", 2)])
            items = json.loads((out / "gallery_taxa/species_solanum_crinitum/page_001.json").read_text())["items"]

        self.assertEqual(len(items), 4)
        self.assertEqual({item["gbifID"] for item in items}, {"1", "2", "3"})


if __name__ == "__main__":
    unittest.main()
