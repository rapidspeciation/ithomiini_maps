#!/usr/bin/env python3
"""Regenerate the ranked, square-cropped Wings Atlas mimicry catalog.

Run with Python 3.11, numpy, onnxruntime and Pillow. Model weights and wing
boxes come from sibling WingsClassificator and shiny-wings-gallery checkouts
(override WINGS_CLASSIFICATOR_DIR and WING_BOXES_JSON as needed). Run
python scripts/build_mimicry_representatives.py, inspect the contact sheets in
.work/mimicry, then copy mimicry_representatives.json into public/data.
Use MIMICRY_WORK_DIR to select a different cache and output directory.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import threading
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw, ImageFont, ImageOps

from heliconiini_representatives import SELECTION_KEY, add_heliconiini, write_plates

# ---------------------------------------------------------------------------
# Paths & constants
# ---------------------------------------------------------------------------
ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "public" / "data"
MODEL_ROOT = Path(os.environ.get("WINGS_CLASSIFICATOR_DIR", ROOT.parent / "WingsClassificator"))
WORK_DIR = Path(os.environ.get("MIMICRY_WORK_DIR", ROOT / ".work" / "mimicry"))
CACHE_DIR = WORK_DIR / "cache"

DATA_FILES = [
    "map_points_sanger.json",
    "map_points_gbif_other.json",
    "map_points_dore.json",
    "map_points_inaturalist.json",
    "map_points_images.json",
]

WINGSEG_S2_ONNX = (
    MODEL_ROOT / "reports/wing_detector_aut3_20261211/assets/wing_seg_s2.onnx"
)
WINGSEG_V6B_ONNX = (
    MODEL_ROOT / "reports/wingseg_overnight_astra_20261211/current.onnx"
)
WINGSEG_SANGER_ONNX = (
    MODEL_ROOT / "models/dorsal_ventral_wings_20261015/model/wingseg_640.onnx"
)
MUSEUM_DET_ONNX = (
    MODEL_ROOT / "reports/museum_label_ocr_20261213/compact_onnx_dev_20261213/models/museum_layout_det.onnx"
)
WING_BOXES_V6_JSON = Path(
    os.environ.get("WING_BOXES_JSON", ROOT.parent / "shiny-wings-gallery/public/data/wing_boxes_v6.json")
)

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
M1_ROLES = ["specimen_with_labels", "label_only", "specimen_only", "whole_drawer"]

# Polite network throttle (<= 4 req/s across worker threads)
MAX_WORKERS = 4
MIN_REQ_INTERVAL = 0.26  # ~3.8 req/s global rate limit
FETCH_WIDTH = 800

# Taxonomically verified rescue rules for rings with 0 direct photos or 0 direct living photos:
# - monoring species: 100% of named-ring records across all 5 datasets belong strictly to this ring
# - orthographic + exact subspecies: Elzunia humboldt (Dore) == Elzunia humboldtii (GBIF/iNat)
# - country-exclusive subspecies: verified 100% single-ring within that country in map_points_*.json
RESCUE_RULES: dict[str, list[dict[str, Any]]] = {
    "Duillia": [
        {"sp": "Godyris duillia", "rule": "monoring_species"},
        {"sp": "Hypomenitis alphesiboea", "rule": "monoring_species"},
    ],
    "Pavonii": [
        {"sp": "Elzunia pavonii", "rule": "monoring_species"},
    ],
    "Quintina": [
        {"sp": "Oleria quintina", "rule": "monoring_species"},
    ],
    "Humboldt": [
        {
            "sp": "Elzunia humboldtii",
            "ssp_in": {"humboldtii", "humboldt", "cassandrina", "albomaculata"},
            "display_sp": "Elzunia humboldt",
            "rule": "orthographic_exact_ssp",
        },
    ],
    "Dercyllidas": [
        {
            "sp": "Patricia dercyllidas",
            "country_in": {"Colombia", "Venezuela"},
            "display_ssp": "dercyllidas",
            "rule": "country_exclusive_ssp",
        },
    ],
    "Ticida-M": [
        {
            "sp": "Episcada ticidella",
            "country_in": {"Ecuador"},
            "display_ssp": "ticidella",
            "rule": "country_exclusive_ssp",
        },
    ],
    "Vestilla": [
        {
            "sp": "Pteronymia vestilla",
            "country_in": {"Venezuela"},
            "display_ssp": "vestilla",
            "rule": "country_exclusive_ssp",
        },
    ],
    "Duessa": [
        {
            "sp": "Napeogenes duessa",
            "country_in": {"Bolivia"},
            "display_ssp": "mastersi",
            "rule": "country_exclusive_ssp",
        },
    ],
}


# ---------------------------------------------------------------------------
# URL & Photo Tier helpers
# ---------------------------------------------------------------------------
def unwrap_wsrv(url: str) -> str:
    if not url or "wsrv.nl" not in url:
        return url or ""
    try:
        parsed = urllib.parse.urlparse(url)
        qs = urllib.parse.parse_qs(parsed.query)
        if "url" in qs and qs["url"]:
            return qs["url"][0]
    except Exception:
        pass
    return url


def canonical_image_url(url: str) -> str:
    """Return clean canonical URL (unwrapping stale wsrv.nl wrappers if present, keeping original)."""
    return unwrap_wsrv(url).strip()


def classify_photo_type(rec: dict[str, Any]) -> str:
    """Classify record into 'living' (Tier 1), 'museum' (Tier 2), or 'sanger' (Tier 3)."""
    src = (rec.get("source") or "").strip()
    url = canonical_image_url(rec.get("image_url") or "")
    u_low = url.lower()
    inst = (rec.get("institution_code") or "").lower()
    obs = (rec.get("observation_url") or "").lower()

    if src == "Sanger Institute" or "wellcome sanger" in inst:
        return "sanger"
    if "zenodo.org" in u_low and ("/cam" in u_low or "cam0" in u_low):
        return "sanger"

    if src == "iNaturalist" or "inaturalist" in u_low:
        return "living"
    if "e-butterfly.org" in u_low or "observation.org" in u_low:
        return "living"
    if "staticflickr.com" in u_low and ("naturgucker" in inst or "enjoynature" in obs):
        return "living"

    return "museum"


TIER_RANK = {"living": 0, "museum": 1, "sanger": 2}


def build_fetch_url(raw_url: str, width: int = FETCH_WIDTH) -> list[str]:
    """Build ordered candidate fetch URLs (wsrv proxy first, then direct fallback)."""
    orig = canonical_image_url(raw_url)
    if not orig:
        return []
    https_orig = orig
    if https_orig.startswith("http://"):
        https_orig = "https://" + https_orig[len("http://"):]
    # Resize IIIF v2/v3 politely when fetching directly
    direct = https_orig
    if "iiif.mcz.harvard.edu" in direct and "/full/max/" in direct:
        direct = direct.replace("/full/max/", f"/full/{width},/")
    wsrv = f"https://wsrv.nl/?url={urllib.parse.quote(direct, safe='')}&w={width}&q=88&output=jpg"
    # For Sanger Google Drive, also add lh3 fallback
    urls = [wsrv, direct]
    if "drive.google.com" in orig and "id=" in orig:
        fid = urllib.parse.parse_qs(urllib.parse.urlparse(orig).query).get("id", [""])[0]
        if fid:
            urls.append(f"https://lh3.googleusercontent.com/d/{fid}=w{width}")
    if orig != direct:
        urls.append(orig)
    return urls


# Thread-safe rate limiter

_rate_lock = threading.Lock()
_last_req_ts = 0.0


def _polite_wait() -> None:
    global _last_req_ts
    with _rate_lock:
        now = time.monotonic()
        wait = MIN_REQ_INTERVAL - (now - _last_req_ts)
        if wait > 0:
            time.sleep(wait)
        _last_req_ts = time.monotonic()


def fetch_image_cached(raw_url: str) -> tuple[Image.Image | None, dict[str, Any]]:
    """Fetch and cache resized image (w<=800) with polite rate limiting."""
    orig = canonical_image_url(raw_url)
    h = hashlib.sha1(orig.encode("utf-8")).hexdigest()[:16]
    jpg_path = CACHE_DIR / f"{h}.jpg"
    meta_path = CACHE_DIR / f"{h}.json"

    if jpg_path.exists() and meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text())
            if meta.get("ok"):
                im = Image.open(jpg_path).convert("RGB")
                return im, meta
            return None, meta
        except Exception:
            pass

    urls = build_fetch_url(raw_url, FETCH_WIDTH)
    last_err = ""
    for u in urls:
        _polite_wait()
        try:
            req = urllib.request.Request(
                u,
                headers={
                    "User-Agent": "WingsAtlas-MimicryCropper/1.0 (academic biodiversity atlas)",
                    "Accept": "image/*,*/*;q=0.8",
                },
            )
            with urllib.request.urlopen(req, timeout=22) as resp:
                if resp.status != 200:
                    last_err = f"HTTP {resp.status}"
                    continue
                data = resp.read()
                im = Image.open(BytesIO(data))
                im = ImageOps.exif_transpose(im).convert("RGB")
                w, hh = im.size
                if min(w, hh) < 200:
                    last_err = f"too_small:{w}x{hh}"
                    continue
                im.save(jpg_path, format="JPEG", quality=92)
                meta = {"ok": True, "w": w, "h": hh, "fetched_from": u, "orig": orig, "cache": str(jpg_path)}
                meta_path.write_text(json.dumps(meta))
                return im, meta
        except Exception as e:
            last_err = str(e)[:120]
            continue

    meta = {"ok": False, "err": last_err, "orig": orig}
    meta_path.write_text(json.dumps(meta))
    return None, meta


# ---------------------------------------------------------------------------
# ONNX Detectors (CPU, <= 4 threads)
# ---------------------------------------------------------------------------
def _make_ort(path: Path, threads: int = 4) -> ort.InferenceSession:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(str(path), sess_options=opts, providers=["CPUExecutionProvider"])


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -30.0, 30.0)))


def _box_iou(a: list[float], b: list[float]) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    aa = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    ab = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    return inter / (aa + ab - inter + 1e-9)


def _box_union(boxes: list[list[float]]) -> list[float]:
    return [
        min(b[0] for b in boxes),
        min(b[1] for b in boxes),
        max(b[2] for b in boxes),
        max(b[3] for b in boxes),
    ]


class ButterflyDetectors:
    def __init__(self, threads: int = 4):
        # Optional: without these weights the living and museum paths use the other detectors.
        self.s2 = _make_ort(WINGSEG_S2_ONNX, threads=threads) if WINGSEG_S2_ONNX.exists() else None
        self.v6b = _make_ort(WINGSEG_V6B_ONNX, threads=threads)
        self.sanger_seg = _make_ort(WINGSEG_SANGER_ONNX, threads=threads)
        self.m1 = _make_ort(MUSEUM_DET_ONNX, threads=threads)
        self.wb_v6: dict[str, Any] = json.loads(WING_BOXES_V6_JSON.read_text())

    @staticmethod
    def _run_yolo_seg(sess: ort.InferenceSession | None, im: Image.Image, conf: float = 0.20, S: int = 640) -> list[tuple[float, list[float]]]:
        if sess is None:
            return []
        W, H = im.size
        r = min(S / W, S / H)
        nw, nh = int(round(W * r)), int(round(H * r))
        px, py = int(round((S - nw) / 2 - 0.1)), int(round((S - nh) / 2 - 0.1))
        canvas = Image.new("RGB", (S, S), (114, 114, 114))
        canvas.paste(im.resize((nw, nh), Image.Resampling.BILINEAR), (px, py))
        x = (np.asarray(canvas, dtype=np.float32) / 255.0).transpose(2, 0, 1)[None, ...]
        out0 = sess.run(None, {"images": x})[0][0]
        raw = []
        for row in out0:
            sc = float(row[4])
            if sc < conf:
                continue
            x1 = max(0.0, (float(row[0]) - px) / r) / W
            y1 = max(0.0, (float(row[1]) - py) / r) / H
            x2 = min(float(W), (float(row[2]) - px) / r) / W
            y2 = min(float(H), (float(row[3]) - py) / r) / H
            if x2 > x1 + 1e-3 and y2 > y1 + 1e-3:
                raw.append((sc, [x1, y1, x2, y2]))
        raw.sort(key=lambda t: -t[0])
        kept = []
        for sc, b in raw:
            if all(_box_iou(b, kb) < 0.55 for _, kb in kept):
                kept.append((sc, b))
            if len(kept) >= 8:
                break
        return kept

    def run_m1(self, im: Image.Image, conf: float = 0.20) -> tuple[list[tuple[float, list[float]]], str]:
        W, H = im.size
        S = 640
        scale = S / float(max(W, H))
        nw, nh = max(1, int(round(W * scale))), max(1, int(round(H * scale)))
        px, py = (S - nw) // 2, (S - nh) // 2
        canvas = Image.new("RGB", (S, S), (128, 128, 128))
        canvas.paste(im.resize((nw, nh), Image.Resampling.BILINEAR), (px, py))
        arr = (np.asarray(canvas, dtype=np.float32) / 255.0 - IMAGENET_MEAN) / IMAGENET_STD
        x = arr.transpose(2, 0, 1)[None, ...].astype(np.float32)
        cl, pb, ct, rl = self.m1.run(None, {"image": x})
        cls_p = _sigmoid(cl[0])
        ctr_p = _sigmoid(ct[0, :, 0])
        sc_bf = np.sqrt(cls_p[:, 0] * ctr_p)  # class 0 = butterfly_specimen
        role = M1_ROLES[int(np.argmax(rl[0]))]
        m = sc_bf >= conf
        dets = []
        if np.any(m):
            boxes = pb[0][m].clip(0.0, 640.0)
            scores = sc_bf[m]
            order = np.argsort(-scores)[:60]
            kept = []
            for idx in order:
                b = [float(v) for v in boxes[idx]]
                if all(_box_iou(b, kb) <= 0.50 for kb in kept):
                    kept.append(b)
                    x1 = max(0.0, (b[0] - px) / scale) / W
                    y1 = max(0.0, (b[1] - py) / scale) / H
                    x2 = min(float(W), (b[2] - px) / scale) / W
                    y2 = min(float(H), (b[3] - py) / scale) / H
                    if x2 > x1 + 1e-3 and y2 > y1 + 1e-3:
                        dets.append((float(scores[idx]), [x1, y1, x2, y2]))
        return dets, role

    def detect(self, im: Image.Image, photo_type: str, rec_id: str = "") -> dict[str, Any]:
        W, H = im.size
        # --- Tier 3: Sanger wing-box shots ---
        if photo_type == "sanger":
            wb_entry = self.wb_v6.get(f"{rec_id}d") or self.wb_v6.get(rec_id)
            if wb_entry and isinstance(wb_entry, list) and wb_entry[0].get("box"):
                b = [float(v) for v in wb_entry[0]["box"]]
                conf = float(wb_entry[0].get("conf", 0.95))
                return {
                    "ok": True,
                    "tight_box": b,
                    "conf": conf,
                    "method": "wing_boxes_v6",
                    "pad_mult": 1.08,  # wing_boxes_v6 already includes ~8% buffer around the 4 wings
                    "consensus": True,
                    "n_dets": 1,
                    "role": "sanger_wings",
                }
            # Fallback: run wingseg_640.onnx on Sanger image
            dets = self._run_yolo_seg(self.sanger_seg, im, conf=0.25)
            if dets:
                # Filter out tiny outlier detections
                top_dets = [b for s, b in dets[:4] if s >= 0.30] or [dets[0][1]]
                return {
                    "ok": True,
                    "tight_box": _box_union(top_dets),
                    "conf": float(np.mean([s for s, _ in dets[:len(top_dets)]])),
                    "method": "wingseg_640_union",
                    "pad_mult": 1.24,
                    "consensus": len(top_dets) >= 2,
                    "n_dets": len(top_dets),
                    "role": "sanger_wings",
                }

        # --- Tier 2: Museum whole specimens ---
        if photo_type == "museum":
            m1_dets, role = self.run_m1(im, conf=0.22)
            s2_dets = self._run_yolo_seg(self.s2, im, conf=0.25)
            if role == "whole_drawer" and len(m1_dets) >= 4:
                return {"ok": False, "reason": "whole_drawer", "role": role, "conf": 0.0}
            if role == "label_only" and not m1_dets and not s2_dets:
                return {"ok": False, "reason": "label_only", "role": role, "conf": 0.0}
            if m1_dets:
                # Pick primary specimen (highest conf * area^0.25)
                best_sc, best_b = max(
                    m1_dets[:4],
                    key=lambda t: t[0] * (((t[1][2] - t[1][0]) * (t[1][3] - t[1][1])) ** 0.25),
                )
                # Merge any overlapping wing detections from s2_640 so wingtips are never clipped
                boxes = [best_b]
                consensus = False
                for sc2, b2 in s2_dets:
                    if sc2 >= 0.30 and _box_iou(best_b, b2) >= 0.15:
                        boxes.append(b2)
                        consensus = True
                return {
                    "ok": True,
                    "tight_box": _box_union(boxes),
                    "conf": best_sc,
                    "method": "museum_layout_det+s2" if consensus else "museum_layout_det",
                    "pad_mult": 1.24,
                    "consensus": consensus,
                    "n_dets": len(m1_dets),
                    "role": role,
                }
            if s2_dets:
                return {
                    "ok": True,
                    "tight_box": s2_dets[0][1],
                    "conf": s2_dets[0][0],
                    "method": "s2_museum_fallback",
                    "pad_mult": 1.28,
                    "consensus": False,
                    "n_dets": len(s2_dets),
                    "role": role,
                }
            return {"ok": False, "reason": "no_det_museum", "role": role, "conf": 0.0}

        # --- Tier 1: Living butterflies ---
        s2_dets = self._run_yolo_seg(self.s2, im, conf=0.22)
        v6b_dets = self._run_yolo_seg(self.v6b, im, conf=0.22)

        # Build merged candidate subjects from s2 + v6b
        if s2_dets or v6b_dets:
            # Prefer s2 top detections, check consensus with v6b
            primary_list = s2_dets if s2_dets else v6b_dets
            secondary_list = v6b_dets if s2_dets else []

            best_cand = None
            best_rank = -1.0
            for sc1, b1 in primary_list[:4]:
                area1 = (b1[2] - b1[0]) * (b1[3] - b1[1])
                matched_b = [b1]
                matched_sc = [sc1]
                consensus = False
                for sc2, b2 in secondary_list[:4]:
                    if _box_iou(b1, b2) >= 0.35:
                        matched_b.append(b2)
                        matched_sc.append(sc2)
                        consensus = True
                # Also merge touching/overlapping secondary wing boxes of the SAME butterfly
                for sc_other, b_other in primary_list[:4]:
                    if b_other is b1:
                        continue
                    # Expand b1 slightly to check if it's the other wing of the same perched butterfly
                    pad_x = 0.08 * (b1[2] - b1[0])
                    pad_y = 0.08 * (b1[3] - b1[1])
                    exp1 = [b1[0] - pad_x, b1[1] - pad_y, b1[2] + pad_x, b1[3] + pad_y]
                    if sc_other >= 0.35 and _box_iou(exp1, b_other) > 0.05:
                        matched_b.append(b_other)
                u_box = _box_union(matched_b)
                mean_sc = float(np.mean(matched_sc))
                rank = mean_sc + (0.20 if consensus else 0.0) + 0.15 * min(1.0, math.sqrt(area1) / 0.45)
                if rank > best_rank:
                    best_rank = rank
                    best_cand = (mean_sc, u_box, consensus, len(primary_list))

            if best_cand is not None:
                sc, u_box, consensus, nd = best_cand
                return {
                    "ok": True,
                    "tight_box": u_box,
                    "conf": sc,
                    "method": "s2+v6b_consensus" if consensus else ("s2_640" if s2_dets else "v6b_640"),
                    "pad_mult": 1.32,
                    "consensus": consensus,
                    "n_dets": nd,
                    "role": "living",
                }

        # Fallback: museum_layout_det butterfly_specimen
        m1_dets, role = self.run_m1(im, conf=0.35)
        if m1_dets:
            return {
                "ok": True,
                "tight_box": m1_dets[0][1],
                "conf": m1_dets[0][0] * 0.85,
                "method": "m1_living_fallback",
                "pad_mult": 1.34,
                "consensus": False,
                "n_dets": len(m1_dets),
                "role": role,
            }

        return {"ok": False, "reason": "no_det_living", "role": "living", "conf": 0.0}


# ---------------------------------------------------------------------------
# Crop box geometry & quality scoring
# ---------------------------------------------------------------------------
def compute_square_crop(
    W: int, H: int, tight_box: list[float], pad_mult: float = 1.32
) -> tuple[list[float], dict[str, Any]]:
    """Compute a pixel-square normalized crop_box [x, y, w, h] around tight_box [x1, y1, x2, y2]."""
    x1, y1, x2, y2 = tight_box
    px1, py1, px2, py2 = x1 * W, y1 * H, x2 * W, y2 * H
    bw = max(1.0, px2 - px1)
    bh = max(1.0, py2 - py1)
    cx = 0.5 * (px1 + px2)
    cy = 0.5 * (py1 + py2)

    desired_side = max(bw, bh) * pad_mult
    min_dim = float(min(W, H))
    clipped_by_aspect = desired_side > min_dim * 1.08 and max(bw, bh) > min_dim * 0.96
    side = min(desired_side, min_dim)
    # Keep minimum sensible crop size (avoid extreme upscaling on tiny specs)
    side = max(side, min(min_dim, 64.0))

    sx1 = cx - 0.5 * side
    sy1 = cy - 0.5 * side
    sx1 = max(0.0, min(sx1, W - side))
    sy1 = max(0.0, min(sy1, H - side))

    nx = round(sx1 / W, 4)
    ny = round(sy1 / H, 4)
    nw = round(side / W, 4)
    nh = round(side / H, 4)
    # Clamp tiny rounding overshoot
    if nx + nw > 1.0:
        nw = round(1.0 - nx, 4)
    if ny + nh > 1.0:
        nh = round(1.0 - ny, 4)

    info = {
        "bw_px": round(bw, 1),
        "bh_px": round(bh, 1),
        "side_px": round(side, 1),
        "bf_fill_frac": round(max(bw, bh) / max(1.0, side), 3),
        "area_frac": round((bw * bh) / max(1.0, W * H), 4),
        "clipped_by_aspect": clipped_by_aspect,
        "touches_edge": bool(x1 < 0.012 or y1 < 0.012 or x2 > 0.988 or y2 > 0.988),
    }
    return [nx, ny, nw, nh], info


def compute_sharpness(im: Image.Image, tight_box: list[float]) -> float:
    """Normalized sharpness score [0..1] via Laplacian variance on butterfly ROI."""
    W, H = im.size
    x1 = max(0, int(tight_box[0] * W))
    y1 = max(0, int(tight_box[1] * H))
    x2 = min(W, max(x1 + 8, int(tight_box[2] * W)))
    y2 = min(H, max(y1 + 8, int(tight_box[3] * H)))
    roi = im.crop((x1, y1, x2, y2)).convert("L").resize((160, 160), Image.Resampling.BILINEAR)
    arr = np.asarray(roi, dtype=np.float32)
    lap = (
        -4.0 * arr[1:-1, 1:-1]
        + arr[:-2, 1:-1]
        + arr[2:, 1:-1]
        + arr[1:-1, :-2]
        + arr[1:-1, 2:]
    )
    var = float(np.var(lap))
    # Map log10(var+1) roughly from [1.2 .. 3.5] -> [0 .. 1]
    return float(np.clip((math.log10(var + 1.0) - 1.2) / 2.2, 0.0, 1.0))


def score_candidate(im: Image.Image, det: dict[str, Any], crop_info: dict[str, Any], photo_type: str) -> float:
    """Compute overall visual quality score [0..1.5] for ranking candidate photos."""
    if not det.get("ok"):
        return -1.0
    conf = float(det.get("conf", 0.0))
    W, H = im.size
    bf_max = max(crop_info["bw_px"], crop_info["bh_px"])
    bf_min = min(crop_info["bw_px"], crop_info["bh_px"])
    area_frac = crop_info["area_frac"]

    # Size score: strongly prefer crisp butterflies >= 180px on 800px fetch
    size_score = float(np.clip((bf_max - 80.0) / 340.0, 0.0, 1.0))
    if bf_max < 110.0 or area_frac < 0.018:
        size_score *= 0.25  # tiny distant dot penalty
    if bf_min < 50.0:
        size_score *= 0.5

    # Sharpness
    sharp = compute_sharpness(im, det["tight_box"])

    # Framing & aspect safety
    framing = 1.0
    if crop_info["clipped_by_aspect"]:
        framing -= 0.40
    if crop_info["touches_edge"]:
        framing -= 0.30
    # Slight preference for moderate aspect ratio of the butterfly bbox (not a thin edge-on sliver)
    ar = max(crop_info["bw_px"], crop_info["bh_px"]) / max(1.0, min(crop_info["bw_px"], crop_info["bh_px"]))
    if ar > 3.2:
        framing -= 0.25
    elif ar > 2.4:
        framing -= 0.10
    framing = max(0.0, framing)

    # Resolution score
    res_score = float(np.clip((min(W, H) - 250.0) / 350.0, 0.0, 1.0))

    # Consensus bonus
    cons = 0.12 if det.get("consensus") else 0.0
    # Penalty if too many disconnected detections (crowded frame)
    crowd_pen = 0.08 if det.get("n_dets", 1) >= 4 and photo_type == "living" else 0.0

    # Slight penalty for BOLD (occasionally caterpillars/spreads) vs MCZ/ETHZ on museum tier
    score = (
        0.34 * conf
        + 0.24 * size_score
        + 0.18 * sharp
        + 0.16 * framing
        + 0.08 * res_score
        + cons
        - crowd_pen
    )
    return round(float(score), 4)


# ---------------------------------------------------------------------------
# Data Loading & Inventory
# ---------------------------------------------------------------------------
def load_all_records() -> list[dict[str, Any]]:
    recs = []
    manifest = json.loads((DATA_DIR / 'data_manifest.json').read_text())
    files = DATA_FILES
    if manifest.get('version') == 2:
        files = [v['file'] for v in manifest['sources'].values() if 'file' in v]
        files.extend(c['path'] for c in manifest['chunks'] if c['tribe'] == 'Ithomiini')
        files.append(manifest['image_supplement'])
    for fn in files:
        p = DATA_DIR / fn
        with p.open() as f:
            for r in json.load(f):
                # Heliconiini photos are a curated selection (heliconiini_representatives.py).
                if r.get("tribe") == "Heliconiini":
                    continue
                r["_file"] = fn
                recs.append(r)
    return recs


def build_before_defaults(all_recs: list[dict[str, Any]]) -> dict[str, dict[str, Any] | None]:
    """Replicate exact current MimicrySelector.vue + dataPhotoLookup.js default cover card per ring."""
    # dataPhotoLookup.js sorts Sanger first, then alphabetically by scientific_name + subspecies,
    # deduplicates by (scientific_name|subspecies), then MimicrySelector.vue groups by species
    # and sorts species alphabetically (Object.keys(grouped).sort())!
    by_ring = defaultdict(list)
    all_rings = set()
    for r in all_recs:
        ring = r.get("mimicry_ring")
        if ring and ring != "Unknown":
            all_rings.add(ring)
            if r.get("image_url"):
                by_ring[ring].append(r)

    defaults: dict[str, dict[str, Any] | None] = {}
    for ring in sorted(all_rings):
        reps = list(by_ring[ring])
        reps.sort(
            key=lambda x: (
                0 if x.get("source") == "Sanger Institute" else 1,
                f"{x.get('scientific_name') or ''} {x.get('subspecies') or ''}",
            )
        )
        seen = set()
        dedup = []
        for rep in reps:
            k = f"{rep.get('scientific_name')}|{rep.get('subspecies') or ''}"
            if k not in seen:
                seen.add(k)
                dedup.append(rep)
        if not dedup:
            defaults[ring] = None
            continue
        # MimicrySelector.vue groups by scientific_name and sorts species keys alphabetically
        grouped = defaultdict(list)
        for rep in dedup:
            grouped[rep.get("scientific_name") or "Unknown"].append(rep)
        first_sp = sorted(grouped.keys())[0]
        defaults[ring] = grouped[first_sp][0]
    return defaults


def collect_ring_candidates(all_recs: list[dict[str, Any]]) -> tuple[list[str], dict[str, dict[tuple[str, str], list[dict[str, Any]]]]]:
    """
    Inventory all rings and (species, subspecies) pairs with candidate photos,
    including taxonomically verified rescue matches for empty / non-living rings.
    """
    all_rings_set = set()
    # ring -> (sp, ssp) -> list of candidate records
    candidates: dict[str, dict[tuple[str, str], list[dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))

    # 1. Direct records (mimicry_ring == ring)
    for r in all_recs:
        ring = r.get("mimicry_ring")
        if ring and ring != "Unknown":
            all_rings_set.add(ring)
            if r.get("image_url"):
                sp = (r.get("scientific_name") or "").strip()
                ssp = (r.get("subspecies") or "").strip()
                c = dict(r)
                c["_photo_type"] = classify_photo_type(r)
                c["_match_basis"] = "direct"
                c["_disp_sp"] = sp
                c["_disp_ssp"] = ssp
                candidates[ring][(sp, ssp)].append(c)

    # 2. Taxonomically verified rescue rules (only from Unknown-ring records so we never steal another ring!)
    for ring, rules in RESCUE_RULES.items():
        for rule in rules:
            target_sp = rule["sp"]
            ssp_in = rule.get("ssp_in")
            country_in = rule.get("country_in")
            for r in all_recs:
                if not r.get("image_url"):
                    continue
                if r.get("scientific_name") != target_sp:
                    continue
                # Only pull from Unknown-ring records (never from another named mimicry ring!)
                if r.get("mimicry_ring") not in (None, "", "Unknown"):
                    continue
                rec_ssp = (r.get("subspecies") or "").strip().lower()
                rec_country = (r.get("country") or "").strip()
                if ssp_in is not None and rec_ssp not in ssp_in:
                    continue
                if country_in is not None and rec_country not in country_in:
                    continue
                disp_sp = rule.get("display_sp") or target_sp
                disp_ssp = rule.get("display_ssp") if rule.get("display_ssp") is not None else (r.get("subspecies") or "").strip()
                c = dict(r)
                c["_photo_type"] = classify_photo_type(r)
                c["_match_basis"] = rule["rule"]
                c["_disp_sp"] = disp_sp
                c["_disp_ssp"] = disp_ssp
                candidates[ring][(disp_sp, disp_ssp)].append(c)

    return sorted(all_rings_set), candidates


def deduplicate_urls(recs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen = set()
    out = []
    for r in recs:
        u = canonical_image_url(r.get("image_url") or "")
        if not u or u in seen:
            continue
        seen.add(u)
        out.append(r)
    return out


# ---------------------------------------------------------------------------
# Contact sheet rendering
# ---------------------------------------------------------------------------
def crop_pil_by_norm_box(im: Image.Image, crop_box: list[float], out_size: int = 240) -> Image.Image:
    W, H = im.size
    x, y, w, h = crop_box
    px1 = max(0, int(round(x * W)))
    py1 = max(0, int(round(y * H)))
    px2 = min(W, max(px1 + 2, int(round((x + w) * W))))
    py2 = min(H, max(py1 + 2, int(round((y + h) * H))))
    return im.crop((px1, py1, px2, py2)).resize((out_size, out_size), Image.Resampling.LANCZOS)


def cover_crop_pil(im: Image.Image, out_size: int = 240) -> Image.Image:
    """Simulate CSS `object-fit: cover` inside a square container (before state)."""
    W, H = im.size
    side = min(W, H)
    left = (W - side) // 2
    top = (H - side) // 2
    return im.crop((left, top, left + side, top + side)).resize((out_size, out_size), Image.Resampling.LANCZOS)


def render_contact_sheet(
    rings: list[str],
    entries: dict[str, dict[str, Any] | None],
    out_path: Path,
    title: str,
    use_crop_box: bool,
) -> None:
    cols = 9
    rows = math.ceil(len(rings) / cols)
    cell_w = 240
    img_sz = 216
    pad = 12
    text_h = 56
    cell_h = pad + img_sz + text_h + 6
    header_h = 46

    canvas = Image.new("RGB", (cols * cell_w + pad, header_h + rows * cell_h + pad), (24, 26, 36))
    draw = ImageDraw.Draw(canvas)
    try:
        font_title = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 20)
        font_ring = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 14)
        font_sub = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 11)
        font_badge = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 10)
    except Exception:
        font_title = font_ring = font_sub = font_badge = ImageFont.load_default()

    draw.text((16, 12), title, fill=(240, 242, 248), font=font_title)

    BADGE_COLORS = {
        "living": ((22, 163, 74), (255, 255, 255), "LIVING"),
        "museum": ((75, 85, 99), (255, 255, 255), "MUSEUM"),
        "sanger": ((37, 99, 235), (255, 255, 255), "SANGER"),
    }

    for idx, ring in enumerate(rings):
        r_i = idx // cols
        c_i = idx % cols
        x0 = pad + c_i * cell_w
        y0 = header_h + r_i * cell_h

        # Card background
        draw.rounded_rectangle([x0, y0, x0 + cell_w - pad, y0 + cell_h - 6], radius=8, fill=(38, 41, 56))
        ix = x0 + (cell_w - pad - img_sz) // 2
        iy = y0 + 8

        entry = entries.get(ring)
        if entry and entry.get("image_url"):
            im, _ = fetch_image_cached(entry["image_url"])
            if im is not None:
                if use_crop_box and entry.get("crop_box"):
                    tile = crop_pil_by_norm_box(im, entry["crop_box"], img_sz)
                else:
                    tile = cover_crop_pil(im, img_sz)
                canvas.paste(tile, (ix, iy))
                # Source / photo_type badge
                ptype = entry.get("photo_type") or classify_photo_type(entry)
                bg, fg, lbl = BADGE_COLORS.get(ptype, ((100, 100, 100), (255, 255, 255), ptype.upper()))
                bx1, by1 = ix + img_sz - 58, iy + img_sz - 20
                draw.rounded_rectangle([bx1, by1, ix + img_sz - 4, iy + img_sz - 4], radius=4, fill=bg)
                draw.text((bx1 + 6, by1 + 2), lbl, fill=fg, font=font_badge)
                # Index number top-left
                draw.rounded_rectangle([ix + 4, iy + 4, ix + 28, iy + 20], radius=3, fill=(0, 0, 0))
                draw.text((ix + 8, iy + 5), f"{idx+1:02d}", fill=(255, 255, 255), font=font_badge)
            else:
                draw.rectangle([ix, iy, ix + img_sz, iy + img_sz], fill=(60, 40, 48))
                draw.text((ix + 58, iy + 100), "LOAD ERR", fill=(255, 160, 160), font=font_ring)
        else:
            draw.rectangle([ix, iy, ix + img_sz, iy + img_sz], fill=(48, 50, 68))
            draw.text((ix + 65, iy + 96), "No photo", fill=(150, 155, 175), font=font_ring)
            draw.rounded_rectangle([ix + 4, iy + 4, ix + 28, iy + 20], radius=3, fill=(0, 0, 0))
            draw.text((ix + 8, iy + 5), f"{idx+1:02d}", fill=(255, 255, 255), font=font_badge)

        # Ring name & species label
        ty = iy + img_sz + 5
        draw.text((ix + 2, ty), ring[:24], fill=(245, 247, 252), font=font_ring)
        if entry:
            sp = f"{entry.get('scientific_name') or ''} {entry.get('subspecies') or ''}".strip()
            draw.text((ix + 2, ty + 18), sp[:30], fill=(185, 192, 212), font=font_sub)
            src_short = entry.get("source") or ""
            q = entry.get("_score")
            sub2 = f"{src_short[:18]}" + (f" · q={q:.2f}" if isinstance(q, (int, float)) else "")
            draw.text((ix + 2, ty + 33), sub2[:32], fill=(135, 145, 168), font=font_sub)
        else:
            draw.text((ix + 2, ty + 18), "0 photos in dataset", fill=(135, 145, 168), font=font_sub)

    canvas.save(out_path, format="JPEG", quality=90)
    print(f"[SAVED] {out_path} ({canvas.size[0]}x{canvas.size[1]}, {out_path.stat().st_size/1024:.1f} KB)")


# ---------------------------------------------------------------------------
# Strict JSON check
# ---------------------------------------------------------------------------
def check_no_nan(obj: Any, path: str = "root") -> None:
    if isinstance(obj, float):
        if math.isnan(obj) or math.isinf(obj):
            raise AssertionError(f"NaN/Inf at {path}")
    elif isinstance(obj, dict):
        for k, v in obj.items():
            check_no_nan(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            check_no_nan(v, f"{path}[{i}]")


# ---------------------------------------------------------------------------
# Main pipeline
# ---------------------------------------------------------------------------
def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--overrides", type=Path, default=Path(__file__).with_name("mimicry_visual_audit_overrides.json"),
        help="Manually verified cover choices and crop adjustments",
    )
    args = parser.parse_args()

    WORK_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    t0 = time.perf_counter()
    print("[1/5] Loading all 6 Wings Atlas JSON datasets...")
    all_recs = load_all_records()
    all_rings, ring_candidates = collect_ring_candidates(all_recs)
    named_rings = [r for r in all_rings if r != "Sex-dependent"]
    print(f"      Loaded {len(all_recs)} total records across {len(all_rings)} non-Unknown rings ({len(named_rings)} named + Sex-dependent).")

    detectors = ButterflyDetectors(threads=4)
    before_defaults = build_before_defaults(all_recs)

    # Plan which URLs to fetch:
    # - For EVERY (ring, sp, ssp) pair:
    #   * Pick its highest available tier (living > museum > sanger).
    #   * If it is a candidate for the ring's TOP tier (especially living butterflies for cover card selection),
    #     evaluate up to 4 candidates for the top 4 species per ring (up to 16 candidates/ring) so we pick the
    #     crispest, largest, best-framed living butterfly as the cover card!
    #   * For other non-top species pairs in large rings, evaluate 2 candidates (or 1 for Sanger with wing_boxes_v6).
    print("[2/5] Selecting candidate photos to fetch & score...")
    pair_eval_plan: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    urls_to_fetch: dict[str, dict[str, Any]] = {}  # canonical_url -> sample rec

    for ring in all_rings:
        pairs = ring_candidates.get(ring, {})
        if not pairs:
            continue
        # Determine best tier available in this ring
        ring_best_tier = min(
            min(TIER_RANK[c["_photo_type"]] for c in clist)
            for clist in pairs.values()
        )
        # Sort pairs by (best_tier, -count_in_best_tier, sp, ssp) so richest living species are evaluated deeply
        def pair_sort_key(kv):
            (sp, ssp), clist = kv
            bt = min(TIER_RANK[c["_photo_type"]] for c in clist)
            cnt_bt = sum(1 for c in clist if TIER_RANK[c["_photo_type"]] == bt)
            return (bt, -cnt_bt, sp, ssp)

        sorted_pairs = sorted(pairs.items(), key=pair_sort_key)
        top_tier_species_seen = set()

        for (sp, ssp), clist in sorted_pairs:
            # Sort candidates within this (ring, sp, ssp): living > museum > sanger; direct > rescue; prefer MCZ/ETHZ over BOLD on museum
            def cand_key(c):
                u = canonical_image_url(c.get("image_url") or "").lower()
                # Museum host preference: MCZ / ETHZ / YPM / Symbiota > BOLD > AK
                host_pref = 0
                if c["_photo_type"] == "museum":
                    if "iiif.mcz" in u or "nahima.ethz" in u or "yale.edu" in u:
                        host_pref = 0
                    elif "boldsystems" in u:
                        host_pref = 2
                    elif "aucklandmuseum" in u:
                        host_pref = 3
                    else:
                        host_pref = 1
                elif c["_photo_type"] == "sanger":
                    rid = str(c.get("id") or "")
                    host_pref = 0 if (f"{rid}d" in detectors.wb_v6) else 1
                return (
                    TIER_RANK[c["_photo_type"]],
                    0 if c["_match_basis"] == "direct" else 1,
                    host_pref,
                    str(c.get("id") or ""),
                )

            ordered = deduplicate_urls(sorted(clist, key=cand_key))
            best_t = TIER_RANK[ordered[0]["_photo_type"]]
            # Restrict candidates to the best tier available for this (ring, sp, ssp) (plus fallback to next tier if needed)
            same_tier = [c for c in ordered if TIER_RANK[c["_photo_type"]] == best_t]
            next_tier = [c for c in ordered if TIER_RANK[c["_photo_type"]] > best_t]

            # Decide how many candidates to evaluate for this pair
            is_cover_contender = (best_t == ring_best_tier and len(top_tier_species_seen) < 5)
            if best_t == ring_best_tier:
                top_tier_species_seen.add(sp)

            if is_cover_contender:
                # Deep pool for cover-card contenders: sample spread across the list to avoid near-duplicate burst shots
                n_take = min(5, len(same_tier))
                if len(same_tier) > n_take:
                    idxs = np.linspace(0, len(same_tier) - 1, n_take, dtype=int).tolist()
                    chosen = [same_tier[i] for i in idxs]
                else:
                    chosen = list(same_tier)
                if len(chosen) < 3 and next_tier:
                    chosen.extend(next_tier[:1])
            else:
                if best_t == 2:  # sanger
                    chosen = same_tier[:1]
                else:
                    chosen = same_tier[:2]
                    if len(chosen) < 2 and next_tier:
                        chosen.extend(next_tier[:1])

            pair_eval_plan[(ring, sp, ssp)] = chosen
            for c in chosen:
                cu = canonical_image_url(c["image_url"])
                if cu not in urls_to_fetch:
                    urls_to_fetch[cu] = c

    # Also ensure every BEFORE default cover URL is fetched so before_44_rings.jpg renders cleanly
    for ring, rec in before_defaults.items():
        if rec and rec.get("image_url"):
            cu = canonical_image_url(rec["image_url"])
            if cu not in urls_to_fetch:
                urls_to_fetch[cu] = rec

    print(f"      Planned {len(pair_eval_plan)} unique (ring, sp, ssp) pairs, {len(urls_to_fetch)} unique candidate URLs to fetch/cache.")

    # Step 2b: Polite parallel fetch into local cache
    print(f"[3/5] Fetching & caching {len(urls_to_fetch)} images politely (<= {1/MIN_REQ_INTERVAL:.1f} req/s)...")
    ok_fetch = 0
    err_fetch = 0
    t_f0 = time.perf_counter()
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
        futs = {ex.submit(fetch_image_cached, cu): cu for cu in urls_to_fetch.keys()}
        done_n = 0
        for fut in as_completed(futs):
            done_n += 1
            im, meta = fut.result()
            if im is not None:
                ok_fetch += 1
            else:
                err_fetch += 1
            if done_n % 100 == 0 or done_n == len(urls_to_fetch):
                dt = time.perf_counter() - t_f0
                print(f"      fetch progress: {done_n}/{len(urls_to_fetch)} (ok={ok_fetch}, err={err_fetch}, {dt:.1f}s)")

    # Step 3: Run ONNX detection & quality scoring on every unique fetched URL
    print("[4/5] Running CPU ONNX detectors (wing_seg_s2 + v6b + museum_layout_det + wing_boxes_v6)...")
    url_results: dict[str, dict[str, Any]] = {}
    t_d0 = time.perf_counter()
    det_done = 0
    for cu, sample_rec in urls_to_fetch.items():
        det_done += 1
        im, meta = fetch_image_cached(cu)
        if im is None:
            url_results[cu] = {"ok": False, "err": meta.get("err", "fetch_fail")}
            continue
        W, H = im.size
        ptype = sample_rec.get("_photo_type") or classify_photo_type(sample_rec)
        rid = str(sample_rec.get("id") or "")
        det = detectors.detect(im, ptype, rec_id=rid)
        if det.get("ok"):
            crop_box, crop_info = compute_square_crop(W, H, det["tight_box"], pad_mult=det["pad_mult"])
            q = score_candidate(im, det, crop_info, ptype)
        else:
            # Safe centered square fallback (marked low score so any detected photo beats it)
            crop_box, crop_info = compute_square_crop(W, H, [0.1, 0.1, 0.9, 0.9], pad_mult=1.0)
            q = 0.05
        url_results[cu] = {
            "ok": True,
            "det_ok": bool(det.get("ok")),
            "w": W,
            "h": H,
            "crop_box": crop_box,
            "tight_box": [round(v, 4) for v in det.get("tight_box", [0.1, 0.1, 0.9, 0.9])],
            "conf": round(float(det.get("conf", 0.0)), 4),
            "method": det.get("method") or det.get("reason", "fallback"),
            "consensus": bool(det.get("consensus", False)),
            "crop_info": crop_info,
            "score": q,
            "photo_type": ptype,
        }
        if det_done % 150 == 0 or det_done == len(urls_to_fetch):
            print(f"      detect progress: {det_done}/{len(urls_to_fetch)} ({time.perf_counter()-t_d0:.1f}s)")

    # Optional manual overrides (from visual audit)
    overrides = json.loads(args.overrides.read_text())
    heliconiini = overrides.pop(SELECTION_KEY)
    print(f"      Loaded overrides from {args.overrides} for {len(overrides)} ring(s).")

    # Step 4: Assemble ring -> representatives[] sorted Living-First & Quality-First!
    print("[5/5] Assembling mimicry_representatives.json & rendering before/after contact sheets...")
    out_rings: dict[str, list[dict[str, Any]]] = {}
    debug_info: dict[str, Any] = {}
    after_defaults: dict[str, dict[str, Any] | None] = {}

    for ring in all_rings:
        pairs = ring_candidates.get(ring, {})
        reps_scored = []
        ring_debug_cands = []

        for (sp, ssp) in pairs.keys():
            chosen = pair_eval_plan.get((ring, sp, ssp), [])
            best_c = None
            best_res = None
            best_key = None

            for c in chosen:
                cu = canonical_image_url(c["image_url"])
                res = url_results.get(cu)
                if not res or not res.get("ok"):
                    continue
                ptype = c["_photo_type"]
                # Rank: detected > undetected; Tier 1 living > Tier 2 museum > Tier 3 sanger; higher quality score
                det_rank = 0 if res["det_ok"] else 1
                key = (
                    TIER_RANK[ptype],
                    det_rank,
                    -res["score"],
                )
                ring_debug_cands.append({
                    "sp": sp,
                    "ssp": ssp,
                    "id": str(c.get("id") or ""),
                    "source": c.get("source"),
                    "photo_type": ptype,
                    "match_basis": c["_match_basis"],
                    "image_url": cu,
                    "score": res["score"],
                    "conf": res["conf"],
                    "method": res["method"],
                    "det_ok": res["det_ok"],
                    "crop_box": res["crop_box"],
                    "crop_info": res["crop_info"],
                    "w": res["w"],
                    "h": res["h"],
                })
                if best_key is None or key < best_key:
                    best_key = key
                    best_c = c
                    best_res = res

            if best_c is not None and best_res is not None:
                cu = canonical_image_url(best_c["image_url"])
                rep_obj = {
                    "scientific_name": sp,
                    "subspecies": ssp,
                    "photo_type": best_c["_photo_type"],
                    "image_url": cu,
                    "source": best_c.get("source") or "",
                    "id": str(best_c.get("id") or ""),
                    "img_w": int(best_res["w"]),
                    "img_h": int(best_res["h"]),
                    "crop_box": best_res["crop_box"],
                }
                if best_c["_match_basis"] != "direct":
                    rep_obj["match_basis"] = best_c["_match_basis"]
                reps_scored.append((best_key, best_res["score"], rep_obj))

        # Sort representatives within the ring:
        # 1) Tier: living (0) > museum (1) > sanger (2)
        # 2) Detected (0) > fallback (1)
        # 3) Quality score descending (best crisp living butterfly is ALWAYS index 0!)
        # 4) Alphabetical tiebreak
        reps_scored.sort(key=lambda t: (t[0][0], t[0][1], -t[1], t[2]["scientific_name"], t[2]["subspecies"]))

        # Apply manual override if provided (e.g. swapping a ring's cover to a verified alternate candidate or tweaking crop_box)
        ring_reps = [t[2] for t in reps_scored]
        top_score = reps_scored[0][1] if reps_scored else None
        if ring in overrides:
            ov = overrides[ring]
            if "image_url" in ov and "crop_box" in ov:
                new_rep = {
                    "scientific_name": ov["scientific_name"],
                    "subspecies": ov.get("subspecies", ""),
                    "photo_type": ov["photo_type"],
                    "image_url": ov["image_url"],
                    "source": ov.get("source", ""),
                    "id": str(ov.get("prefer_id") or ov.get("id") or ""),
                    "img_w": int(ov["img_w"]),
                    "img_h": int(ov["img_h"]),
                    "crop_box": ov["crop_box"],
                }
                if ov.get("match_basis"):
                    new_rep["match_basis"] = ov["match_basis"]
                ring_reps = [
                    r for r in ring_reps
                    if not (r["scientific_name"] == new_rep["scientific_name"] and r["subspecies"] == new_rep["subspecies"])
                ]
                ring_reps.insert(0, new_rep)
                top_score = ov.get("score", top_score)
            elif "prefer_id" in ov:
                pid = str(ov["prefer_id"])
                hit = next((x for x in ring_debug_cands if x["id"] == pid), None)
                if hit:
                    new_rep = {
                        "scientific_name": hit["sp"],
                        "subspecies": hit["ssp"],
                        "photo_type": hit["photo_type"],
                        "image_url": hit["image_url"],
                        "source": hit["source"] or "",
                        "id": hit["id"],
                        "img_w": int(hit["w"]),
                        "img_h": int(hit["h"]),
                        "crop_box": ov.get("crop_box", hit["crop_box"]),
                    }
                    if hit["match_basis"] != "direct":
                        new_rep["match_basis"] = hit["match_basis"]
                    ring_reps = [
                        r for r in ring_reps
                        if not (r["scientific_name"] == new_rep["scientific_name"] and r["subspecies"] == new_rep["subspecies"])
                    ]
                    ring_reps.insert(0, new_rep)
                    top_score = hit["score"]
            elif "crop_box" in ov and ring_reps:
                ring_reps[0]["crop_box"] = ov["crop_box"]

        out_rings[ring] = ring_reps
        if ring_reps:
            top = dict(ring_reps[0])
            top["_score"] = top_score
            after_defaults[ring] = top
        else:
            after_defaults[ring] = None

        ring_debug_cands.sort(key=lambda x: (TIER_RANK[x["photo_type"]], 0 if x["det_ok"] else 1, -x["score"]))
        debug_info[ring] = {
            "total_reps": len(ring_reps),
            "default_cover": ring_reps[0] if ring_reps else None,
            "top_candidates": ring_debug_cands[:12],
        }

    # Build final compact JSON payload
    manifest = json.loads((DATA_DIR / "data_manifest.json").read_text())
    ring_tribes = manifest["ring_tribes"]
    out_rings = add_heliconiini(out_rings, heliconiini, ring_tribes)
    write_plates(heliconiini)
    payload = {
        "schema_version": 1,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "crop_box_format": "[x, y, w, h] normalized 0..1 square in pixel coordinates",
        "ring_tribes": ring_tribes,
        "rings": out_rings,
        "ring_counts": manifest["ring_counts"],
    }
    check_no_nan(payload)
    out_json = WORK_DIR / "mimicry_representatives.json"
    out_json.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False, allow_nan=False))
    size_kb = out_json.stat().st_size / 1024.0
    print(f"[SAVED] {out_json} ({size_kb:.1f} KB, {len(out_rings)} rings, {sum(len(v) for v in out_rings.values())} total reps)")

    debug_json = WORK_DIR / "candidates_debug.json"
    debug_json.write_text(json.dumps(debug_info, indent=2, ensure_ascii=False, allow_nan=False))

    # Render contact sheets for all 44 named rings + Sex-dependent (45 tiles on a 9x5 grid)
    # Put the 44 named rings first in alphabetical order, then Sex-dependent as tile 45
    sheet_rings = named_rings + (["Sex-dependent"] if "Sex-dependent" in all_rings else [])

    # Stats summary
    before_types = Counter(
        classify_photo_type(before_defaults[r]) if before_defaults.get(r) else "none"
        for r in named_rings
    )
    after_types = Counter(
        after_defaults[r]["photo_type"] if after_defaults.get(r) else "none"
        for r in named_rings
    )
    print(f"\n=== 44 NAMED RINGS COVER BREAKDOWN ===")
    print(f"  BEFORE (Sanger-first, uncropped): {dict(before_types)}")
    print(f"  AFTER  (Living-first, bbox-crop): {dict(after_types)}")
    if "Sex-dependent" in after_defaults and after_defaults["Sex-dependent"]:
        print(f"  + Sex-dependent: {after_defaults['Sex-dependent']['photo_type']} ({after_defaults['Sex-dependent']['scientific_name']})")

    render_contact_sheet(
        sheet_rings,
        before_defaults,
        WORK_DIR / "before_44_rings.jpg",
        f"BEFORE (Current Wings Atlas: Sanger-first, uncropped) — 44 named rings + Sex-dependent | Living:{before_types['living']} Museum:{before_types['museum']} Sanger:{before_types['sanger']} Empty:{before_types['none']}",
        use_crop_box=False,
    )
    render_contact_sheet(
        sheet_rings,
        after_defaults,
        WORK_DIR / "after_44_rings.jpg",
        f"AFTER (Living-first + Tight Bbox Crop) — 44 named rings + Sex-dependent | Living:{after_types['living']} Museum:{after_types['museum']} Sanger:{after_types['sanger']} Empty:{after_types['none']}",
        use_crop_box=True,
    )
    print(f"\n[DONE] Total elapsed: {time.perf_counter()-t0:.1f}s")


if __name__ == "__main__":
    main()
