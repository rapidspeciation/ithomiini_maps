// Both source families share the sequencing_status column and ?status= links.
// Keep their selections as a union. No single row belongs to both families.
export const evidenceTypes = ['Sequenced', 'Manifest only', 'Tissue only', 'Unverified']

export const statusFilters = [
  {
    key: 'sequencing', label: 'Sequencing', options: evidenceTypes,
    placeholder: 'All Meier Group stages',
    hint: 'Filter Meier Group specimens by sequencing evidence. Choose a record type to include other sources too.',
  },
  {
    key: 'recordType', label: 'Record type',
    options: ['Published', 'Museum Specimen', 'Observation', 'GBIF Record'],
    placeholder: 'All record types',
    hint: 'Filter records from sources other than Meier Group by record type. Choose a sequencing stage to include Meier Group specimens too.',
  },
]

// Retired values in older links remain removable chips, never new options.
// Their old labels are not evidence of the current sequencing stage.
const oldSangerLabels = ['Tissue at Sanger', 'Tissue Available', 'Preserved Specimen']

export function statusFilterFor(value) {
  return evidenceTypes.includes(value) || oldSangerLabels.includes(value)
    ? statusFilters[0]
    : statusFilters[1]
}

export function selectedStatuses(statuses, key) {
  return statuses.filter(value => statusFilterFor(value).key === key)
}

export function replaceStatuses(statuses, key, selected) {
  return [...statuses.filter(value => statusFilterFor(value).key !== key), ...selected]
}
