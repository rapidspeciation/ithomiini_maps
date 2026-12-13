# Ithomiini Distribution Maps

Interactive mapping tool for Ithomiini butterfly research. Visualize specimen distributions, sequencing status, and mimicry patterns across South America.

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
- **Search Filter**: Find mimicry rings by name
- **Record Counts**: See how many specimens per ring

### 🔬 Filter System
- **Taxonomic Cascade**: Family → Tribe → Genus → Species → Subspecies
- **Multi-Select Filters**: Select multiple species/subspecies at once (fuzzy search)
- **Sequencing Status**: Filter Sanger specimens by Sequenced, Manifest only, Tissue only or Unverified. Other sources retain their record types.
- **Mimicry Rings**: 44 unique mimicry patterns from Dore et al. (2022)
- **Mimicry Ring Propagation**: Automatically applied to Sanger and GBIF records based on species/subspecies matching
- **Date Range Filter**: Filter by collection/preservation date
- **CAMID Search**: Instant lookup by specimen ID
- **Records without a CAM ID**: specimens the collection sheet lists as "NOT GIVEN" or blank get a synthetic, unique key `NOID-SANGER-<hash>` (from the row's own sheet values, see `scripts/process_data.py`). The app shows them as "No ID"; the key stays in exports and tooltips. Real CAM IDs are never changed; a CAM ID on more than one sheet row is kept on each row and listed as a warning when the data is built.
- **Data Source**: Filter by Dore, Sanger Institute, or GBIF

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
1. **Dore et al. (2022)**: 28,927 published occurrence records with mimicry data
2. **Sanger Institute**: Collection records and photos, with sequencing evidence from a ToLQC snapshot
3. **GBIF**: External occurrence enrichment (includes iNaturalist data)

### 🌍 Species Distribution Models
- **148 species** modelled using MaxEnt + Random Forest + XGBoost ensemble
- **Tiered approach**: Algorithm selection based on sample size (MaxEnt-only for rare species, full ensemble for well-sampled species)
- **Interactive visualization**: Toggle predicted distributions on the map with suitability heatmaps, response curves, and confidence ratings
- **Full methodology**: See [`sdm/SDM_METHODS.md`](sdm/SDM_METHODS.md) for detailed pipeline documentation

## Tech Stack

- **Frontend**: Vue 3 (Composition API) + Vite
- **Mapping**: MapLibre GL JS
- **State Management**: Pinia
- **Data Processing**: Python (Pandas)
- **SDM Pipeline**: Python (elapid, scikit-learn, XGBoost, rasterio)
- **Hosting**: GitHub Pages
- **CI/CD**: GitHub Actions

## Local Development

### Prerequisites
- Node.js 18+
- Python 3.9+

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
# Install Python dependencies
pip install -r scripts/requirements.txt

# Download GBIF data (run this first if you need GBIF records)
cd scripts
python gbif_download.py

# Run data processing pipeline
# (Requires Dore_Ithomiini_records.xlsx in scripts/ folder)
python process_data.py
```

### GBIF Data Download

The `gbif_download.py` script downloads ALL Ithomiini occurrences from GBIF:
- Properly parses species names (removes author citations)
- Extracts subspecies from `infraspecificEpithet` field
- Filters out BOLD sequence IDs and invalid entries
- Includes `basisOfRecord` for quality filtering (Research Grade equivalent)
- Downloads images where available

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
│   ├── map_points.json     # Processed occurrence data
│   └── gbif_occurrences.json  # Downloaded GBIF data (generated)
├── scripts/
│   ├── gbif_download.py    # Download all GBIF Ithomiini records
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

### Mimicry evidence

When the male and female patterns differ and the sex is unknown, select **Sex-dependent** to see these observations separately. Neither individual ring filter includes them. The record shows both possibilities. An unknown alternative means that the reference did not establish a single ring for that sex. Doré grid records retain their own patterns. For other sources, conflicting assignments for the same taxon and sex are left unknown.

Seven named *Greta* subspecies have exact matches under Doré’s *Genus2*. The original reference label remains in `mimicry_source_taxon`. The pipeline also checks reviewed names after spelling and synonym corrections. See `scripts/curation/config.py` and `scripts/process_data.py` for the accepted names and source checks.

### Sequencing tracker

[Open the tracker](https://rapidspeciation.github.io/ithomiini_maps/?view=sequencing) or choose **Tracker** beside **Sanger sequencing** in the sidebar (Menu on a phone). The tracker counts all Sanger specimens in Maps. Select a count to open its records, or search confirmed specimens by species, CAM ID or ToLID. On a different source, selecting a Sanger status clears the other filters so a Doré-only pattern cannot hide every result. **No confirmed sequencing** combines the three groups without a verified run.

The manifest comparison counts distinct labels across taxa. The *Mechanitis* summary compares public positive-yield labels with collection ToLIDs in five species reports. It shows only public run identifiers and keeps aliases separate. Missing matches can overlap the manifest gaps. Neither figure is a count of additional mapped specimens.

### Sanger sequencing evidence

**Sequenced** means a Sanger ToLQC run reports positive yield for the collection row’s exact ToLID and species. The specimen links to the species or platform report via `sequencing_url`. Look up `sequencing_tolid` in that report. Positive yield does not establish that a run passed quality control or that a genome was assembled.

**Manifest only** and **Tissue only** record the strongest available evidence when sequencing is unverified. **Unverified** means none of these sources provided a match. A missing report cannot establish that a specimen was never sequenced. The sheet’s rack field is not used.

The pipeline reads `scripts/sequencing_evidence.json` offline. To refresh it, run `python scripts/refresh_sequencing_evidence.py REVIEW_DIR Collection_data.csv NEW_CACHE_DIR` with the Meier review files (`keycheck.json`, `manifest-review.csv`, `meier-runs.json`, `tolqc-mechanitis.csv`) and a fresh cache directory. The script checks the unmatched manifest subset against the reference lists, then combines platform reports with positive yields from individual Meier insect reports. The same command writes aggregate counts and public *Mechanitis* labels to `src/data/sequencingCoverage.json`. Keep raw inputs and the cache outside the published directory. The public evidence file includes only ToLIDs with public yield reports. Other manifest evidence comes from collection tube references or previously mapped specimen IDs. For a full local refresh set `SANGER_KEYCHECK` to the corresponding private `keycheck.json` path so new records without tube references can also match the complete manifest.

## Taxonomic Curation

All occurrence records pass through an automated taxonomic curation pipeline (`scripts/curation/`) that validates and corrects scientific names. Each curated record includes a `curation_basis` field indicating how the name was resolved:

| `curation_basis` | Meaning |
|---|---|
| **GBIF** | Exact match in the GBIF backbone taxonomy (cached) |
| **GBIF Synonym** | Name recognized as a synonym and resolved to its accepted name via GBIF |
| **GBIF API** | Resolved via a live query to the GBIF species match API (when not in cache) |
| **Ref. Taxonomy** | Verified against a compiled reference taxonomy (Butterflies of America / nymphalidae.net) |
| **Literature** | Corrected or verified based on specialist literature review |
| **Typo Detection** | Subspecies spelling auto-corrected (edit-distance detection confirmed by known subspecies list) |
| *(empty)* | Name could not be resolved (not found, API error, or higher-rank match only) |

Additional output fields:

- `curation_status` — outcome of the curation process (e.g. `verified`, `synonym_resolved`, `not_found`)
- `curated_name` — the final recommended scientific name after all corrections
- `scientific_name_original` — preserved when the name was changed by synonym resolution

## Credits

- **Project Lead**: Dr. Joana Meier (Wellcome Sanger Institute)
- **Development**: Franz Chandi
- **Data Sources**: 
  - Dore et al. (2022) - Published occurrence data
  - Sanger Institute - Sequencing data
  - GBIF - Global biodiversity data

## License

MIT License - See LICENSE file for details
