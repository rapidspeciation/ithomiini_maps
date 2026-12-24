<script setup>
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { useLegendStore } from '../../stores/legend'
import { useDataStore } from '../../stores/data'
import { useElementResize } from '../../composables/useElementResize'
import { applyAbbreviationFormat } from '../../utils/abbreviations'
import { computePopupPosition } from '../../composables/usePopupPosition'
import { useLegendBaseData, useLegendDisplayData } from './useLegendItemData'
import { useLegendMeasurement } from './useLegendMeasurement'
import { useLegendPosition } from './useLegendPosition'
import { log } from '../../utils/logger'
import { ArrowUpAZ, ArrowDownZA, ChartBarDecreasing, ChartBarIncreasing, ChevronDown, Hash } from 'lucide-vue-next'
import LegendItem from './LegendItem.vue'
import LegendToolbar from './LegendToolbar.vue'
import LegendGroupHeader from './LegendGroupHeader.vue'
import LegendGroupStylePopup from './LegendGroupStylePopup.vue'
import { unknownLegendLabel } from '../../utils/exportMetadata'
import ShapeIcon from './ShapeIcon.vue'
import { COMBINED_GROUP, OTHER_COLOR } from '../../utils/colorPlan'

const props = defineProps({
  containerRef: {
    type: Object,
    default: null
  },
  // Export figure (MapEngine): { scale, columns, margin, reserve: { width, height } | null, outline: { color, width } | null,
  // merged, combined, sizes: [{ records, label, radius }] }. The legend is then sized by its content and by print points,
  // whatever its size and scale on the live map.
  figure: { type: Object, default: null }
})

const legendStore = useLegendStore()
const dataStore = useDataStore()

// Refs
const legendRef = ref(null)
const contentRef = ref(null)
const isHovered = ref(false)
const hasOpenPopup = ref(false)

// Popup state
const stylePopupState = ref({
  open: false,
  groupName: '',
  position: { x: 0, y: 0 }
})

// Current size - 'auto' means auto-fit to content
const isAutoWidth = computed(() => legendStore.size.width === 'auto')
const isAutoHeight = computed(() => legendStore.size.height === 'auto')
const currentWidth = ref(isAutoWidth.value ? null : legendStore.size.width)
const currentHeight = ref(isAutoHeight.value ? null : legendStore.size.height)
const scaleLayoutSize = ref(null)
let preserveCountAfterScale = false

// Previous container bounds (for detecting changes)
const prevContainerBounds = ref({ width: 0, height: 0 })

// MapLibre places the scale and attribution together at bottom-right.
const bottomControlsHeight = ref(0)
const bottomControlsWidth = ref(0)

// Is export mode active?
const isExportMode = computed(() => dataStore.exportSettings.enabled)
// Species ↔ subspecies is one click on the title; exports keep the plain title.
const COLOR_LEVELS = [
  { value: 'species', label: 'Species', title: 'Colour by species' },
  { value: 'subspecies', label: 'Subsp.', title: 'Colour by subspecies' },
]
const showLevelSwitch = computed(() => !isExportMode.value && COLOR_LEVELS.some(level => level.value === dataStore.colorBy))

// What sits at the bottom right: the drawn scale bar in a figure, the ruler and credits elsewhere.
const cornerHeight = computed(() => (props.figure ? props.figure.reserve?.height || 0 : bottomControlsHeight.value))
const cornerWidth = computed(() => (props.figure ? props.figure.reserve?.width || 0 : bottomControlsWidth.value))
const margin = computed(() => props.figure?.margin ?? 10)
const renderScale = computed(() => props.figure?.scale ?? scaleOverride.value?.scale ?? legendStore.scale)

// Container dimensions
const containerBounds = computed(() => {
  if (prevContainerBounds.value.width > 0) {
    return prevContainerBounds.value
  }
  if (props.containerRef) {
    return {
      width: props.containerRef.clientWidth || 800,
      height: props.containerRef.clientHeight || 600
    }
  }
  return { width: 800, height: 600 }
})

// ═══════════════════════════════════════════════════════════════════════════
// POSITION (extracted composable)
// ═══════════════════════════════════════════════════════════════════════════

const {
  posX, posY, corner, isDragging, stickyEdge,
  startDrag, endDrag, detectStickyEdges,
  applyPositionForBounds, repositionAfterSizeChange,
  setCorner, setFreePosition, enterExportPreview, leaveExportPreview, setupLegendResizeObserver,
  cleanup: cleanupPosition
} = useLegendPosition({
  legendRef,
  getEffectiveWidth: () => effectiveWidth.value,
  containerBounds,
  prevContainerBounds,
  bottomAttributionMargin: cornerHeight,
  bottomControlWidth: cornerWidth,
  margin,
  legendStore,
  props,
  isExportMode,
  renderScale
})

// ═══════════════════════════════════════════════════════════════════════════
// MEASUREMENT (extracted composable)
// ═══════════════════════════════════════════════════════════════════════════

// Multi-directional resize (must come before measurement for isResizing)
const {
  isResizing, isScaling, resizeOverride, scaleOverride,
  startResize, startResizeTouch, cleanup: cleanupResize
} = useElementResize(legendRef, {
  getPosition: () => ({ x: posX.value, y: posY.value ?? 0 }),
  getLimits: () => ({ minW: 200, maxW: maxResizeWidth.value, minH: 120, maxH: boundedMaxHeight.value }),
  getScale: () => renderScale.value,
  getUniformScale: () => legendStore.scale,
  getScaleLimits: () => {
    const width = scaleLayoutSize.value?.width || legendRef.value?.offsetWidth || 200
    const height = scaleLayoutSize.value?.height || legendRef.value?.offsetHeight || 120
    const frame = containerBounds.value
    let max = Math.min(2,
      (frame.width - 2 * margin.value) / width,
      (frame.height - 2 * margin.value) / height)
    const overlapsControls = bottomControlsWidth.value > 0 &&
      (stickyEdge.value.right || posX.value + width * max > frame.width - bottomControlsWidth.value)
    if (overlapsControls) {
      max = Math.min(max, (frame.height - 2 * margin.value - bottomControlsHeight.value) / height)
    }
    return { min: 0.5, max: Math.max(0.5, max) }
  },
  onScaleStart: ({ width, height }) => { scaleLayoutSize.value = { width, height } },
  onScaleCancel: () => { scaleLayoutSize.value = null },
  onScaleEnd: ({ scale, x, y }) => {
    const layout = scaleLayoutSize.value
    if (layout) {
      preserveCountAfterScale = true
      currentWidth.value = layout.width
      currentHeight.value = layout.height
      legendStore.updateSize(layout.width, layout.height)
    }
    legendStore.setScale(scale)
    nextTick(() => {
      if (corner.value === 'free') setFreePosition(x, y)
      else repositionAfterSizeChange()
      scaleLayoutSize.value = null
      preserveCountAfterScale = false
    })
  },
  onEnd: ({ x, y, width, height }) => {
    log.legend.debug(`[Legend] resize end: ${width}x${height} at (${x},${y})`)
    currentWidth.value = width
    currentHeight.value = height
    legendStore.updateSize(width, height)
    nextTick(() => {
      if (corner.value === 'free') setFreePosition(x, y)
      else {
        repositionAfterSizeChange()
        if (!isExportMode.value) legendStore.updatePosition(posX.value, posY.value)
      }
    })
  }
})

const base = useLegendBaseData(dataStore, legendStore, isExportMode)
const {
  colorMap, baseColors, itemGroupMap, itemToGroupsMap, subspeciesSpeciesMap,
  groupBorderColors, getGroupBorderColor, hasCustomizedStyle, anyGroupHasCustomStyle,
  getGroupForItem, getGroupsForItem, formatLabel,
  legendCounts, legendGroupCounts, getGroupItemCount,
  sortedAllItems
} = base

// Defined before the measurement: a legend that mounts inside a figure needs it at once.
const boundedMaxHeight = computed(() => {
  const scale = renderScale.value
  if (props.figure) {
    const reserve = stickyEdge.value.right ? cornerHeight.value : 0
    return Math.max(40, Math.floor((containerBounds.value.height - 2 * margin.value - reserve) / scale))
  }
  const layoutWidth = scaleLayoutSize.value?.width ?? effectiveWidth.value
  const overlapsControls = bottomControlsWidth.value > 0 &&
    posX.value + layoutWidth * scale > containerBounds.value.width - bottomControlsWidth.value
  const reserve = overlapsControls ? bottomControlsHeight.value : 0
  const availH = containerBounds.value.height - 2 * margin.value - reserve
  return Math.min(maxLegendHeight.value,
    Math.max(120, Math.floor(availH / scale)))
})

const {
  measuredItemCount, measuredSnugHeight, prevMeasuredCount,
  maxLegendHeight, effectiveMaxItems, effectiveWidth, effectiveHeight,
  maxResizeWidth, scheduleMeasurement, scheduleContainerResizeMeasurement,
  resetToAutoSize, cleanup: cleanupMeasurement
} = useLegendMeasurement({
  legendRef, contentRef, containerBounds,
  previewScale: renderScale,
  figureHeight: () => (props.figure ? boundedMaxHeight.value : null),
  isAutoWidth, isAutoHeight, currentWidth, currentHeight,
  isResizing, resizeOverride,
  sortedAllItems,
  itemGroupMap,
  legendCounts,
  legendStore, dataStore
})

// When expanded, render every item and let .legend-content scroll instead of
// truncating to the measured fit count. Tapping "+ N more" toggles this.
const legendExpanded = ref(false)

// On phones the open legend covered about a third of the map and its labels, so it starts folded to
// its title bar; one tap opens it. The export preview always shows it whole.
const foldedOnPhone = ref(true)
const phoneLayout = useMediaQuery('(max-width: 768px)')
const isPhoneMap = computed(() => phoneLayout.value || (containerBounds.value.width > 0 && containerBounds.value.width <= 600))
const isFolded = computed(() => isPhoneMap.value && foldedOnPhone.value && !isExportMode.value)
function toggleFold() {
  foldedOnPhone.value = !foldedOnPhone.value
  if (!foldedOnPhone.value) nextTick(() => scheduleMeasurement(true, 'unfold', true))
}
const display = useLegendDisplayData(
  base, dataStore, legendStore,
  () => (legendExpanded.value ? sortedAllItems.value.length : effectiveMaxItems.value),
  isExportMode
)
const { legendItems, groupedLegendData, moreCount, morePointCount } = display

const colorPlan = computed(() => dataStore.colorPlan)
const GROUP_NOUNS = {
  subspecies: 'subspecies', species: 'species', genus: 'genera',
  mimicry: 'mimicry rings', status: 'sequencing / record types', source: 'sources',
}
const groupNoun = computed(() => legendStore.collapsedSpecies.length && dataStore.colorBy === 'subspecies'
  ? 'taxa' : GROUP_NOUNS[dataStore.colorBy] || 'groups')

// True when the legend is truncating items (so a "show less" affordance makes
// sense once expanded).
const hasOverflowItems = computed(() => sortedAllItems.value.length > effectiveMaxItems.value)

const groupList = computed(() => Object.keys(itemGroupMap.value).sort())

// Should show toolbar/edit UI? On hover, and also while keyboard focus is inside the legend.
const focusWithin = ref(false)
const showEditUI = computed(() => !isExportMode.value && !isFolded.value && (isHovered.value || hasOpenPopup.value || focusWithin.value) && !isResizing.value)
// Touch screens cannot hover: Sort and the counts toggle stay in the title there.
const noHover = typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none)').matches
function handleFocusOut(event) {
  focusWithin.value = !!(event.relatedTarget && legendRef.value?.contains(event.relatedTarget))
}

// ═══════════════════════════════════════════════════════════════════════════
// WATCHERS (measurement triggers)
// ═══════════════════════════════════════════════════════════════════════════

let dataMeasureTimer = null
const invalidateMeasurement = (reason, { debounced = false } = {}) => {
  resetToAutoSize()
  measuredItemCount.value = null
  prevMeasuredCount.value = null
  measuredSnugHeight.value = null
  if (dataMeasureTimer) clearTimeout(dataMeasureTimer)
  if (debounced) {
    dataMeasureTimer = setTimeout(() => {
      dataMeasureTimer = null
      scheduleMeasurement(false, reason)
    }, 200)
  } else {
    scheduleMeasurement(false, reason)
  }
}

watch(contentRef, (el, oldEl) => {
  if (el && !oldEl) scheduleMeasurement(false, 'mount')
})

watch([
  () => legendStore.wrapLabels,
  () => legendStore.textScale,
  () => legendStore.showCounts,
  () => legendStore.isGrouped,
  () => legendStore.groupingSettings,
], (newVals, oldVals) => {
  const settingNames = ['wrapLabels', 'textScale', 'showCounts', 'isGrouped', 'groupingSettings']
  const changed = settingNames.filter((_, i) => JSON.stringify(newVals[i]) !== JSON.stringify(oldVals[i]))
  invalidateMeasurement(`setting:${changed.join(',')}`)
}, { deep: true })

watch(() => legendStore.collapsedSpecies, () => {
  invalidateMeasurement('speciesCollapse')
}, { deep: true })

watch(sortedAllItems, (newItems, oldItems) => {
  const delta = newItems.length - (oldItems?.length || 0)
  invalidateMeasurement(`data:${newItems.length}items(${delta >= 0 ? '+' : ''}${delta})`, { debounced: true })
})

watch(isResizing, (resizing) => {
  if (!resizing) scheduleMeasurement(true, 'resizeEnd', true)
})

watch(scaleOverride, () => {
  if (corner.value !== 'free') nextTick(() => repositionAfterSizeChange())
})

watch(
  [effectiveHeight, cornerHeight, cornerWidth, renderScale, margin],
  () => {
    nextTick(() => repositionAfterSizeChange())
  }
)

watch(() => legendStore.maxItemsMode, (newMode) => {
  log.legend.info(`[Legend] items mode → ${newMode}${newMode === 'manual' ? ` (${legendStore.maxItemsManual})` : ''}`)
  if (newMode === 'auto') scheduleMeasurement(true, 'modeChange')
})

watch(prevContainerBounds, (newBounds, oldBounds) => {
  if (oldBounds.width > 0 && measuredItemCount.value !== null) {
    scheduleContainerResizeMeasurement()
  }
}, { deep: true })

// Labels switch from LegendEditableLabel (nowrap/ellipsis) back to plain <span>
// (wrap-enabled when wrapLabels is on), which can make items taller and cause overflow.
watch(showEditUI, (editing) => {
  if (!editing && legendStore.wrapLabels) {
    scheduleMeasurement(false, 'editUILeave')
  }
})

// Position/size sync from store
watch(() => legendStore.position, (newPos) => {
  if (!isDragging.value) {
    posX.value = newPos.x
    posY.value = newPos.y
  }
}, { deep: true })

watch(() => legendStore.stickyEdges, (enabled) => {
  if (!enabled && corner.value !== 'free') setFreePosition(posX.value, posY.value)
})

watch(() => legendStore.size, (newSize, oldSize) => {
  if (!isResizing.value) {
    currentWidth.value = newSize.width === 'auto' ? null : newSize.width
    currentHeight.value = newSize.height === 'auto' ? null : newSize.height
    // Re-measure when size changes externally (e.g. settings panel, tests)
    const widthChanged = newSize.width !== oldSize?.width
    const heightChanged = newSize.height !== oldSize?.height
    if ((widthChanged || heightChanged) && !preserveCountAfterScale) {
      scheduleMeasurement(true, 'sizeChange', true)
    }
  }
}, { deep: true })

// Export mode → capture sticky state before container resizes
watch(isExportMode, (enabled, wasEnabled) => {
  if (enabled) enterExportPreview()
  else if (wasEnabled) {
    nextTick(() => { previewRestoreFrame = requestAnimationFrame(() => {
      if (!props.containerRef) return
      leaveExportPreview({ width: props.containerRef.clientWidth, height: props.containerRef.clientHeight })
    }) })
  }
}, { flush: 'sync' })

// The figure lays the rows out afresh, at the size its frame allows.
watch(() => props.figure && [props.figure.scale, props.figure.columns, containerBounds.value.height].join(), () => {
  scheduleMeasurement(true, 'figure', true)
})

// ═══════════════════════════════════════════════════════════════════════════
// VISUAL STATE
// ═══════════════════════════════════════════════════════════════════════════

const dotSize = computed(() => props.figure ? 12 : Math.max(10, Math.min(20, dataStore.mapStyle.pointSize * 1.4)))
const fontSize = computed(() => props.figure ? 13 : Math.round((isExportMode.value ? 13 : 14) * legendStore.textScale))
// A figure's swatches have the outline of its markers (ShapeIcon draws on a 32-unit box, at twice the width).
const swatchBorder = computed(() => {
  const outline = props.figure?.outline
  if (outline) return { color: outline.color, width: outline.width * 16 / dotSize.value }
  return { color: dataStore.mapStyle.borderColor, width: isExportMode.value ? 0.75 : dataStore.mapStyle.borderWidth }
})
// Rows named by a taxon are italic; sources, record types and mimicry rings are not.
const isTaxonRow = label => ['species', 'subspecies', 'genus'].includes(dataStore.colorBy) && !/^(other|unknown|unidentified)\b/i.test(label)
const toolbarBelow = computed(() => corner.value.startsWith('top') || (posY.value ?? 100) < 60)
const toolbarRight = computed(() => stickyEdge.value.right || posX.value > containerBounds.value.width / 2)
const positionStyle = computed(() => {
  const transform = `scale(${renderScale.value})`
  if (resizeOverride.value) {
    return {
      width: resizeOverride.value.width + 'px',
      height: resizeOverride.value.height + 'px',
      maxHeight: boundedMaxHeight.value + 'px',
      left: resizeOverride.value.x + 'px',
      top: resizeOverride.value.y + 'px',
      transformOrigin: 'top left',
      transform
    }
  }

  const style = {
    width: props.figure ? 'max-content' : (scaleLayoutSize.value?.width ?? effectiveWidth.value) + 'px',
    maxHeight: boundedMaxHeight.value + 'px',
    transformOrigin: 'top left',
    transform
  }

  if (posY.value !== null || scaleOverride.value) {
    style.top = (scaleOverride.value && corner.value === 'free' ? scaleOverride.value.y : posY.value) + 'px'
  } else {
    // Before the first measurement, leave space for the ruler and credits.
    style.bottom = containerBounds.value.width > 0 && containerBounds.value.width <= 768 ? '70px' : '30px'
  }

  style.left = (scaleOverride.value && corner.value === 'free' ? scaleOverride.value.x : posX.value) + 'px'
  if (props.figure && posY.value !== null) {
    // Whole pixels, where the browser paints the box anyway, so the colorbar lines up with it.
    style.left = Math.round(posX.value) + 'px'
    style.top = Math.round(posY.value) + 'px'
  }

  const h = scaleLayoutSize.value?.height ?? effectiveHeight.value
  if (h && !props.figure && h !== 'auto' && !isFolded.value && !(isExportMode.value && isAutoHeight.value)) {
    style.height = h + 'px'
  }

  return style
})

function handleMouseEnter() { isHovered.value = true }
function handleMouseLeave() { isHovered.value = false }

function handleLegendKeydown(event) {
  if (event.target !== event.currentTarget) return
  const horizontal = stickyEdge.value.right ? 'right' : 'left'
  const vertical = stickyEdge.value.top ? 'top' : 'bottom'
  const destination = {
    ArrowLeft: `${vertical}-left`, ArrowRight: `${vertical}-right`,
    ArrowUp: `top-${horizontal}`, ArrowDown: `bottom-${horizontal}`,
    Home: 'bottom-left'
  }[event.key]
  if (!destination) return
  event.preventDefault()
  setCorner(destination)
}

// ═══════════════════════════════════════════════════════════════════════════
// ITEM HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

function handleLabelUpdate(label, customLabel) { legendStore.setCustomLabel(label, customLabel) }
function handleColorUpdate(label, color) { legendStore.setCustomColor(label, color) }
function handleToggleVisibility(label) { legendStore.toggleItemVisibility(label) }
function handleResetColor(label) { legendStore.setCustomColor(label, '') }

// ═══════════════════════════════════════════════════════════════════════════
// GROUP STYLE POPUP HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

function openGroupStylePopup(groupName, event) {
  const rect = event.target.getBoundingClientRect()
  const pos = computePopupPosition(rect, {
    placement: 'bottom', offset: 5, popupWidth: 280, popupHeight: 400
  })
  stylePopupState.value = {
    open: true, groupName,
    position: { x: parseInt(pos.left), y: parseInt(pos.top) }
  }
  hasOpenPopup.value = true
}

function closeGroupStylePopup() {
  stylePopupState.value.open = false
  hasOpenPopup.value = false
}

function handleUpdateShape(shape) { legendStore.setGroupShape(stylePopupState.value.groupName, shape) }
function handleUpdateBorderColor(color) { legendStore.setSpeciesBorderColor(stylePopupState.value.groupName, color) }

// ═══════════════════════════════════════════════════════════════════════════
// ABBREVIATION / DISPLAY HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

function handleUpdateAbbreviation(species, abbreviation) { legendStore.setSpeciesAbbreviation(species, abbreviation) }
function handleToggleAbbreviationVisible(species) { legendStore.toggleAbbreviationVisible(species) }
function handleUpdateSpeciesCustomLabel(species, customLabel) { legendStore.setSpeciesDisplayName(species, customLabel) }
function handleShowHeaders() { legendStore.setShowHeaders(true) }
function handleHideHeaders() { legendStore.setShowHeaders(false) }
function handleApplyDisplayFormatToAll(format) { legendStore.setDisplayNameFormat(format) }

function handleApplyPrefixFormatToAll(format) {
  legendStore.setPrefixFormat(format)
  for (const groupName of groupList.value) {
    const formatted = applyAbbreviationFormat(groupName, format)
    legendStore.setSpeciesAbbreviation(groupName, format === 'none' ? '' : formatted)
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// SORT / UI
// ═══════════════════════════════════════════════════════════════════════════

const sortDropdownOpen = ref(false)

const sortOptions = [
  { by: 'alphabetical', order: 'asc', icon: ArrowUpAZ, label: 'A → Z' },
  { by: 'alphabetical', order: 'desc', icon: ArrowDownZA, label: 'Z → A' },
  { divider: true },
  { by: 'abundance', order: 'desc', icon: ChartBarDecreasing, label: 'Most abundant' },
  { by: 'abundance', order: 'asc', icon: ChartBarIncreasing, label: 'Least abundant' },
]

const resizeDirections = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

function applySortOption(sortBy, sortOrder) {
  legendStore.setSortBy(sortBy)
  legendStore.setSortOrder(sortOrder)
  sortDropdownOpen.value = false
}

function toggleSortDropdown() { sortDropdownOpen.value = !sortDropdownOpen.value }
function closeSortDropdowns() { sortDropdownOpen.value = false }
function toggleShowCounts() { legendStore.toggleShowCounts() }

// ═══════════════════════════════════════════════════════════════════════════
// ATTRIBUTION OBSERVER
// ═══════════════════════════════════════════════════════════════════════════

let attributionObserver = null
let controlsResizeObserver = null
let containerResizeObserver = null
let attributionRetryTimer = null
let mountedPositionTimer = null
let mountedObserverTimer = null
let previewRestoreFrame = null

function updateAttributionState() {
  if (!props.containerRef) return
  const controls = props.containerRef.querySelector('.maplibregl-ctrl-bottom-right')
  const rect = controls?.getBoundingClientRect()
  bottomControlsHeight.value = rect?.height || 0
  bottomControlsWidth.value = rect?.width || 0
}

function setupAttributionObserver() {
  if (!props.containerRef) return
  const attrEl = props.containerRef.querySelector('.maplibregl-ctrl-attrib')
  if (!attrEl) {
    attributionRetryTimer = setTimeout(setupAttributionObserver, 100)
    return
  }
  updateAttributionState()
  attributionObserver = new MutationObserver(updateAttributionState)
  attributionObserver.observe(attrEl, { attributes: true })
  const controls = props.containerRef.querySelector('.maplibregl-ctrl-bottom-right')
  if (controls) {
    controlsResizeObserver = new ResizeObserver(updateAttributionState)
    controlsResizeObserver.observe(controls)
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// CONTAINER RESIZE OBSERVER
// ═══════════════════════════════════════════════════════════════════════════

function setupContainerResizeObserver() {
  if (!props.containerRef || containerResizeObserver) return
  containerResizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const newBounds = { width: entry.contentRect.width, height: entry.contentRect.height }
      // The map is temporarily display:none while the table view is active.
      // Ignore that zero-sized transition so auto-fit measurements and sticky
      // bottom positioning are not recalculated against a hidden container.
      if (newBounds.width <= 0 || newBounds.height <= 0) return
      if (isDragging.value) return
      if (newBounds.width === prevContainerBounds.value.width &&
          newBounds.height === prevContainerBounds.value.height) return
      if (prevContainerBounds.value.width > 0) {
        applyPositionForBounds(prevContainerBounds.value, newBounds)
      }
      prevContainerBounds.value = { ...newBounds }
    }
  })
  containerResizeObserver.observe(props.containerRef)
}

// ═══════════════════════════════════════════════════════════════════════════
// LIFECYCLE
// ═══════════════════════════════════════════════════════════════════════════

function handleGlobalClick() { closeSortDropdowns() }

let resizeTimeout = null
function handleWindowResize() {
  if (resizeTimeout) clearTimeout(resizeTimeout)
  resizeTimeout = setTimeout(() => {
    if (!props.containerRef) return
    const newBounds = {
      width: props.containerRef.clientWidth || 800,
      height: props.containerRef.clientHeight || 600
    }
    if (newBounds.width === prevContainerBounds.value.width &&
        newBounds.height === prevContainerBounds.value.height) return
    applyPositionForBounds(prevContainerBounds.value, newBounds)
    prevContainerBounds.value = { ...newBounds }
  }, 100)
}

onMounted(() => {
  document.addEventListener('click', handleGlobalClick)

  mountedPositionTimer = setTimeout(() => {
    if (props.containerRef) {
      const bounds = {
        width: props.containerRef.clientWidth || 800,
        height: props.containerRef.clientHeight || 600
      }
      prevContainerBounds.value = { ...bounds }
      setupAttributionObserver()
      setupContainerResizeObserver()

      detectStickyEdges()
      repositionAfterSizeChange()
    }
  }, 150)

  mountedObserverTimer = setTimeout(() => {
    setupLegendResizeObserver()
    nextTick(() => repositionAfterSizeChange())
  }, 300)
  window.addEventListener('resize', handleWindowResize)
})

onUnmounted(() => {
  document.removeEventListener('click', handleGlobalClick)
  window.removeEventListener('resize', handleWindowResize)
  if (attributionObserver) { attributionObserver.disconnect(); attributionObserver = null }
  if (controlsResizeObserver) { controlsResizeObserver.disconnect(); controlsResizeObserver = null }
  if (containerResizeObserver) { containerResizeObserver.disconnect(); containerResizeObserver = null }
  if (resizeTimeout) clearTimeout(resizeTimeout)
  if (attributionRetryTimer) clearTimeout(attributionRetryTimer)
  if (mountedPositionTimer) clearTimeout(mountedPositionTimer)
  if (mountedObserverTimer) clearTimeout(mountedObserverTimer)
  if (previewRestoreFrame) cancelAnimationFrame(previewRestoreFrame)
  cleanupPosition()
  cleanupResize()
  cleanupMeasurement()
})

// ?export=1 (MapEngine.prepareExport): read, change and restore the legend placement
// for one picture. Export mode never stores a placement (useLegendPosition).
defineExpose({
  exportPlacement: () => ({ corner: corner.value, x: posX.value, y: posY.value }),
  setExportCorner: value => { if (isExportMode.value) setCorner(value) },
  restoreExportPlacement: ({ corner: value, x, y }) => {
    if (!isExportMode.value) return
    corner.value = value
    stickyEdge.value = { left: value.endsWith('left'), right: value.endsWith('right'),
      top: value.startsWith('top'), bottom: value.startsWith('bottom') }
    posX.value = x
    posY.value = y
  },
})
</script>

<template>
  <div
    v-if="(isExportMode || legendStore.showLegend) && Object.keys(colorMap).length > 0"
    ref="legendRef"
    class="legend-container"
    tabindex="0"
    role="group"
    aria-label="Map legend. Arrow keys move it between corners; Home resets to bottom left."
    :class="{
      'is-hovered': isHovered,
      'is-dragging': isDragging,
      'is-resizing': isResizing,
      'is-scaling': isScaling,
      'is-export': isExportMode,
      'is-folded': isFolded,
      'phone-expanded': phoneLayout && !isFolded && !isExportMode && isAutoWidth,
      'toolbar-below': toolbarBelow,
      'toolbar-right': toolbarRight,
      'is-figure': Boolean(figure),
      'two-columns': figure?.columns === 2,
    }"
    :style="positionStyle"
    @mouseenter="handleMouseEnter"
    @mouseleave="handleMouseLeave"
    @focusin="focusWithin = true"
    @focusout="handleFocusOut"
    @mousedown="startDrag"
    @touchstart="startDrag"
    @keydown="handleLegendKeydown"
  >
    <!-- Toolbar (hidden by default, shown on hover) -->
    <LegendToolbar
      v-show="showEditUI"
      @settings-open="hasOpenPopup = true"
      @settings-close="hasOpenPopup = false"
      @dropdown-open="hasOpenPopup = true"
      @dropdown-close="hasOpenPopup = false"
    />

    <!-- Legend content -->
    <div
      ref="contentRef"
      class="legend-content"
    >
      <!-- Title with hover controls (sort dropdown + counts toggle) -->
      <div class="legend-title" @click.stop>
        <span v-if="showLevelSwitch" class="level-switch" role="radiogroup" aria-label="Colour by">
          <button
            v-for="level in COLOR_LEVELS"
            :key="level.value"
            type="button"
            role="radio"
            class="level-option"
            :class="{ active: dataStore.colorBy === level.value }"
            :aria-checked="dataStore.colorBy === level.value"
            :title="level.title"
            @click.stop="dataStore.setColorBy(level.value)"
          >{{ level.label }}</button>
        </span>
        <span v-else class="legend-title-text">{{ dataStore.legendTitle }}</span>
        <button
          v-if="isPhoneMap && !isExportMode"
          type="button"
          class="legend-fold-button"
          :aria-expanded="!isFolded"
          :aria-label="isFolded ? 'Show legend' : 'Fold legend'"
          @click.stop="toggleFold"
        >
          <ChevronDown :size="16" :class="{ 'is-open': !isFolded }" aria-hidden="true" />
        </button>
        <span v-if="showEditUI || sortDropdownOpen || (noHover && !isFolded && !isExportMode)" class="title-hover-controls">
          <!-- Counts toggle -->
          <button
            class="title-control-button"
            :class="{ active: legendStore.showCounts }"
            title="Toggle item counts"
            aria-label="Toggle item counts"
            :aria-pressed="legendStore.showCounts"
            @click.stop="toggleShowCounts"
          >
            <Hash :size="13" />
          </button>
          <!-- Sort dropdown -->
          <div class="sort-dropdown-wrapper">
            <button
              class="title-control-button"
              :class="{ active: sortDropdownOpen }"
              title="Sort options"
              :aria-expanded="sortDropdownOpen"
              @click.stop="toggleSortDropdown"
            >
              <span class="sort-label">Sort</span>
              <ChevronDown :size="10" class="sort-chevron" />
            </button>
            <div v-if="sortDropdownOpen" class="sort-dropdown" @click.stop>
              <div class="sort-dropdown-header">Sort by</div>
              <template v-for="(opt, i) in sortOptions" :key="i">
                <div v-if="opt.divider" class="sort-dropdown-divider" />
                <button
                  v-else
                  class="sort-dropdown-item"
                  :class="{ selected: legendStore.sortBy === opt.by && legendStore.sortOrder === opt.order }"
                  @click="applySortOption(opt.by, opt.order)"
                >
                  <component :is="opt.icon" :size="14" />
                  <span>{{ opt.label }}</span>
                </button>
              </template>
            </div>
          </div>
        </span>
      </div>

      <!-- Items (Flat view) -->
      <div v-if="groupedLegendData.type === 'flat'" class="legend-items">
        <LegendItem
          v-for="item in groupedLegendData.items"
          v-show="item.visible !== false || showEditUI"
          :key="item.label"
          :class="{ scientific: isTaxonRow(item.label) }"
          :label="item.displayLabel || item.label"
          :color="item.color"
          :default-color="item.defaultColor"
          :custom-label="item.customLabel"
          :custom-color="item.customColor"
          :visible="item.visible"
          :editable="showEditUI"
          :is-export-mode="isExportMode"
          :dot-size="dotSize"
          :font-size="fontSize"
          :border-color="swatchBorder.color"
          :border-width="swatchBorder.width"
          :wrap-label="legendStore.wrapLabels"
          :count="legendStore.showCounts ? (legendCounts[item.label] || 0) : null"
          @update:custom-label="(val) => handleLabelUpdate(item.label, val)"
          @update:custom-color="(val) => handleColorUpdate(item.label, val)"
          @toggle-visibility="() => handleToggleVisibility(item.label)"
          @reset-color="() => handleResetColor(item.label)"
          @picker-open="hasOpenPopup = true"
          @picker-close="hasOpenPopup = false"
        />
      </div>

      <!-- Items (Grouped view) -->
      <div v-else class="legend-items grouped">
        <div
          v-for="group in groupedLegendData.groups"
          :key="group.name"
          class="legend-group"
          :class="{ 'is-collapsed': group.collapsed }"
        >
          <!-- Group header -->
          <LegendGroupHeader
            :species-name="group.name"
            :abbreviation="group.abbreviation"
            :abbreviation-visible="group.abbreviationVisible"
            :custom-label="group.customLabel"
            :border-color="group.borderColor"
            :count="group.items.length"
            :collapsible="group.collapsible"
            :collapsed="group.collapsed"
            :species-color="group.speciesColor"
            :dot-size="dotSize"
            :is-export-mode="isExportMode"
            :headers-hidden="!legendStore.groupingSettings.showHeaders && !legendStore.isNonTaxonomyGroupBy"
            :is-legend-hovered="showEditUI"
            :is-non-taxonomy="legendStore.isNonTaxonomyGroupBy"
            :shape="group.shape"
            :any-group-has-custom-style="anyGroupHasCustomStyle"
            @open-style-popup="openGroupStylePopup(group.name, $event)"
            @show-headers="handleShowHeaders"
            @hide-headers="handleHideHeaders"
            @update:abbreviation="(val) => handleUpdateAbbreviation(group.name, val)"
            @update:abbreviation-visible="(val) => legendStore.setAbbreviationVisible(group.name, val)"
            @update:custom-label="(val) => handleUpdateSpeciesCustomLabel(group.name, val)"
            @apply-display-format-to-all="handleApplyDisplayFormatToAll"
            @apply-prefix-format-to-all="handleApplyPrefixFormatToAll"
            @dropdown-open="hasOpenPopup = true"
            @dropdown-close="hasOpenPopup = false"
            @toggle-collapse="legendStore.setSpeciesCollapsed(group.name, !group.collapsed)"
          />

          <!-- Expanded groups show individual subspecies colors. -->
          <div v-if="!group.collapsed" class="legend-group-items">
            <LegendItem
              v-for="item in group.items"
              v-show="item.visible !== false || showEditUI"
              :key="item.label"
              :class="{ scientific: isTaxonRow(item.label) }"
              :label="item.displayLabel || item.label"
              :color="item.color"
              :default-color="item.defaultColor"
              :custom-label="item.customLabel"
              :custom-color="item.customColor"
              :visible="item.visible"
              :editable="showEditUI"
              :is-export-mode="isExportMode"
              :dot-size="dotSize"
              :font-size="fontSize"
              :border-color="figure?.outline && group.borderColor === dataStore.mapStyle.borderColor ? swatchBorder.color : group.borderColor"
              :border-width="swatchBorder.width"
              :indented="legendStore.groupingSettings.showHeaders || legendStore.isNonTaxonomyGroupBy"
              :shape="group.shape"
              :wrap-label="legendStore.wrapLabels"
              :count="legendStore.showCounts ? getGroupItemCount(group.name, item.label) : null"
              @update:custom-label="(val) => handleLabelUpdate(item.label, val)"
              @update:custom-color="(val) => handleColorUpdate(item.label, val)"
              @toggle-visibility="() => handleToggleVisibility(item.label)"
              @reset-color="() => handleResetColor(item.label)"
              @picker-open="hasOpenPopup = true"
              @picker-close="hasOpenPopup = false"
            />
          </div>
        </div>
      </div>

      <!-- Groups beyond the coloured ones are grey on the map. -->
      <div
        v-if="colorPlan.otherGroupCount > 0"
        class="legend-more legend-other"
        :style="{ fontSize: fontSize + 'px' }"
        :title="`Top ${colorPlan.colored.length} ${groupNoun} cover ${Math.round(colorPlan.coverage * 100)}% of records`"
      >
        <span class="more-dot" />
        Other · {{ colorPlan.otherGroupCount.toLocaleString() }} {{ groupNoun }}
        <span v-if="legendStore.showCounts" class="more-count">{{ colorPlan.otherRecordCount.toLocaleString() }}</span>
      </div>

      <!-- In a figure, records with no usable value (e.g. subspecies = species name) get their own row,
           so the legend counts add up to the records on the map. -->
      <div
        v-if="isExportMode && colorPlan.missing > 0"
        class="legend-more legend-other legend-unknown"
        :style="{ fontSize: fontSize + 'px' }"
      >
        <span class="more-dot" :style="{ background: OTHER_COLOR }" />
        {{ unknownLegendLabel(dataStore.colorBy) }}
        <span class="more-count">{{ colorPlan.missing.toLocaleString() }}</span>
      </div>

      <!-- More indicator: coloured rows that do not fit; tap to scroll them. -->
      <button
        v-if="moreCount > 0 && !legendExpanded"
        type="button"
        class="legend-more legend-more--button"
        :style="{ fontSize: fontSize + 'px' }"
        title="Show all items"
        @click.stop="legendExpanded = true"
      >
        <span class="more-dot" />
        + {{ moreCount }} more
        <span v-if="morePointCount !== null" class="more-count">{{ morePointCount.toLocaleString() }}</span>
      </button>

      <!-- Collapse back to the fitted list once expanded. -->
      <button
        v-else-if="legendExpanded && hasOverflowItems"
        type="button"
        class="legend-more legend-more--button"
        :style="{ fontSize: fontSize + 'px' }"
        @click.stop="legendExpanded = false"
      >
        Show less
      </button>

      <div v-if="figure?.combined" class="legend-more legend-other" :style="{ fontSize: fontSize + 'px' }">
        <ShapeIcon class="legend-shape" shape="circle" :color="COMBINED_GROUP.color" :size="dotSize" :border-color="swatchBorder.color" :border-width="swatchBorder.width" />
        {{ COMBINED_GROUP.label }}
      </div>

      <div v-if="figure?.sizes?.length" class="legend-sizes legend-other" :style="{ fontSize: fontSize + 'px' }">
        <div class="legend-more legend-size-title">Records per marker</div>
        <div class="legend-size-row">
          <span v-for="tier in figure.sizes" :key="tier.records" class="legend-size">
            <svg class="legend-size-mark" :width="2 * tier.radius" :height="2 * tier.radius">
              <circle :cx="tier.radius" :cy="tier.radius" :r="tier.radius - figure.outline.width / 2" fill="none" :stroke="figure.outline.color" :stroke-width="figure.outline.width" />
            </svg>
            <span class="legend-label">{{ tier.label }}</span>
          </span>
        </div>
      </div>

      <div v-if="figure?.merged" class="legend-more legend-other legend-note" :style="{ fontSize: fontSize + 'px' }">Pies combine nearby sites</div>
    </div>

    <!-- Multi-directional resize zones (shown on hover) -->
    <template v-if="showEditUI">
      <div v-for="dir in resizeDirections" :key="dir"
           :class="['resize-zone', `resize-${dir}`]"
           :title="dir.length === 2 ? 'Drag to resize; Ctrl+drag to scale legend' : 'Drag to resize legend'"
           @mousedown.stop.prevent="startResize($event, dir)"
           @touchstart.stop.prevent="startResizeTouch($event, dir)">
        <span v-if="dir.length === 2" class="resize-scale-hint">Ctrl+drag to scale legend</span>
        <!-- Visual affordance for SE corner -->
        <svg v-if="dir === 'se'" viewBox="0 0 10 10" class="resize-icon">
          <path d="M 8 2 L 2 8 M 8 5 L 5 8 M 8 8 L 8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" />
        </svg>
      </div>
    </template>

    <!-- Group Style Popup -->
    <LegendGroupStylePopup
      :open="stylePopupState.open"
      :group-name="stylePopupState.groupName"
      :current-shape="legendStore.getGroupShape(stylePopupState.groupName)"
      :border-color="legendStore.speciesBorderColors[stylePopupState.groupName] || dataStore.mapStyle.borderColor"
      :position="stylePopupState.position"
      @close="closeGroupStylePopup"
      @update:shape="handleUpdateShape"
      @update:border-color="handleUpdateBorderColor"
    />
  </div>
</template>

<style scoped src="./legend-styles.css"></style>
