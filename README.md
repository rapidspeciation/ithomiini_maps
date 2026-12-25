# Wings Atlas

Explore Neotropical Ithomiini, Heliconiini (*s.l.*, incl. Argynnini) and Haeterini alongside the full mapped Meier Group collection (Wellcome Sanger Institute / Ikiam). Meier Group loads first. Select tribes before enabling iNaturalist or GBIF (Museums & other) to limit downloads. Doré records cover Ithomiini, mimicry rings cover Ithomiini and Heliconiini, and 325 fitted distribution models cover Ithomiini, Heliconiini *s.l.* and Haeterini across the Neotropical grid up to 25° N.

## 🔗 [Live Application](https://rapidspeciation.github.io/ithomiini_maps/)

## Features

### 🗺️ Interactive Map
- **Multiple Base Layers**: Dark, Light, Satellite (Esri), Terrain, Streets
- **Clustered Points**: Efficient rendering of 30,000+ records
- **Dynamic Filtering**: Real-time map updates as filters change
- **Shareable URLs**: Filter state encoded in URL for easy sharing
- **Point Popups**: Click to view specimen details and images
- **High-Resolution Export**: Export maps at 300 DPI for publications

### 🖼️ Image Gallery
- **Full-Screen Viewer**: Browse specimen images in gallery mode
- **Zoom & Pan**: Detailed examination of wing patterns
- **Keyboard Navigation**: Arrow keys and shortcuts for quick browsing
- **Touch Support**: Pinch-to-zoom on mobile devices
- **Thumbnail Strip**: Quick preview of all images

### 🦋 Visual Mimicry Selector
- **Wing Pattern Icons**: Visual representation of mimicry rings
- **Color-Coded Display**: Distinctive colors for each ring
- **Tribe Filter**: Show all rings, those of Ithomiini or Heliconiini, or the 11 that both tribes share
- **Search Filter**: Find mimicry rings by name
- **Photo Credits**: Heliconiini photos name the photographer and license, linked to the source
- **Record Counts**: See how many specimens per ring

### 🔬 Filter System
- **Taxonomic Cascade**: Family → Tribe → Genus → Species → Subspecies
- **Multi-Select Filters**: Select multiple species/subspecies at once (fuzzy search)
- **Sequencing Status**: Filter Meier Group specimens by Sequenced, Manifest only, Tissue only (including wet-preserved material) or No tube tissue logged (kept as internal key `Unverified` in raw ExportPanel CSV/GeoJSON exports and URL links). Other sources retain their record types.
- **Mimicry Rings**: 71 rings, 33 only in Ithomiini (Doré et al. 2021, 2022), 27 only in Heliconiini (Pérochon et al. 2025) and 11 shared by both
- **Mimicry Ring Propagation**: Automatically applied to Meier Group and GBIF records based on species/subspecies matching
- **Date Range Filter**: Filter by collection/preservation date
- **CAMID Search**: Instant lookup by specimen ID
- **Records without a CAM ID**: specimens the collection sheet lists as "NOT GIVEN" or blank get a synthetic, unique key `NOID-SANGER-<hash>` (from the row's own sheet values, see `scripts/process_data.py`). The app shows them as "No ID"; the key stays in exports and tooltips. Real CAM IDs are never changed; a CAM ID on more than one sheet row is kept on each row and listed as a warning when the data is built.
- **Data Source**: Filter by Meier Group, Doré et al. (2022), iNaturalist, or GBIF (Museums & other)

### 📊 Data Table with Photos
- **Sortable Columns**: Click headers to sort by any field
- **Photo Thumbnails**: See specimen photo in each row
- **Species Photo Lookup**: If no photo for individual, shows photo from same species/subspecies
- **Photo Indicator**: Distinguishes own photo vs. reference photo from another individual
- **Pagination**: Navigate through large datasets efficiently
- **Column Visibility**: Toggle columns to customize your view

### 📥 Export & Citation
- **CSV Export**: Download filtered data as spreadsheet
- **GeoJSON Export**: Download for GIS/mapping applications
- **Map Image Export**: High-resolution PNG/JPEG for publications
- **Scientific Citation**: Auto-generated citation with version hash
- **BibTeX Format**: Ready-to-use citation for LaTeX documents
- **Reproducibility**: Version-controlled data with Git commit hash

### 📊 Data Sources
1. **Doré et al. (2022) / Willmott et al. (2021)**: 19,271 published species-level 0.25° grid-cell occurrence records ([doi:10.5281/zenodo.5777452](https://doi.org/10.5281/zenodo.5777452)) and subspecies mimicry classification ([doi:10.5281/zenodo.5777463](https://doi.org/10.5281/zenodo.5777463)), licensed under [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/). Fetched on demand at build time (excluded from git); modified from the original Zenodo archives (standardized country names, taxonomic curation, `TICIDAM` → `Ticida-M` normalization, and JSON schema conversion).
2. **Pérochon et al. (2025)**: mimicry classification of 441 Heliconiini taxa and type specimen plates by Chris Jiggins ([article](https://doi.org/10.1111/geb.70127), [doi:10.5281/zenodo.17236958](https://doi.org/10.5281/zenodo.17236958)), licensed under [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/). Modified from the original Zenodo archive (ring names in title case, genus and subspecies crosswalks, sex-dependent rings for *Heliconius nattereri*, plates cropped and resized); see `scripts/perochon_curation_decisions.json`.
3. **Meier Group collection (Wellcome Sanger Institute / Universidad Regional Amazónica Ikiam)**: Collection records and photos, with sequencing evidence from a Wellcome Sanger ToLQC snapshot.
4. **GBIF (2 layers)**: External occurrence enrichment split into **iNaturalist** (research-grade observations) and **GBIF (Museums & other)** (museum specimens and non-iNaturalist records, including UNAM CNIN; subject to record-level GBIF licenses: CC0 1.0, CC BY 4.0, CC BY-NC 4.0).

### 🌍 Species Distribution Models
- The atlas provides frozen v4 Balanced Random Forest distribution models for 325 species across Ithomiini (231), Heliconiini *s.l.* (70: 63 Heliconiini *s.s.* + 7 Argynnini), and Haeterini (24), evaluated on the Neotropical grid up to 25° N (temperate-extending species reflect their Neotropical range only).
- **Interactive visualization**: Toggle predicted distributions on the map with suitability heatmaps, response curves, and confidence ratings
- **Full methodology**: See [`sdm/v4/README.md`](sdm/v4/README.md) for detailed pipeline documentation

## Tech Stack

- **Frontend**: Vue 3 (Composition API) + Vite
- **Mapping**: MapLibre GL JS
- **State Management**: Pinia
- **Data Processing**: Python (Pandas)
- **SDM Pipeline**: Python (scikit-learn, rasterio)
- **Hosting**: GitHub Pages
- **CI/CD**: GitHub Actions

## Local Development

### Prerequisites
- Node.js 18+
- Python 3.11+

### Quick Start

```bash
# Clone the repository
git clone https://github.com/rapidspeciation/ithomiini_maps.git
cd ithomiini_maps

# Install JavaScript dependencies
npm install

# Start development server
npm run dev
```

### Full Setup (For All Features)

For enabling all features including database updates and premium map tiles, see the **[Setup Guide](SETUP.md)** which covers:

- **GitHub Personal Access Token** - Required for database update feature (with instructions for organization repos)
- **Cloudflare Worker** - Secure proxy for triggering GitHub Actions from the browser
- **Map Provider API Keys** - Optional: Stadia Maps and MapTiler for premium tile styles

### Data Processing

```bash
# From the repository root (Python 3.11+): install dependencies and the editable package
pip install -r scripts/requirements.txt
python -m pip install --no-deps -e .

# Fetch and verify public CC-BY-4.0 Doré Zenodo archives (pinned MD5 + SHA-256)
python scripts/fetch_dore_public_zenodo.py --out-dir .cache/dore_public

# Fetch and verify the public CC-BY-4.0 Pérochon Zenodo archive (Heliconiini mimicry rings)
python scripts/fetch_perochon_public_zenodo.py --out-dir .cache/perochon_public

# Build only the gitignored Doré map layer (required before local `npm run test:py`, Vite dev/build, and release checks)
python scripts/process_data.py --build-dore-layer

# Download GBIF data (run this first if you need GBIF records)
python scripts/gbif_download_api.py

# Use the pinned GSHHG 2.3.7 archive and checksum from update_data.yml
pip install geopandas
python scripts/prepare_shoreline.py /tmp/gshhg.zip
REQUIRE_GSHHS=1 REQUIRE_NONEMPTY_SOURCES=1 python scripts/process_data.py
python scripts/taxonomic_curation.py --apply
python scripts/check_release.py public
npm run build
python scripts/check_release.py dist
```

### GBIF data and refreshes

The [GBIF Download API](https://techdocs.gbif.org/en/data-use/api-downloads) supports Catalogue of Life keys on both the predicate and output. Use `--keys-only` to inspect the exact query. The default reuses the pinned download when its query matches. Use `--force` only to submit a new request with GBIF credentials. The scheduled workflow restores the pinned records from cache or downloads the existing archive by key.

Manifest version 2 lists sources and external chunks. The single Meier Group (`map_points_sanger.json`) and Doré (`map_points_dore.json`) files retain their original filenames for backward compatibility. Each GBIF chunk holds one tribe and source (`iNaturalist` or `GBIF (Museums & other)`), with at most 20 million UTF-8 bytes. Unknown external classifications stop the release. Unranked barcode clusters with only a known tribe stay at tribe level. The build excludes intermediate caches, including the combined map file.

### Compact data files

`npm run build` first runs `scripts/build_compact_data.py`, which compiles `public/data` into `.cache/compact_data/` (Python standard library only, about 20 s, instant when nothing changed). Vite lays the result over `dist/`:

- `data/occurrences/*.wbin.gz`: every record in a lossless columnar format, one file for Sanger, one for Doré and one per tribe and external source. They replace the raw `occurrences/*.json` chunks. `map_points_sanger.json` and `map_points_dore.json` still ship, because the lab app reads them.
- `data/packs/` and `data/offline_packs.json`: regional records, host-plant cells and the species summary for offline use.
- `geo/*.topojson.gz`: offline basemaps. The Andes corridor in `neotropics_relief` is a hand-drawn approximation, not elevation data.

File names carry a content hash. `scripts/wbin_codec.py` documents the format and `src/utils/wbinDecode.js` reads it in the browser. Run `npm run build:compact` before `npm run dev` to use these files in development. Without them, or with `SKIP_COMPACT_DATA=1`, the app reads the plain JSON files, and `check_release.py dist` refuses such a build.

## Deployment

### Automatic Deployment (Recommended)
Push to `main` branch triggers automatic deployment via GitHub Actions.

### Manual Deployment
1. Build the application: `npm run build`
2. Deploy `dist/` folder to GitHub Pages

### GitHub Repository Settings Required:
1. **Settings → Pages → Source**: Select "GitHub Actions"
2. **Settings → Actions → General → Workflow permissions**: "Read and write"

## Project Structure

```
ithomiini_maps/
├── .github/workflows/
│   ├── deploy.yml          # Auto-deploy to GitHub Pages
│   └── update_data.yml     # Manual data refresh
├── public/data/
│   ├── data_manifest.json  # Sources and chunk metadata
│   └── occurrences/        # GBIF records by tribe and source
├── scripts/
│   ├── gbif_download_api.py # Three-tribe GBIF download
│   ├── process_data.py     # ETL pipeline with mimicry lookup
│   └── requirements.txt    # Python dependencies
├── src/
│   ├── components/
│   │   ├── DataTable.vue       # Sortable table with photo thumbnails
│   │   ├── DateFilter.vue      # Date range filter component
│   │   ├── ExportPanel.vue     # CSV/GeoJSON export & citations
│   │   ├── FilterSelect.vue    # Multi-select with fuzzy search
│   │   ├── ImageGallery.vue    # Full-screen image viewer
│   │   ├── MapEngine.vue       # MapLibre map component
│   │   ├── MapExport.vue       # High-res map image export
│   │   ├── MimicrySelector.vue # Visual mimicry ring picker
│   │   └── Sidebar.vue         # Filter controls & view toggle
│   ├── stores/
│   │   └── data.js         # Pinia state management with photo lookup
│   ├── App.vue             # Root component with modals
│   ├── main.js             # Entry point
│   └── style.css           # Global styles
├── index.html              # HTML template
├── package.json            # Node dependencies
└── vite.config.js          # Build configuration
```

## Data Schema

Each record in `map_points.json` contains:

```json
{
  "id": "CAM12345",
  "scientific_name": "Mechanitis menophilus",
  "genus": "Mechanitis",
  "species": "menophilus",
  "subspecies": "nevadensis",
  "family": "Nymphalidae",
  "tribe": "Ithomiini",
  "lat": -0.9234,
  "lng": -77.8123,
  "mimicry_ring": "Tiger",
  "sequencing_status": "Sequenced",
  "source": "Sanger Institute",
  "country": "Ecuador",
  "image_url": "https://wsrv.nl/?url=...",
  "date": "2023-05-15"
}
```

*(Note: for backward compatibility with existing manifests and shared URLs, the internal JSON source key for the Wellcome Sanger Institute / Meier Group collection file `map_points_sanger.json` remains `"Sanger Institute"` and is displayed/exported as `"Meier Group"`.)*

### Mimicry evidence

When the male and female patterns differ and the sex is unknown, select **Sex-dependent** to see these observations separately. Neither individual ring filter includes them. The record shows both possibilities. An unknown alternative means that the reference did not establish a single ring for that sex. Doré grid records retain their own patterns. For other sources, conflicting assignments for the same taxon and sex are left unknown.

Seven named *Greta* subspecies have exact matches under Doré’s *Genus2*. The original reference label remains in `mimicry_source_taxon`. The pipeline also checks reviewed names after spelling and synonym corrections. See `scripts/curation/config.py` and `scripts/process_data.py` for the accepted names and source checks.

### Meier Group sequencing evidence

Use **Other filters → Status** in the sidebar or phone menu to choose one or more statuses. Status combines with the existing source, taxon, location and pattern filters. Include Meier Group in the selected sources to see sequencing evidence. Other sources retain their own record types.

**Sequenced** means a Sanger ToLQC run reports positive yield for the collection row’s exact ToLID and species. The specimen links to the species or platform report via `sequencing_url`. Look up `sequencing_tolid` in that report. Positive yield does not establish that a run passed quality control or that a genome was assembled.

**Manifest only** and **Tissue only** (tissue recorded in tube fields or as wet-preserved material, with no sequencing submission recorded) record the strongest available evidence when sequencing is unverified. **No tube tissue logged** (kept as internal key `Unverified` in raw ExportPanel CSV/GeoJSON exports and URL links) means none of these sources provided a match. A missing report cannot establish that a specimen was never sequenced. The sheet’s rack field is not used.

The pipeline reads `scripts/sequencing_evidence.json` offline. To refresh it, run `python scripts/refresh_sequencing_evidence.py REVIEW_DIR Collection_data.csv NEW_CACHE_DIR` with the Meier review files (`keycheck.json`, `manifest-review.csv`, `meier-runs.json`, `tolqc-mechanitis.csv`) and a fresh cache directory. The script checks the unmatched manifest subset against the reference lists, then combines platform reports with positive yields from individual Meier insect reports. Keep raw inputs and the cache outside the published directory. The public evidence file includes only ToLIDs with public yield reports. Other manifest evidence comes from collection tube references or previously mapped specimen IDs. For a full local refresh set `SANGER_KEYCHECK` to the corresponding private `keycheck.json` path so new records without tube references can also match the complete manifest.

## Taxonomic Curation

All occurrence records pass through a deterministic, 100% offline prep-time taxonomic curation pipeline (`scripts/taxonomy/` and `scripts/curation/`) backed by the self-contained versioned taxonomy tables in `data/taxonomy/` (`backbone_taxa.csv`, `synonym_map.csv`, `provisional_taxa.csv`, `retained_color_forms.csv`, built from Butterflies of America `9-III-2024` plus cited specialist taxonomic revisions; zero live GBIF Backbone API fallback calls, and zero taxonomic name-correction rules run at browser load time).

Each curated record carries citation-backed provenance fields:

| Field | Meaning |
|---|---|
| `curation_basis` | Primary taxonomic authority citation (e.g. `BoA 9-III-2024 (https://...)`, specialist revision such as `van der Heijden et al. 2025`, `Penz et al. 2014`, `Penz 2021`, `Kozak et al. 2015`, `Lamas 2004`, or `higher_rank_or_unidentified`) |
| `curation_status` | Deterministic resolution outcome (`verified`, `verified_nominotypical`, `synonym_resolved`, `spelling_corrected`, `dore_crosswalk_resolved`, `retained_color_form`, `subspecies_unresolved`, `provisional`, `not_curated`, or `not_found`) |
| `taxon_status` | Canonical taxon classification (`accepted`, `accepted_species_subspecies_unresolved`, `retained_color_form`, `undescribed_morphospecies`, `unresolved_genus_placeholder`, `hybrid`, `geographic_outlier`, `higher_rank_or_unidentified`, or `unresolved`) |
| `curated_name` | Final canonical scientific name (trinomial when a subspecies or retained color form is present, else binomial) |
| `scientific_name_original` | Original species binomial preserved when renamed by synonymy or spelling correction |
| `subspecies_original` | Original subspecies epithet preserved when corrected, dropped (monotypic nominotypical), or normalized |
| `name_correction` | Prep-time provenance object (`{ "recorded_as": "...", "reference": "..." }`) surfaced directly in UI tooltips without mutating loaded records |

## Credits

- **Project Lead**: Dr. Joana Meier (Wellcome Sanger Institute)
- **Development**: Franz Chandi
- **Data Sources**: 
  - Doré et al. (2021, 2022) - Published occurrence data and Ithomiini mimicry rings
  - Pérochon et al. (2025) - Heliconiini mimicry rings and type specimen plates (photos by Chris Jiggins)
  - Meier Group (Wellcome Sanger Institute) - Collection and sequencing data
  - GBIF - Global biodiversity data (iNaturalist and Museums & other, including UNAM CNIN)

## License

Code in this repository is licensed under the MIT License (see `LICENSE`). Third-party datasets fetched or displayed by the application retain their own licenses and are excluded from the MIT code license:
- **Doré et al. (2021, 2022) / Willmott et al. (2021)** ([doi:10.5281/zenodo.5777452](https://doi.org/10.5281/zenodo.5777452), [doi:10.5281/zenodo.5777463](https://doi.org/10.5281/zenodo.5777463)): [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) (modified: standardized country names, taxonomic curation, `TICIDAM` → `Ticida-M` normalization, and schema conversion).
- **Pérochon et al. (2025)** ([doi:10.5281/zenodo.17236958](https://doi.org/10.5281/zenodo.17236958)): [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) (modified: title-case ring names, taxonomic crosswalks, sex-dependent rings for *H. nattereri*, plates cropped and resized).
- **iNaturalist photos of Heliconiini in the mimicry selector**: CC-BY-4.0 or CC0, credited on each card.
- **GBIF occurrence downloads** (iNaturalist and Museums & other, including UNAM CNIN): record-level CC0 1.0, CC BY 4.0, and CC BY-NC 4.0 licenses per the GBIF download DOI (`public/data/gbif_citation.json`).
- **GoaT** (Genomes on a Tree) and **Wellcome Sanger ToLQC** metadata: subject to their respective open-data terms.
