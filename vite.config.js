import { cpSync, existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { writeShell } from './scripts/pwa_shell.mjs'

function sourceRevision() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA
  try {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    try {
      execFileSync('git', ['diff', '--quiet', 'HEAD'], { stdio: 'ignore' })
      return revision
    } catch {
      return `${revision}-dirty`
    }
  } catch {
    return 'unknown'
  }
}

// Compact record files, offline packs, basemaps and their manifests (scripts/build_compact_data.py), laid over public/.
// Without them, or with SKIP_COMPACT_DATA=1, the site uses the plain JSON files of public/data.
const COMPACT_DIR = path.resolve(__dirname, '.cache/compact_data')
const hasCompactData = () => process.env.SKIP_COMPACT_DATA !== '1' && existsSync(path.join(COMPACT_DIR, 'data/data_manifest.json'))

function serveCompactData({ base }) {
  return (request, response, next) => {
    const url = decodeURIComponent(request.url.split('?')[0])
    if (!url.startsWith(base) || !hasCompactData()) return next()
    const file = path.join(COMPACT_DIR, url.slice(base.length))
    if (!file.startsWith(COMPACT_DIR + path.sep) || path.basename(file).startsWith('.') ||
      !statSync(file, { throwIfNoEntry: false })?.isFile()) return next()
    // Raw gzip bytes without Content-Encoding, as GitHub Pages sends them.
    response.setHeader('Content-Type', file.endsWith('.json') ? 'application/json' : 'application/octet-stream')
    response.setHeader('Cache-Control', 'no-cache')
    response.end(readFileSync(file))
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue(), tailwindcss(), {
    name: 'atlas-compact-data',
    apply: 'serve',
    configureServer(server) {
      // Vite strips the base only after plugin middleware, so serveCompactData does it.
      server.middlewares.use(serveCompactData(server.config))
    },
  }, {
    name: 'atlas-public-assets',
    apply: 'build',
    writeBundle({ dir }) {
      const privateFiles = new Set([
        'map_points.json', 'map_points_curated.json', 'full_dataset.json',
        'gbif_occurrences.json', 'gbif_taxon_keys.json', 'gbif_taxonomy_cache.json',
        'sanger_taxonomy.csv', 'host_plant_occurrences.json',
        'map_points_gbif_other.json', 'map_points_gbif_unam.json', 'map_points_inaturalist.json',
      ])
      const publicDir = path.resolve(__dirname, 'public')
      const compact = hasCompactData()
      // Curation logs nothing reads, and the record chunks the compact files replace. map_points_sanger.json and
      // map_points_dore.json stay: the lab app reads them from the site.
      const replaced = file => {
        const name = path.relative(publicDir, file).split(path.sep).join('/')
        return name === 'data/taxonomic_corrections_applied.json' || name === 'data/taxonomic_curation_report.json' ||
          (compact && /^data\/occurrences\/[^/]+\.json$/.test(name))
      }
      cpSync(publicDir, dir, {
        recursive: true,
        filter: file => !privateFiles.has(path.basename(file)) && !replaced(file),
      })
      if (compact) {
        cpSync(COMPACT_DIR, dir, { recursive: true, filter: file => !path.basename(file).startsWith('.') })
      }
    },
  }, {
    name: 'atlas-sw-manifest',
    apply: 'build',
    // After atlas-public-assets: the service worker lists and hashes the finished folder.
    writeBundle: {
      order: 'post',
      sequential: true,
      handler({ dir }) {
        const { build, assets } = writeShell(dir)
        this.info(`service worker ${build}: ${assets.length} files in the offline shell`)
      },
    },
  }],

  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  
  // GitHub Pages deployment - repository name as base path
  // Change this if your repo name is different
  base: '/ithomiini_maps/',
  
  // Build optimization
  build: {
    copyPublicDir: false,
    // Generate source maps for debugging
    sourcemap: false,
    
    // Chunk size warnings
    chunkSizeWarningLimit: 1000,
    
    // Rollup options
    rollupOptions: {
      output: {
        // Manual chunk splitting for better caching
        manualChunks: {
          'maplibre': ['maplibre-gl'],
          'vue-vendor': ['vue', 'pinia'],
        }
      }
    }
  },
  
  // Define global constants (for citation versioning)
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __COMMIT_HASH__: JSON.stringify(sourceRevision()),
  },
  
  // Dev server options
  server: {
    port: 5173,
    open: true,
    watch: {
      ignored: ['**/.omx/**'],
    },
  }
})
