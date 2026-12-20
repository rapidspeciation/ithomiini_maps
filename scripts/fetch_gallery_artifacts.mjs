// Refreshes public/data/wing_boxes_app.json (from the Database Manager API) and
// public/data/color_luts.json (from Shiny_Ikiam_Wings_Gallery main) for update_data.yml.
//
// Any file that cannot be fetched, fails schema validation, or drops below half the
// current copy's row count keeps the existing copy intact; exits 0 so data updates
// are never blocked by transient upstream hiccups.

import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const WING_BOXES_URL = 'https://ithomiini-ikiam.com/api/public/gallery/wing_boxes_app.json'
export const COLOR_LUTS_URL = 'https://raw.githubusercontent.com/rapidspeciation/Shiny_Ikiam_Wings_Gallery/main/public/data/color_luts.json'

const isProb = value => Number.isFinite(value) && value >= 0 && value <= 1
const photoKey = key => /^(CAM\d{5,7}|M\d{4,5})\S*$/i.test(key)
// 18 raw bytes encode to exactly 24 standard base64 characters with no padding needed.
const BASE64_18_RE = /^[A-Za-z0-9+/]{24}$/

const VALID_SPLIT_LAYOUTS = new Set(['lr', 'l', 'r', 'u'])

function validBoxArray(box) {
  return Array.isArray(box) && box.length === 4 && box.every(isProb) && box[0] < box[2] && box[1] < box[3]
}

function validBox(row) {
  const box = row?.box
  return validBoxArray(box)
    && (row.conf === undefined || row.conf === null || isProb(row.conf))
    && (row.seam_x === undefined || row.seam_x === null || (Number.isFinite(row.seam_x) && row.seam_x >= 0.2 && row.seam_x <= 0.8))
    && (row.layout === undefined || row.layout === null || VALID_SPLIT_LAYOUTS.has(row.layout))
    && (row.l_box === undefined || row.l_box === null || validBoxArray(row.l_box))
    && (row.r_box === undefined || row.r_box === null || validBoxArray(row.r_box))
}

function validBase6418(value) {
  if (typeof value !== 'string' || !BASE64_18_RE.test(value)) return false
  try {
    return Buffer.from(value, 'base64').length === 18
  } catch {
    return false
  }
}

function validLutEntry(raw) {
  if (typeof raw === 'string') return validBase6418(raw)
  return Array.isArray(raw) && validBase6418(raw[0])
    && (raw.length === 1 || (Number.isInteger(raw[1]) && raw[1] >= 0))
}

export function validateArtifact(name, doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { error: 'not a JSON object' }
  }
  if (name === 'wing_boxes_app.json') {
    const good = {}
    let dropped = 0
    for (const [key, rows] of Object.entries(doc)) {
      if (photoKey(key) && Array.isArray(rows) && rows.length > 0 && rows.every(validBox)) {
        good[key] = rows
      } else {
        dropped++
      }
    }
    const kept = Object.keys(good).length
    if (!kept) return { error: `no valid wing boxes (${dropped} invalid)` }
    return { doc: good, kept, dropped }
  }
  if (name === 'color_luts.json') {
    if (doc.v !== undefined && doc.v !== 1) return { error: `unsupported version ${doc.v}` }
    if (doc.enc !== undefined && doc.enc !== 'patch6x3_u8_b64') return { error: `unsupported encoding ${doc.enc}` }
    const p = doc.p
    if (!p || typeof p !== 'object' || Array.isArray(p)) return { error: 'missing p map' }
    const good = {}
    let dropped = 0
    for (const [key, raw] of Object.entries(p)) {
      if (photoKey(key) && validLutEntry(raw)) good[key] = raw
      else dropped++
    }
    const kept = Object.keys(good).length
    if (!kept) return { error: `no valid LUT entries (${dropped} invalid)` }
    return { doc: { ...doc, p: good }, kept, dropped }
  }
  return { error: `unknown artifact ${name}` }
}

function existingRowCount(name, path) {
  if (!existsSync(path)) return 0
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8'))
    const map = name === 'color_luts.json' ? doc?.p : doc
    return map && typeof map === 'object' ? Object.keys(map).length : 0
  } catch {
    return 0
  }
}

export async function fetchGalleryArtifacts({
  outDir = 'public/data',
  wingBoxesUrl = WING_BOXES_URL,
  colorLutsUrl = COLOR_LUTS_URL,
  fetchFn = fetch,
  log = console.log,
} = {}) {
  const targets = [
    { name: 'wing_boxes_app.json', url: wingBoxesUrl },
    { name: 'color_luts.json', url: colorLutsUrl },
  ]
  const results = {}

  for (const { name, url } of targets) {
    const path = join(outDir, name)
    const tmpPath = `${path}.tmp`
    const keep = reason => {
      results[name] = { updated: false, reason }
      log(`${name}: kept existing copy (${reason})`)
    }
    let doc
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(60000) })
      if (!res.ok) { keep(`HTTP ${res.status}`); continue }
      doc = JSON.parse(await res.text())
    } catch (error) {
      keep(error?.name === 'SyntaxError' ? 'not JSON' : `unreachable: ${error?.message || error}`)
      continue
    }
    const checked = validateArtifact(name, doc)
    if (checked.error) { keep(checked.error); continue }
    const before = existingRowCount(name, path)
    if (checked.kept < before / 2) { keep(`${checked.kept} rows, current copy has ${before}`); continue }
    try {
      writeFileSync(tmpPath, JSON.stringify(checked.doc))
      renameSync(tmpPath, path)
    } catch (error) {
      try { unlinkSync(tmpPath) } catch { /* ignore */ }
      keep(`write failed: ${error?.message || error}`)
      continue
    }
    results[name] = { updated: true, rows: checked.kept, dropped: checked.dropped }
    log(`${name}: updated (${checked.kept} rows${checked.dropped ? `, ${checked.dropped} invalid dropped` : ''}, was ${before})`)
  }
  return results
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  await fetchGalleryArtifacts({ outDir: process.argv[2] || 'public/data' })
    .catch(error => console.log(`Gallery artifacts not updated: ${error?.message || error}`))
}
