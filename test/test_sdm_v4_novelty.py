"""Bit-7 extension rasters: novelty rules, encoding, and what the verifier rejects."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

V4 = Path(__file__).resolve().parents[1] / "sdm" / "v4"
sys.path.insert(0, str(V4))
import novelty  # noqa: E402


def test_every_byte_decodes_to_one_state_and_127_is_rejected():
    raw = np.array([v for v in range(256) if v != 127], dtype=np.uint8)
    suitability, novel, valid = novelty.decode_extension(raw)

    np.testing.assert_allclose(suitability[:127], np.arange(127) / 126)
    np.testing.assert_allclose(suitability[127:254], np.arange(127) / 126)
    assert not novel[:127].any() and novel[127:254].all()
    assert valid[:254].all()
    assert np.isnan(suitability[254]) and not novel[254] and not valid[254]

    with pytest.raises(ValueError, match="127"):
        novelty.decode_extension(np.array([0, 127, 255], dtype=np.uint8))
    with pytest.raises(ValueError, match="uint8"):
        novelty.decode_extension(np.array([0, 1], dtype=np.int16))


def test_encoding_round_trips_and_never_writes_127_or_nodata():
    p = np.concatenate([np.linspace(-0.1, 1.1, 5001), [0.0, 1.0]])
    for flag in (False, True):
        novel = np.full(len(p), flag)
        raw = novelty.encode_extension(p, novel)
        assert not np.isin(raw, [127, 255]).any()
        assert (raw.min(), raw.max()) == ((128, 254) if flag else (0, 126))
        suitability, decoded, valid = novelty.decode_extension(raw)
        assert valid.all() and (decoded == flag).all()
        assert np.abs(suitability - np.clip(p, 0, 1)).max() <= 0.5 / 126 + 1e-12
    with pytest.raises(ValueError):
        novelty.encode_extension(np.array([np.nan]), np.array([False]))


def test_mess_is_negative_only_outside_the_training_range():
    ref = np.array([[0.0, 10.0], [1.0, 20.0], [2.0, 30.0], [4.0, 50.0]])
    X = np.array([[0.0, 10.0], [4.0, 50.0], [1.5, 25.0], [-0.4, 25.0], [1.5, 54.0], [5.0, 60.0]])
    # Hand-worked: at the minimum f = 0; at the maximum f = 75 -> 50; mid f = 50 -> 100.
    np.testing.assert_allclose(novelty.mess_scores(ref, X), [0.0, 50.0, 100.0, -10.0, -10.0, -25.0])

    rng = np.random.default_rng(3)
    ref, X = rng.normal(size=(400, 11)), rng.normal(scale=1.6, size=(3000, 11))
    outside = ((X < ref.min(axis=0)) | (X > ref.max(axis=0))).any(axis=1)
    assert outside.any() and not outside.all()
    np.testing.assert_array_equal(novelty.mess_scores(ref, X) < 0, outside)


def test_mahalanobis_flags_new_combinations_inside_every_range():
    rng = np.random.default_rng(5)
    a = rng.normal(size=20_000)
    ref = np.column_stack([a * 1000.0, a + rng.normal(scale=0.05, size=len(a))])
    domain = novelty.NoveltyDomain(ref)
    mess_neg, mahal_hi = domain.flags(np.array([[2000.0, 2.0], [2000.0, -2.0]]))
    assert not mess_neg.any()
    assert mahal_hi.tolist() == [False, True]
    assert (domain.mahalanobis(ref) > domain.mahal_p999).mean() == pytest.approx(0.001, abs=1e-4)


def test_singular_training_domain_stays_finite():
    a = np.random.default_rng(7).normal(size=200)
    domain = novelty.NoveltyDomain(np.column_stack([a, 2 * a, np.ones(200)]))
    assert domain.ridge == novelty.RIDGE
    assert np.isfinite(domain.mahalanobis(np.array([[0.0, 5.0, 1.0]]))).all()


def test_verifier_rejects_bad_bytes_wrong_shares_and_stale_files():
    for module in ("rasterio", "pyproj", "sklearn", "shapely"):
        pytest.importorskip(module)
    import verify_outputs

    raw = np.array([[3, 100, 131, 254, 255]], dtype=np.uint8)  # displayed: 100 and 254
    good = {"ext_pct_novel": 50.0, "ext_pct_displayed_novel_ge005": 50.0}
    verify_outputs.check_extension_values(raw, good, "x.tif")
    with pytest.raises(ValueError, match="ext_pct_novel"):
        verify_outputs.check_extension_values(raw, {**good, "ext_pct_novel": 10.0}, "x.tif")
    bad = raw.copy()
    bad[0, 0] = 127
    with pytest.raises(ValueError, match="127"):
        verify_outputs.check_extension_values(bad, good, "x.tif")

    verify_outputs.check_file_parity(["a.tif", "b.tif"], ["b.tif", "a.tif"])
    with pytest.raises(ValueError, match="stale=\\['old.tif'\\]"):
        verify_outputs.check_file_parity(["a.tif", "old.tif"], ["a.tif"])
    with pytest.raises(ValueError, match="missing=\\['b.tif'\\]"):
        verify_outputs.check_file_parity(["a.tif"], ["a.tif", "b.tif"])
