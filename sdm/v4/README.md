# Wings Atlas SDM v4 Production Pipeline (Active)

Self-contained implementation of the frozen **v4 Balanced Random Forest** species distribution modelling recipe used to generate the live Wings Atlas suitability rasters (`public/data/sdm/`) and Paper 1 results.

## Frozen Recipe (`frozen_v4_recipe.json`)

- **SHA-256:** `7b1c5d6ea387d75fec9a2bb07b5e1e3c98b6fd6890782135a7bf14a05ea3b29c`
- **Learner:** Valavi-style down-sampled Balanced Random Forest (`BalancedDownsampledRFWithOOB`, 500 trees, `max_depth=12`, `min_samples_leaf=max(2, n_pres // 25)`, `max_features='sqrt'`, equal presence/background bootstrap per tree with `cos(lat)` background weighting, exact out-of-bag 10th-percentile presence cutoff).
- **Predictors (11, CMIP6-projectable):** 9 CHELSA v2.1 bioclimatic variables (`BIO1, BIO2, BIO4, BIO5, BIO6, BIO12, BIO13, BIO14, BIO15`), WorldClim 30-arcsec elevation, and native 1-km Terrain Ruggedness Index (`TRI`). Retired `MODCF_meanannual.tif` (cloud cover) is not required (verified `0 / 79,976` presences and `0 / 2,340,000` Neotropical grid centers uniquely excluded).
- **Occurrence QC & Thinning:** Meier Group (`Sanger Institute`) + 2 GBIF layers (`iNaturalist` and `GBIF (Museums & other)`); Doré workbook excluded from training; reads prep-curated canonical names directly from disk (with UNAM specimen thinning priority detected via `institution_code` in `UNAM_INSTITUTION_CODES` rather than a separate shard); drops known uncertainty `> 10 km` while keeping missing uncertainty; 1-km greedy geodesic Haversine thinning; minimum 10 thinned locations across ≥ 3 EPSG:6933 spatial blocks.
- **Spatial Block Cross-Validation:** 3–5 folds (20% of range diagonal rounded to 10 km, clamped to 50–400 km) × 3 seeds (`11, 22, 33`) inside a 3° buffered convex hull (`B0_uniform`, up to 10,000 `cos(lat)`-weighted background cells).
- **Export:** 0.05° (`1800 × 1300`, `EPSG:4326`, bounds `[-120, -40, -30, 25]`) evaluated on 6×6 land-only block means (`n_land >= 1`), split by the 3° hull into `<species>_ensemble_core.tif` and `<species>_ensemble_extension.tif` (`uint8`, `0..254`, `nodata=255`, `256×256` tiled DEFLATE predictor 2). Live models cover `332` species across Ithomiini (`237`), Heliconiini *s.l.* (`71`: `64` Heliconiini *s.s.* + `7` Argynnini), and Haeterini (`24`), spanning the Neotropical grid up to `25° N` (temperate-extending species reflect their Neotropical range only).

## Pipeline Steps

```bash
# 1. Normalize names, screen land occurrences, thin at 1 km, and assign EPSG:6933 blocks
#    (--tribes defaults to Ithomiini Heliconiini Haeterini)
python3 sdm/v4/prep_occurrences.py \
  --data-dir public/data \
  --env-dir /path/to/env_variables/cropped \
  --out-dir /tmp/sdm_v4_run \
  --tribes Ithomiini Heliconiini Haeterini

# 2. Build 0.05-deg predictor grid and per-species 1-km input bundle
python3 sdm/v4/build_bundle.py \
  --work-dir /tmp/sdm_v4_run \
  --env-dir /path/to/env_variables/cropped \
  --n-chunks 6

# 3. Fit one chunk (parallelizable across chunks with 1 thread/worker)
python3 sdm/v4/fit_v4_chunk.py \
  --bundle-dir /tmp/sdm_v4_run \
  --chunks-json /tmp/sdm_v4_run/chunks.json \
  --chunk-id chunk_01 \
  --threads 1 \
  --work-dir /tmp/sdm_v4_run/models/chunk_01 \
  --out-tar /tmp/sdm_v4_run/models/chunk_01.tar.gz

# 4. Assemble chunk outputs into public/data/sdm/
#    Copy every chunk's *_ensemble_core.tif and *_ensemble_extension.tif into
#    public/data/sdm/species/, and merge each *_metadata.json (sorted alphabetically by
#    `species`, stripping internal `cv_seeds` and `diagnostics`, serialized compactly with
#    `allow_nan=False`) into public/data/sdm/sdm_metadata.json (recording `n_species`,
#    `tribes`, `n_species_by_tribe`, and `modelling.cv_folds`).

# 5. Verify assembled sdm_metadata.json and all uint8 GeoTIFFs (Rasterio + Node geotiff.js)
python3 sdm/v4/verify_outputs.py \
  --sdm-dir public/data/sdm \
  --grid-npz /tmp/sdm_v4_run/grid05_v4.npz \
  --check-node-geotiff
```
