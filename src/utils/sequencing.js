export const SANGER = 'Sanger Institute'
export const statuses = ['Sequenced', 'Manifest only', 'Tissue only', 'Unverified']
export const notConfirmed = statuses.slice(1)
export const statusOptions = [
  { value: 'Sequenced', label: 'Sequenced' },
  { value: notConfirmed.join(','), label: 'No confirmed sequencing' },
  { value: 'Manifest only', label: 'Manifest only' },
  { value: 'Tissue only', label: 'Tissue only' },
  { value: 'Unverified', label: 'No sequencing evidence' },
]

export function coverage(records) {
  const counts = Object.fromEntries(statuses.map(status => [status, 0]))
  const confirmed = []
  let total = 0
  for (const row of records) {
    if (row.source !== SANGER) continue
    total++
    if (Object.hasOwn(counts, row.sequencing_status)) counts[row.sequencing_status]++
    if (row.sequencing_status === 'Sequenced') confirmed.push(row)
  }
  confirmed.sort((a, b) => a.scientific_name.localeCompare(b.scientific_name) ||
    a.sequencing_tolid.localeCompare(b.sequencing_tolid, 'en', { numeric: true }))
  return { total, counts, confirmed }
}
