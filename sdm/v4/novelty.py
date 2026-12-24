"""Environmental novelty (MESS + Mahalanobis) and Bit-7 extension-raster encoding for Wings Atlas SDM v4.

NumPy only, so the fitting worker, the verifier and the unit tests share one definition.

Extension byte layout (`bit7_novelty_q126`):
    0..126    suitability q/126, environment inside the training domain
    127       invalid, never written
    128..254  suitability (raw - 128)/126, environment novel
    255       nodata
"""
from __future__ import annotations

import numpy as np

EXT_SCALE_MAX = 126
NOVEL_BIT = 128
INVALID_VALUE = 127
NODATA = 255
MAHAL_QUANTILE = 0.999
RIDGE = 1e-6
MAX_CONDITION = 1e10

RASTER_ENCODING = {
    "core": "uint8_254",
    "extension": "bit7_novelty_q126",
    "ext_novelty_bit7": True,
    "nodata": NODATA,
    "invalid_values": [INVALID_VALUE],
    "novel_definition": "MESS < 0 or Mahalanobis > p99.9 of M_train",
}


def mess_scores(ref: np.ndarray, X: np.ndarray) -> np.ndarray:
    """Multivariate Environmental Similarity Surface (Elith et al., 2010, eq. S1-S2).

    Returns the minimum similarity across predictors. It is negative exactly when at least one
    predictor lies outside the reference minimum or maximum.
    """
    ref = np.asarray(ref, dtype=np.float64)
    X = np.asarray(X, dtype=np.float64)
    out = np.full(len(X), np.inf)
    for j in range(ref.shape[1]):
        r = np.sort(ref[:, j])
        x = X[:, j]
        lo, hi = r[0], r[-1]
        span = hi - lo if hi > lo else 1.0
        f = 100.0 * np.searchsorted(r, x, side="left") / len(r)
        sim = np.where(f <= 50.0, 2.0 * f, 2.0 * (100.0 - f))
        sim = np.where(x < lo, 100.0 * (x - lo) / span, sim)
        sim = np.where(x > hi, 100.0 * (hi - x) / span, sim)
        np.minimum(out, sim, out=out)
    return out


class NoveltyDomain:
    """Training-domain reference used to flag novel environments."""

    def __init__(self, m_train: np.ndarray):
        ref = np.asarray(m_train, dtype=np.float64)
        if ref.ndim != 2 or len(ref) < 2 or not np.all(np.isfinite(ref)):
            raise ValueError("M_train must be a finite 2-D array with at least two rows")
        self.ref = ref
        self.mean = ref.mean(axis=0)
        sd = ref.std(axis=0)
        self.sd = np.where(sd > 0.0, sd, 1.0)
        # Covariance of standardized predictors, so units do not affect conditioning or the ridge.
        z = (ref - self.mean) / self.sd
        cov = z.T @ z / (len(z) - 1)
        self.ridge = 0.0
        if not np.linalg.cond(cov) < MAX_CONDITION:
            self.ridge = RIDGE
            cov = cov + RIDGE * np.eye(cov.shape[0])
        self.precision = np.linalg.inv(cov)
        if not np.all(np.isfinite(self.precision)):
            raise ValueError("Non-finite inverse covariance")
        mahal_train = self.mahalanobis(ref)
        self.mahal_p999 = float(np.quantile(mahal_train, MAHAL_QUANTILE))
        if not np.isfinite(self.mahal_p999):
            raise ValueError("Non-finite Mahalanobis threshold")

    def mahalanobis(self, X: np.ndarray) -> np.ndarray:
        z = (np.asarray(X, dtype=np.float64) - self.mean) / self.sd
        d2 = np.einsum("ij,ij->i", z @ self.precision, z)
        d = np.sqrt(np.maximum(d2, 0.0))
        if not np.all(np.isfinite(d)):
            raise ValueError("Non-finite Mahalanobis distance")
        return d

    def flags(self, X: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Return (MESS < 0, Mahalanobis > p99.9). A cell is novel when either holds."""
        return mess_scores(self.ref, X) < 0.0, self.mahalanobis(X) > self.mahal_p999


def encode_extension(p: np.ndarray, novel: np.ndarray) -> np.ndarray:
    """Encode suitability 0..1 plus a novelty flag for valid extension cells."""
    p = np.asarray(p, dtype=np.float64)
    if not np.all(np.isfinite(p)):
        raise ValueError("Non-finite suitability")
    q7 = np.rint(np.clip(p, 0.0, 1.0) * EXT_SCALE_MAX).astype(np.uint8)
    return np.where(np.asarray(novel, dtype=bool), q7 + np.uint8(NOVEL_BIT), q7).astype(np.uint8)


def decode_extension(raw: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return (suitability with NaN for nodata, novel, valid). Raises ValueError on raw 127."""
    raw = np.asarray(raw)
    if raw.dtype != np.uint8:
        raise ValueError(f"Extension raster must be uint8, got {raw.dtype}")
    n_bad = int(np.count_nonzero(raw == INVALID_VALUE))
    if n_bad:
        raise ValueError(f"Extension raster holds {n_bad} cells with the invalid value {INVALID_VALUE}")
    valid = raw != NODATA
    novel = valid & (raw >= NOVEL_BIT)
    q7 = np.where(novel, raw & 0x7F, raw).astype(np.float64)
    return np.where(valid, q7 / EXT_SCALE_MAX, np.nan), novel, valid
