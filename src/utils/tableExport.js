/**
 * Minimal CSV builder + browser download helper for table exports.
 */

function csvEscape(val) {
  const s = val == null ? '' : String(val)
  // Quote when the value contains a delimiter, quote, or newline.
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

/**
 * Build a CSV string from an array of header descriptors and rows.
 * @param {{label: string, value: (row: any) => any}[]} headers
 * @param {any[]} rows
 * @param {{ newline?: string }} [options]
 */
export function rowsToCsv(headers, rows, { newline = '\r\n' } = {}) {
  const lines = [headers.map(h => csvEscape(h.label)).join(',')]
  for (const row of rows) {
    lines.push(headers.map(h => csvEscape(h.value(row))).join(','))
  }
  return lines.join(newline)
}

/**
 * Trigger a client-side download of `csv` as `filename`.
 * Set `bom: false` for data exports consumed by R `read.csv` or `pandas.read_csv`.
 * @param {string} filename
 * @param {string} csv
 * @param {{ bom?: boolean }} [options]
 */
export function downloadCsv(filename, csv, { bom = true } = {}) {
  // Prepend a UTF-8 BOM by default so Excel reads accented species names correctly.
  const payload = bom ? '\uFEFF' + csv : csv
  downloadBlob(filename, new Blob([payload], { type: 'text/csv;charset=utf-8;' }))
}

/** Save a blob from the browser. */
export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function downloadTableCsv(name, columns, rows, valueFor) {
  const headers = columns.map(({ key, label, csvLabel = label }) => ({ label: csvLabel, value: row => valueFor(row, key) }))
  const stamp = new Date().toISOString().slice(0, 10)
  downloadCsv(`ithomiini_${name}_${stamp}.csv`, rowsToCsv(headers, rows))
}
