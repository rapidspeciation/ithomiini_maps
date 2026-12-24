import io
import json
from pathlib import Path
import threading
import time
import unittest
from unittest.mock import MagicMock, patch

import pytest
import requests

from scripts import build_sequencing_coverage as coverage
from scripts import process_data as pipeline
from scripts import refresh_sequencing_evidence as refresh
from scripts import sheet_config


def _make_html(pacbio=None, illumina=None, ont=None):
    parts = [
        f"var pacbio = {json.dumps(pacbio or [])};",
        f"var illumina = {json.dumps(illumina or [])};",
    ]
    if ont is not None:
        parts.append('<table id="ont_table"></table>')
        parts.append(f"var ont = {json.dumps(ont)};")
    return "\n".join(parts) + "\n"


def _fake_response(status_code=200, text="", headers=None):
    resp = MagicMock()
    resp.status_code = status_code
    resp.text = text
    resp.content = text.encode("utf-8")
    resp.headers = dict(headers or {})

    def _raise_for_status():
        if status_code >= 400:
            raise requests.HTTPError(f"HTTP {status_code}")

    resp.raise_for_status.side_effect = _raise_for_status
    return resp


class SequencingEvidenceTests(unittest.TestCase):
    def test_positive_yield_only_uses_the_run_table_and_platform_yield_field(self):
        html = """
        var sts = [{"specimen":"listed"}];
        var pacbio = [{"specimen":"zero", "sum":0}, {"specimen":"a","sum":1}];
        var illumina = [{"specimen":"wrong_field","sum":5}, {"specimen":"b","total_length":3}];
        var ont = [{"specimen":"c","sum":4}];
        var asm = [{"specimen":"assembly","sum":6}];
        """
        self.assertEqual(refresh.read_runs(html), {'a': ['pacbio'], 'b': ['illumina'], 'c': ['ont']})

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

    def test_wet_preservation_medium_recovers_tissue_only_without_promoting_dry_or_released(self):
        for medium in (
            'Flash frozen',
            'Ethanol',
            'DMSO buffer',
            'DMSO',
            'RNAlater',
            'Methanol',
            'AllProtect & RNAlater',
            'Ethanol & Flash frozen',
            'DMSO buffer & Flash frozen',
        ):
            row = {
                'ToLID': 'Not in STS',
                'Tube_1_tissue': 'NOT_COLLECTED',
                'Preservation_medium': f' {medium} ',
                'Release_Collect': 'Collected_Preserved',
            }
            self.assertEqual(pipeline.determine_sequencing_status(row), 'Tissue only', medium)

        # Field-released butterflies stay Unverified even if Preservation_medium is filled
        for rc in ('Mark_Released', 'Released_Unmarked'):
            self.assertEqual(
                pipeline.determine_sequencing_status({
                    'Tube_1_tissue': '',
                    'Preservation_medium': 'Ethanol',
                    'Release_Collect': rc,
                }),
                'Unverified',
            )

        # Dry vouchers and unpreserved Ikiam-legs insectary specimens stay Unverified
        self.assertEqual(
            pipeline.determine_sequencing_status({
                'Tube_1_tissue': '',
                'Preservation_medium': 'Dry',
                'Release_Collect': 'Collected_Preserved',
            }),
            'Unverified',
        )
        self.assertEqual(
            pipeline.determine_sequencing_status({
                'Tube_1_tissue': 'NOT_COLLECTED',
                'Preservation_medium': 'NOT_PRESERVED',
                'Release_Collect': 'Collected_Sent2Insectary',
                'Location_Legs': 'Ikiam',
            }),
            'Unverified',
        )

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


def test_sidecar_http_conditional_get_strips_weak_etag_and_reuses_304(tmp_path):
    calls = []
    html = _make_html(pacbio=[{"specimen": "ilMecPoly1", "sum": 123}])
    last_mod = "Mon, 01 Dec 2026 00:00:00 GMT"

    def fake_get(url, headers=None, timeout=30):
        calls.append((url, dict(headers or {})))
        if len(calls) == 1:
            return _fake_response(200, html, {"ETag": 'W/"abc123"', "Last-Modified": last_mod})
        return _fake_response(304, "", {"ETag": 'W/"abc123"'})

    session = MagicMock()
    session.get.side_effect = fake_get

    stats1 = refresh.fetch_reports(["Mechanitis polymnia"], tmp_path, refresh=True, workers=1, session=session)
    assert stats1["ok"] == 1
    assert stats1["results"]["Mechanitis_polymnia"] == {"ilMecPoly1": ["pacbio"]}
    # Legacy <slug>.json format stays a plain dict.
    assert json.loads((tmp_path / "Mechanitis_polymnia.json").read_text()) == {"ilMecPoly1": ["pacbio"]}
    # Sidecar stores un-weakened strong ETag + Last-Modified.
    meta = json.loads((tmp_path / "Mechanitis_polymnia.http.json").read_text())
    assert meta == {"etag": '"abc123"', "last_modified": last_mod, "status": 200}

    stats2 = refresh.fetch_reports(["Mechanitis polymnia"], tmp_path, refresh=True, workers=1, session=session)
    assert stats2["not_modified"] == 1
    assert stats2["results"]["Mechanitis_polymnia"] == {"ilMecPoly1": ["pacbio"]}
    sent_headers = calls[1][1]
    assert sent_headers["If-None-Match"] == '"abc123"'
    assert not sent_headers["If-None-Match"].startswith("W/")
    assert sent_headers["If-Modified-Since"] == last_mod


def test_corrupt_or_null_cache_on_304_retries_unconditionally(tmp_path):
    html = _make_html(illumina=[{"specimen": "ilIthSala1", "total_length": 456}])
    (tmp_path / "Ithomia_salapia.json").write_text("{corrupt json")
    (tmp_path / "Ithomia_salapia.http.json").write_text(json.dumps({
        "status": 200, "etag": '"xyz"', "last_modified": "Tue, 02 Dec 2026 00:00:00 GMT"
    }))

    calls = []

    def fake_get(url, headers=None, timeout=30):
        calls.append(dict(headers or {}))
        if headers:
            return _fake_response(304, "")
        return _fake_response(200, html, {"ETag": 'W/"xyz2"'})

    session = MagicMock()
    session.get.side_effect = fake_get

    stats = refresh.fetch_reports(["Ithomia salapia"], tmp_path, refresh=True, workers=1, session=session)
    assert len(calls) == 2
    assert calls[0]["If-None-Match"] == '"xyz"'
    assert calls[1] == {}  # Unconditional retry with no conditional headers!
    assert stats["ok"] == 1
    assert json.loads((tmp_path / "Ithomia_salapia.json").read_text()) == {"ilIthSala1": ["illumina"]}


def test_404_is_always_rechecked_and_transient_error_preserves_cache(tmp_path):
    calls = []
    html = _make_html(pacbio=[{"specimen": "ilGreAndr1", "sum": 50}])

    def fake_get(url, headers=None, timeout=30):
        calls.append(dict(headers or {}))
        if len(calls) == 1:
            return _fake_response(404, "not found")
        if len(calls) == 2:
            return _fake_response(200, html, {"ETag": '"v1"'})
        raise requests.ConnectionError("transient network drop")

    session = MagicMock()
    session.get.side_effect = fake_get

    s1 = refresh.fetch_reports(["Greta andromica"], tmp_path, refresh=True, workers=1, session=session)
    assert s1["not_found"] == 1
    assert json.loads((tmp_path / "Greta_andromica.json").read_text()) is None

    # 404 must be rechecked without conditional headers so newly published reports are discovered.
    s2 = refresh.fetch_reports(["Greta andromica"], tmp_path, refresh=True, workers=1, session=session)
    assert calls[1] == {}
    assert s2["ok"] == 1
    assert json.loads((tmp_path / "Greta_andromica.json").read_text()) == {"ilGreAndr1": ["pacbio"]}

    # Transient error must preserve existing last-known-good <slug>.json untouched.
    s3 = refresh.fetch_reports(["Greta andromica"], tmp_path, refresh=True, workers=1, session=session)
    assert "Greta_andromica" in s3["errors"]
    assert json.loads((tmp_path / "Greta_andromica.json").read_text()) == {"ilGreAndr1": ["pacbio"]}


def test_order_independent_merge_duplicate_reports_and_ambiguous_sheet(tmp_path):
    collection_rows = [
        {"ToLID": " ilSpOne1 ", "SPECIES": " Alpha beta ", "CAM_ID": "CAM100"},
        {"ToLID": "ilSpDup1", "SPECIES": "Alpha beta", "CAM_ID": "CAM101"},
        {"ToLID": "ilSpMismatch1", "SPECIES": "Alpha beta", "CAM_ID": "CAM102"},
        {"ToLID": "ilSpAmbig1", "SPECIES": "Alpha beta", "CAM_ID": "CAM103"},
        {"ToLID": "ilSpAmbig1", "SPECIES": "Gamma delta", "CAM_ID": "CAM103"},
        {"ToLID": "ilSpCamA1", "SPECIES": "Alpha beta", "CAM_ID": "CAM_AMBIG"},
        {"ToLID": "ilSpCamB1", "SPECIES": "Alpha beta", "CAM_ID": "CAM_AMBIG"},
        {"ToLID": "ilSpPromo1", "SPECIES": "Alpha beta", "CAM_ID": "CAM_PROMO"},
        {"ToLID": "ilSpTube1", "SPECIES": "Alpha beta", "CAM_ID": "CAM_TUBE", "Tube_1_manifest": "MEIER_000123"},
    ]
    existing = {
        "manifest_snapshot": "2026-12-11T21:29:01.016Z",
        "manifest": ["ilMecLysi1"],
        "manifest_records": ["CAM_AMBIG", "CAM_PROMO"],
        "positive_yield": {
            "ilMecLysi1": ["Mechanitis lysimnia", "https://tolqc.cog.sanger.ac.uk/pacbio/"],
        },
    }

    html_alpha = _make_html(pacbio=[
        {"specimen": "ilSpOne1", "sum": 10},
        {"specimen": "ilSpDup1", "sum": 10},
        {"specimen": "ilSpAmbig1", "sum": 10},
        {"specimen": "ilSpCamA1", "sum": 10},
        {"specimen": "ilSpPromo1", "sum": 10},
        {"specimen": "ilSpTube1", "sum": 10},
    ])
    html_gamma = _make_html(pacbio=[
        {"specimen": "ilSpDup1", "sum": 10},       # Duplicate across reports -> resolved by exact Sheet match!
        {"specimen": "ilSpMismatch1", "sum": 10},  # Non-matching report -> SPECIES_MISMATCH!
    ])

    def run_with_delay(delay_alpha, delay_gamma, cache_dir):
        def fake_get(url, headers=None, timeout=30):
            if "Alpha_beta" in url:
                time.sleep(delay_alpha)
                return _fake_response(200, html_alpha)
            if "Gamma_delta" in url:
                time.sleep(delay_gamma)
                return _fake_response(200, html_gamma)
            return _fake_response(404, "")

        session = MagicMock()
        session.get.side_effect = fake_get
        return refresh.refresh_public_snapshot(
            collection_rows, existing, cache_dir, workers=4, session=session
        )

    snap_a, summary_a = run_with_delay(0.05, 0.0, tmp_path / "run_a")
    snap_b, summary_b = run_with_delay(0.0, 0.05, tmp_path / "run_b")

    assert json.dumps(snap_a, sort_keys=True, indent=2) == json.dumps(snap_b, sort_keys=True, indent=2)
    # Platform-level ilMecLysi1 preserved.
    assert snap_a["positive_yield"]["ilMecLysi1"] == [
        "Mechanitis lysimnia", "https://tolqc.cog.sanger.ac.uk/pacbio/"
    ]
    # Exact match & duplicate resolved to exact Sheet species.
    assert snap_a["positive_yield"]["ilSpOne1"] == ["Alpha beta", refresh.REPORTS + "Alpha_beta/"]
    assert snap_a["positive_yield"]["ilSpDup1"] == ["Alpha beta", refresh.REPORTS + "Alpha_beta/"]
    # Non-matching report and ambiguous Sheet ToLID held cleanly.
    assert "ilSpMismatch1" not in snap_a["positive_yield"]
    assert "ilSpAmbig1" not in snap_a["positive_yield"]
    assert any("SPECIES_MISMATCH" in w for w in summary_a["warnings"])
    assert any("AMBIGUOUS_SHEET_TOLID" in w for w in summary_a["warnings"])
    # Unambiguous CAM promoted; ambiguous CAM held in manifest_records; MEIER_ tube not added to manifest.
    assert "ilSpPromo1" in snap_a["manifest"]
    assert "CAM_PROMO" not in snap_a["manifest_records"]
    assert "CAM_AMBIG" in snap_a["manifest_records"]
    assert "ilSpTube1" not in snap_a["manifest"]
    assert set(snap_a["manifest"]) <= set(snap_a["positive_yield"].keys())


def test_confirmed_withdrawal_preserves_by_default_and_prunes_with_cam_restore(tmp_path):
    collection_rows = [
        {"ToLID": "ilKeep1", "SPECIES": "Alpha beta", "CAM_ID": "CAM010"},
        {"ToLID": "ilDropNoTube1", "SPECIES": "Alpha beta", "CAM_ID": "CAM011"},
        {"ToLID": "ilDropWithTube1", "SPECIES": "Alpha beta", "CAM_ID": "CAM012", "Tube_1_manifest": "MEIER_000777"},
        {"ToLID": "ilErrSlug1", "SPECIES": "Beta gamma", "CAM_ID": "CAM013"},
    ]
    existing = {
        "manifest_snapshot": "2026-12-11T21:29:01.016Z",
        "manifest": ["ilDropNoTube1", "ilDropWithTube1", "ilErrSlug1", "ilKeep1"],
        "manifest_records": [],
        "positive_yield": {
            "ilKeep1": ["Alpha beta", refresh.REPORTS + "Alpha_beta/"],
            "ilDropNoTube1": ["Alpha beta", refresh.REPORTS + "Alpha_beta/"],
            "ilDropWithTube1": ["Alpha beta", refresh.REPORTS + "Alpha_beta/"],
            "ilErrSlug1": ["Beta gamma", refresh.REPORTS + "Beta_gamma/"],
        },
    }
    html_alpha = _make_html(pacbio=[{"specimen": "ilKeep1", "sum": 99}])

    def fake_get(url, headers=None, timeout=30):
        if "Alpha_beta" in url:
            return _fake_response(200, html_alpha)
        raise requests.Timeout("Beta_gamma timed out")

    session = MagicMock()
    session.get.side_effect = fake_get

    # Default: preserve withdrawn entries with WITHDRAWN_RUN warning.
    snap_default, sum_default = refresh.refresh_public_snapshot(
        collection_rows, existing, tmp_path / "c1", workers=1, prune_withdrawn=False, session=session
    )
    assert "ilDropNoTube1" in snap_default["positive_yield"]
    assert "ilDropWithTube1" in snap_default["positive_yield"]
    assert "ilErrSlug1" in snap_default["positive_yield"]
    assert sum(1 for w in sum_default["warnings"] if "WITHDRAWN_RUN" in w) == 2

    # With --prune-withdrawn: remove confirmed withdrawals, intersect manifest, restore CAM lacking MEIER_ tube.
    snap_pruned, sum_pruned = refresh.refresh_public_snapshot(
        collection_rows, existing, tmp_path / "c2", workers=1, prune_withdrawn=True, session=session
    )
    assert "ilDropNoTube1" not in snap_pruned["positive_yield"]
    assert "ilDropWithTube1" not in snap_pruned["positive_yield"]
    # Failed slug preserved even with --prune-withdrawn!
    assert "ilErrSlug1" in snap_pruned["positive_yield"]
    assert set(snap_pruned["manifest"]) == {"ilErrSlug1", "ilKeep1"}
    # CAM011 lacks MEIER_ tube -> restored to manifest_records; CAM012 has MEIER_ tube -> not needed.
    assert snap_pruned["manifest_records"] == ["CAM011"]
    assert set(snap_pruned["manifest"]) <= set(snap_pruned["positive_yield"].keys())
    assert sum_pruned["restored_cams"] == ["CAM011"]


def test_outage_guard_saves_collection_first_and_respects_warn_on_outage(tmp_path, capsys):
    # 7 distinct species (>5 error threshold) all failing -> triggers outage guard!
    rows_csv = "ToLID,SPECIES,CAM_ID\n" + "\n".join(
        f"ilTest{i},Genus{chr(97+i)} species{chr(97+i)},CAM{i:03d}"
        for i in range(7)
    ) + "\n"
    src_csv = tmp_path / "sheet.csv"
    src_csv.write_text(rows_csv, encoding="utf-8")
    saved_csv = tmp_path / "saved_collection.csv"

    evidence_path = tmp_path / "sequencing_evidence.json"
    initial_evidence = {
        "manifest": [],
        "manifest_records": [],
        "manifest_snapshot": "2026-12-11T21:29:01.016Z",
        "positive_yield": {},
    }
    initial_text = json.dumps(initial_evidence, sort_keys=True, indent=2) + "\n"
    evidence_path.write_text(initial_text, encoding="utf-8")

    failing_session = MagicMock()
    failing_session.get.side_effect = requests.ConnectionError("Sanger down")

    with patch.object(refresh, "_make_session", return_value=failing_session):
        rc_warn = refresh.main([
            "--public-refresh",
            "--warn-on-outage",
            "--cache", str(tmp_path / "cache"),
            "--collection", str(src_csv),
            "--save-collection", str(saved_csv),
            "--evidence", str(evidence_path),
            "--workers", "2",
        ])
    out = capsys.readouterr().out
    assert rc_warn == 0
    assert "::warning::" in out
    # Collection CSV was written BEFORE ToLQC fetch!
    assert saved_csv.exists() and saved_csv.read_text(encoding="utf-8") == rows_csv
    # Evidence file untouched!
    assert evidence_path.read_text(encoding="utf-8") == initial_text

    # Without --warn-on-outage: exits non-zero!
    with patch.object(refresh, "_make_session", return_value=failing_session):
        rc_fail = refresh.main([
            "--public-refresh",
            "--cache", str(tmp_path / "cache2"),
            "--collection", str(src_csv),
            "--evidence", str(evidence_path),
            "--workers", "2",
        ])
    assert rc_fail != 0


def test_sheet_download_failure_under_warn_on_outage_exits_zero(tmp_path, capsys):
    evidence_path = tmp_path / "sequencing_evidence.json"
    initial_text = json.dumps({
        "manifest": [], "manifest_records": [],
        "manifest_snapshot": "2026-12-11T21:29:01.016Z", "positive_yield": {}
    }, sort_keys=True, indent=2) + "\n"
    evidence_path.write_text(initial_text, encoding="utf-8")

    failing_session = MagicMock()
    failing_session.get.side_effect = requests.ConnectionError("Google Sheets unreachable")

    with patch.object(refresh, "_make_session", return_value=failing_session):
        rc = refresh.main([
            "--public-refresh",
            "--warn-on-outage",
            "--cache", str(tmp_path / "cache"),
            "--collection", "https://example.invalid/sheet.csv",
            "--evidence", str(evidence_path),
        ])
    out = capsys.readouterr().out
    assert rc == 0
    assert "::warning::" in out
    assert evidence_path.read_text(encoding="utf-8") == initial_text


def test_private_isolation_ignores_sanger_keycheck_sentinel(tmp_path, monkeypatch):
    # Point SANGER_KEYCHECK at a private sentinel file containing an unpublished ToLID.
    sentinel_file = tmp_path / "private_keycheck_sentinel.json"
    sentinel_file.write_text(json.dumps({
        "timestamp": "1999-01-01T00:00:00Z",
        "manifest": ["ilPrivateSentinel999"],
        "collection": ["ilPrivateSentinel999"],
    }), encoding="utf-8")
    monkeypatch.setenv("SANGER_KEYCHECK", str(sentinel_file))

    csv_path = tmp_path / "collection.csv"
    csv_path.write_text(
        "ToLID,SPECIES,CAM_ID\n"
        "ilAlphaBeta1,Alpha beta,CAM900\n"
        "ilPrivateSentinel999,Alpha beta,CAM999\n",
        encoding="utf-8",
    )
    evidence_path = tmp_path / "sequencing_evidence.json"
    evidence_path.write_text(json.dumps({
        "manifest": [],
        "manifest_records": [],
        "manifest_snapshot": "2026-12-11T21:29:01.016Z",
        "positive_yield": {},
    }, sort_keys=True, indent=2) + "\n", encoding="utf-8")

    html = _make_html(pacbio=[{"specimen": "ilAlphaBeta1", "sum": 42}])
    session = MagicMock()
    session.get.return_value = _fake_response(200, html)

    with patch.object(refresh, "_make_session", return_value=session):
        rc = refresh.main([
            "--public-refresh",
            "--cache", str(tmp_path / "cache"),
            "--collection", str(csv_path),
            "--evidence", str(evidence_path),
            "--workers", "1",
        ])
    assert rc == 0
    result = json.loads(evidence_path.read_text(encoding="utf-8"))
    assert "ilPrivateSentinel999" not in json.dumps(result)
    assert set(result["manifest"]) <= set(result["positive_yield"].keys())
    assert "ilAlphaBeta1" in result["positive_yield"]
    # Verify sheet_config exposes expected public Sheet constants without side effects.
    assert sheet_config.GOOGLE_SHEET_ID in sheet_config.get_google_export_url(sheet_config.SHEET_GIDS["Collection_data"])


def test_committed_sequencing_evidence_is_canonical_and_idempotent(tmp_path):
    committed = Path(__file__).resolve().parents[1] / "scripts" / "sequencing_evidence.json"
    raw = committed.read_text(encoding="utf-8")
    data = json.loads(raw)
    assert raw == json.dumps(data, sort_keys=True, indent=2) + "\n"
    assert "refreshed_at" not in data
    assert set(data["manifest"]) <= set(data["positive_yield"].keys())


def test_legacy_build_snapshot_and_coverage_fail_closed_with_slug_name(tmp_path):
    (tmp_path / "keycheck.json").write_text(json.dumps({
        "manifest": ["ilG1"], "collection": ["ilG1"], "timestamp": "2026-12-11"
    }))
    (tmp_path / "manifest-review.csv").write_text("ToLID,Manifest names\n")
    (tmp_path / "meier-runs.json").write_text(json.dumps({}))
    (tmp_path / "tolqc-mechanitis.csv").write_text("Specimen label,Positive yield reported,Source,Species\n")
    sheet = tmp_path / "collection.csv"
    sheet.write_text("ToLID,SPECIES,CAM_ID\nilG1,Godyris duillia,CAM1\n")

    failing_session = MagicMock()
    failing_session.get.side_effect = requests.ConnectionError("network down")

    with patch.object(refresh, "_make_session", return_value=failing_session):
        with pytest.raises(RuntimeError, match="Missing or failed ToLQC report for Godyris_duillia"):
            refresh.build_snapshot(tmp_path, sheet, tmp_path / "cache_snap")

    with patch.object(refresh, "_make_session", return_value=failing_session):
        with pytest.raises(RuntimeError, match="Missing or failed ToLQC report for Godyris_duillia"):
            coverage.build_coverage(tmp_path, sheet, tmp_path / "cache_cov")


def test_platform_and_failed_slug_entries_are_protected_before_candidate_overwrite(tmp_path):
    collection_rows = [
        {"ToLID": "ilMecLysi1", "SPECIES": "Mechanitis lysimnia", "CAM_ID": "CAM501"},
        {"ToLID": "ilErrSlug1", "SPECIES": "Alpha beta", "CAM_ID": "CAM502"},
    ]
    existing = {
        "manifest_snapshot": "2026-12-11T21:29:01.016Z",
        "manifest": ["ilMecLysi1", "ilErrSlug1"],
        "manifest_records": [],
        "positive_yield": {
            "ilMecLysi1": ["Mechanitis lysimnia", "https://tolqc.cog.sanger.ac.uk/pacbio/"],
            "ilErrSlug1": ["Beta gamma", refresh.REPORTS + "Beta_gamma/"],
        },
    }
    html_lysimnia = _make_html(pacbio=[{"specimen": "ilMecLysi1", "sum": 100}])
    html_alpha = _make_html(pacbio=[{"specimen": "ilErrSlug1", "sum": 100}])

    def fake_get(url, headers=None, timeout=None):
        if "Mechanitis_lysimnia" in url:
            return _fake_response(200, html_lysimnia)
        if "Alpha_beta" in url:
            return _fake_response(200, html_alpha)
        if "Beta_gamma" in url:
            raise requests.ConnectionError("Beta_gamma unreachable")
        return _fake_response(404, "")

    session = MagicMock()
    session.get.side_effect = fake_get

    snap, summary = refresh.refresh_public_snapshot(
        collection_rows, existing, tmp_path / "cache", workers=1, session=session
    )
    # Platform-level entry preserved untouched despite matching species report candidate.
    assert snap["positive_yield"]["ilMecLysi1"] == [
        "Mechanitis lysimnia", "https://tolqc.cog.sanger.ac.uk/pacbio/"
    ]
    # Failed-slug entry preserved untouched despite matching candidate on another report.
    assert snap["positive_yield"]["ilErrSlug1"] == [
        "Beta gamma", refresh.REPORTS + "Beta_gamma/"
    ]
    assert summary["updated"] == []


def test_malformed_run_table_row_is_isolated_as_single_slug_error(tmp_path):
    healthy_html = _make_html(pacbio=[{"specimen": "ilOk1", "sum": 42}])
    malformed_html = "var pacbio = [];\nvar illumina = [null];\n"

    def fake_get(url, headers=None, timeout=None):
        if "Alpha_beta" in url:
            return _fake_response(200, healthy_html)
        if "Broken_species" in url:
            return _fake_response(200, malformed_html)
        return _fake_response(404, "")

    session = MagicMock()
    session.get.side_effect = fake_get

    stats = refresh.fetch_reports(
        ["Alpha beta", "Broken species"], tmp_path, refresh=True, workers=2, session=session
    )
    assert stats["ok"] == 1
    assert stats["results"]["Alpha_beta"] == {"ilOk1": ["pacbio"]}
    assert "Broken_species" in stats["errors"]

    with pytest.raises(ValueError, match="Malformed illumina specimen"):
        refresh.read_runs("var pacbio = [];\nvar illumina = [{\"specimen\": 123, \"total_length\": 5}];\n")
    with pytest.raises(ValueError, match="Malformed pacbio yield"):
        refresh.read_runs("var pacbio = [{\"specimen\": \"ilBad1\", \"sum\": \"not-a-number\"}];\nvar illumina = [];\n")
    with pytest.raises(ValueError, match="Malformed pacbio yield"):
        refresh.read_runs("var pacbio = [{\"specimen\": \"ilBool1\", \"sum\": true}];\nvar illumina = [];\n")
    with pytest.raises(ValueError, match="Malformed pacbio yield"):
        refresh.read_runs("var pacbio = [{\"specimen\": \"ilInf1\", \"sum\": \"Infinity\"}];\nvar illumina = [];\n")
    huge_int = "9" * 401
    with pytest.raises(ValueError, match="Malformed pacbio yield"):
        refresh.read_runs(f"var pacbio = [{{\"specimen\": \"ilHuge1\", \"sum\": {huge_int}}}];\nvar illumina = [];\n")


def test_ambiguous_tolid_never_promotes_cam_and_blank_na_tolid_ignored(tmp_path):
    collection_rows = [
        # Ambiguous ToLID (2 conflicting Sheet species) mapped from CAM_HOLD
        {"ToLID": "ilAmbig1", "SPECIES": "Alpha beta", "CAM_ID": "CAM_HOLD"},
        {"ToLID": "ilAmbig1", "SPECIES": "Gamma delta", "CAM_ID": "CAM_HOLD"},
        # Unambiguous ToLID with blank and NA sibling rows sharing CAM_PROMO
        {"ToLID": "ilValid1", "SPECIES": "Alpha beta", "CAM_ID": "CAM_PROMO"},
        {"ToLID": "", "SPECIES": "Alpha beta", "CAM_ID": "CAM_PROMO"},
        {"ToLID": "NA", "SPECIES": "Alpha beta", "CAM_ID": "CAM_PROMO"},
    ]
    existing = {
        "manifest_snapshot": "2026-12-11T21:29:01.016Z",
        "manifest": [],
        "manifest_records": ["CAM_HOLD", "CAM_PROMO"],
        "positive_yield": {
            "ilAmbig1": ["Alpha beta", refresh.REPORTS + "Alpha_beta/"],
        },
    }
    html_alpha = _make_html(pacbio=[
        {"specimen": "ilAmbig1", "sum": 10},
        {"specimen": "ilValid1", "sum": 10},
    ])

    def fake_get(url, headers=None, timeout=None):
        if "Alpha_beta" in url:
            return _fake_response(200, html_alpha)
        return _fake_response(404, "")

    session = MagicMock()
    session.get.side_effect = fake_get

    snap, summary = refresh.refresh_public_snapshot(
        collection_rows, existing, tmp_path / "cache", workers=1, session=session
    )
    # Ambiguous ToLID must NOT promote CAM_HOLD out of manifest_records.
    assert "CAM_HOLD" in snap["manifest_records"]
    assert "ilAmbig1" not in snap["manifest"]
    # Blank/NA rows ignored so CAM_PROMO unambiguously promotes ilValid1!
    assert "CAM_PROMO" not in snap["manifest_records"]
    assert "ilValid1" in snap["manifest"]
    assert summary["promoted_cams"] == ["CAM_PROMO"]


def test_tolqc_slug_parity_probes_extra_coverage_taxa_such_as_neruda_aoede(tmp_path):
    cov_path = tmp_path / "sequencingCoverage.json"
    cov_path.write_text(json.dumps({
        "date": "2026-12-11",
        "taxa": {
            "Neruda aoede": {
                "manifest": 1, "missing": 1, "matched": 1, "conflicts": 1, "absent": [], "aliases": 0,
                "report": "https://tolqc.cog.sanger.ac.uk/meier/insects/Neruda_aoede/",
            },
            "Heliconius sp.": {"manifest": 1, "missing": 0, "matched": 0, "conflicts": 0, "absent": [], "aliases": 0},
        },
    }), encoding="utf-8")
    extra_taxa = refresh.load_coverage_report_taxa(cov_path)
    assert extra_taxa == {"Neruda aoede"}

    collection_rows = [
        {"ToLID": "ilNerAoed3", "SPECIES": "Heliconius aoede", "CAM_ID": "CAM074392", "Tube_1_manifest": "MEIER_000035"},
    ]
    existing = {
        "manifest_snapshot": "2026-12-11T21:29:01.016Z",
        "manifest": [],
        "manifest_records": [],
        "positive_yield": {},
    }
    html_neruda = _make_html(illumina=[{"specimen": "ilNerAoed3", "total_length": 5000}])
    probed_urls = []

    def fake_get(url, headers=None, timeout=30):
        probed_urls.append(url)
        if "Neruda_aoede" in url:
            return _fake_response(200, html_neruda)
        return _fake_response(404, "")

    session = MagicMock()
    session.get.side_effect = fake_get

    snap, summary = refresh.refresh_public_snapshot(
        collection_rows, existing, tmp_path / "cache", workers=1, session=session, extra_taxa=extra_taxa
    )
    assert any("Neruda_aoede" in u for u in probed_urls)
    assert any("SPECIES_MISMATCH: ilNerAoed3 listed in Neruda aoede" in w for w in summary["warnings"])
    assert "ilNerAoed3" not in snap["positive_yield"]

    # Committed sequencing_evidence.json also carries ilNerAoed3 for 13/13 conflict parity,
    # while determine_sequencing_status keeps CAM074392 as Manifest only (not Sequenced).
    assert pipeline._POSITIVE_YIELD.get("ilNerAoed3") == [
        "Neruda aoede",
        "https://tolqc.cog.sanger.ac.uk/meier/insects/Neruda_aoede/",
    ]
    assert pipeline.determine_sequencing_status(collection_rows[0]) == "Manifest only"

