// Aspect ratio presets for map export
export const ASPECT_RATIOS = {
  '16:9': { width: 1920, height: 1080 },
  '4:3': { width: 1600, height: 1200 },
  '1:1': { width: 1200, height: 1200 },
  '3:2': { width: 1800, height: 1200 },
  'A4': { width: 2480, height: 3508 },
  'A4L': { width: 3508, height: 2480 },
}

// Colorblind-safe status colors (Okabe-Ito derived)
export const STATUS_COLORS = {
  'Sequenced': '#0072B2',
  'Manifest only': '#A84C00',
  'Tissue only': '#009E73',
  'Unverified': '#757575',
  'Published': '#CC79A7',
  'GBIF Record': '#999999',
  'Observation': '#56B4E9',
  'Museum Specimen': '#D55E00',
  'Living Specimen': '#F0E442',
}

// Colorblind-safe source colors
export const SOURCE_COLORS = {
  'Sanger Institute': '#0072B2',
  'Dore et al.': '#E69F00',
  'Dore et al. (2022)': '#E69F00',
  'iNaturalist': '#009E73',
  'GBIF': '#999999',
  'GBIF (Museums & other)': '#999999',
  // Legacy keys kept for backward-compatible styling of saved configs
  'GBIF (UNAM)': '#999999',
  'GBIF (Other Institutions)': '#999999',
}

// Colorblind-safe palette for dynamic categories (Okabe-Ito base + Paul Tol extended)
export const DYNAMIC_COLORS = [
  '#0072B2', '#E69F00', '#009E73', '#CC79A7', '#56B4E9',
  '#D55E00', '#F0E442', '#332288', '#882255', '#44AA99',
  '#DDCC77', '#117733', '#AA4499', '#88CCEE', '#661100',
  '#6699CC', '#999933', '#CC6677', '#855C75', '#DC3220'
]

// Display labels for internal source, status, and tribe keys (preserve raw keys in data/URLs)
export const SOURCE_DISPLAY_LABELS = {
  'Sanger Institute': 'Meier Group',
  'Dore et al. (2022)': 'Doré et al. (2022)',
  'iNaturalist': 'iNaturalist',
  'GBIF (Museums & other)': 'GBIF (Museums & other)',
}

export const STATUS_DISPLAY_LABELS = {
  'Unverified': 'No tube tissue logged',
}

export const STATUS_TOOLTIPS = {
  'Tissue only': 'Tissue recorded in tube fields or as wet-preserved material, with no sequencing submission recorded.',
  'Unverified': 'No tissue is logged in the tube fields. Includes released and unpreserved butterflies, dry vouchers, and specimens whose tissue status is unclear.',
}

export const displaySourceLabel = (source) => SOURCE_DISPLAY_LABELS[source] || source || 'Unknown'

export const displayStatusLabel = (status) => STATUS_DISPLAY_LABELS[status] || status || 'Unknown'

export const getStatusTooltip = (status) => STATUS_TOOLTIPS[status]

export const displayTribeLabel = (tribe) => {
  if (tribe === 'Other Sanger taxa') return 'Other Meier Group taxa'
  if (tribe === 'Heliconiini') return 'Heliconiini (s.l., incl. Argynnini)'
  return tribe
}

// Get status color with fallback
export const getStatusColor = (status) => STATUS_COLORS[status] || '#6b7280'
