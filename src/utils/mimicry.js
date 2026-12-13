// Keep uncertain observations in a separate filter and legend group.
export function mimicryLabel(record) {
  if (record.mimicry_ring !== 'Sex-dependent') return record.mimicry_ring
  return `Sex unknown · Male ${record.mimicry_ring_male} · Female ${record.mimicry_ring_female}`
}
