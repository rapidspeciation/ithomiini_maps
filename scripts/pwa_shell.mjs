// The service worker's file list and build hash, worked out from the finished dist/ folder (used by vite.config.js).
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const STARTUP_DATA = [
  'data/data_manifest.json', 'data/map_points_images.json', 'data/taxonomy_search_aliases.json',
  'data/taxonomy_synonyms.json', 'data/mimicry_representatives.json', 'data/gbif_citation.json',
  'data/goat_lepidoptera.json', 'data/host_plants/host_plant_associations.json', 'data/host_plants/host_plant_taxa.json',
  'data/host_plants/host_plant_layers_manifest.json', 'data/host_plants/area_cells/index.json', 'data/country_boundaries.json',
]

function walk(folder, prefix = '') {
  return readdirSync(folder, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap(entry => (entry.isDirectory() ? walk(path.join(folder, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]))
}

/** Relative URLs the app needs to start without a connection. */
export function shellAssets(dist, files = walk(dist)) {
  const manifest = JSON.parse(readFileSync(path.join(dist, 'data/data_manifest.json'), 'utf8'))
  const startup = Object.values(manifest.sources).find(source => source.default)
  const compact = manifest.compact_format ? [
    'data/offline_packs.json', `data/${startup.compact_path}`, `data/${manifest.lite_field_summary.path}`,
    manifest.basemaps.americas_offline.path, manifest.basemaps.world_offline.path,
    // The records of the host-plant guide. Its photos are a pack that the visitor downloads.
    `data/${manifest.host_plant_guide_pack.core.path}`,
  ] : [`data/${startup.file}`]
  const assets = [
    'index.html', 'manifest.webmanifest',
    // The mimicry photos that ship with the atlas (nine plates, 0.1 MB) work offline. Those of other sites do not.
    ...files.filter(file => /^icons\//.test(file) || /^images\/mimicry\/.+\.webp$/.test(file) ||
      /^assets\/.+\.(js|css|svg|woff2)$/.test(file)),
    ...STARTUP_DATA, ...compact,
  ]
  const missing = assets.filter(file => !existsSync(path.join(dist, file)))
  if (missing.length) throw new Error(`The offline app shell needs files that the build lacks: ${missing.join(', ')}`)
  return ['./', ...assets.map(file => `./${file}`)]
}

/** Fills in dist/sw.js and writes dist/version.json. */
export function writeShell(dist) {
  const files = walk(dist).filter(file => file !== 'version.json')
  const digest = createHash('sha256')
  for (const file of files) {
    digest.update(`${file}\0`).update(createHash('sha256').update(readFileSync(path.join(dist, file))).digest())
  }
  const build = digest.digest('hex').slice(0, 12)
  const assets = shellAssets(dist, files)
  const worker = path.join(dist, 'sw.js')
  const source = readFileSync(worker, 'utf8')
    .replace("'__CRITICAL_SHELL_ASSETS__'", () => JSON.stringify(assets, null, 2))
    .replace('__BUILD_HASH__', build)
  writeFileSync(worker, source)
  writeFileSync(path.join(dist, 'version.json'), `${JSON.stringify({ build, builtAt: new Date().toISOString() })}\n`)
  return { build, assets }
}
