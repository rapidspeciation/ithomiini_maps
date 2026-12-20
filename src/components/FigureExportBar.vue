<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { AlertTriangle, Check, ChevronDown, Download, Frame, Layers, X } from 'lucide-vue-next'
import { imageExportDimensions, journalSizes } from '../utils/mapImageExport'

const props = defineProps({
  settings: { type: Object, required: true },
  mobile: Boolean,
  warning: String,
  download: Function,
  placeLegend: Function,
})
const emit = defineEmits(['close'])
const groups = ['Frame & Preset', 'Elements', 'Download']
const presets = {
  'one-column': '1-Col 85 mm', 'two-column': '2-Col 180 mm',
  '16:9': 'Slide 16:9', '1:1': 'Square 1:1', custom: 'Custom',
}
const options = {
  includeLegend: 'Legend', includeScaleBar: 'Scale Bar', includeNorthArrow: 'North Arrow',
  showNeatline: 'Neatline Frame', showCoordinates: 'Coord Grid', includeAttribution: 'Attribution',
}
const formats = { png: 'PNG', svg: 'Hybrid SVG', r: 'R ZIP' }
const panel = ref(null)
let trigger
onMounted(() => {
  trigger = document.activeElement
  panel.value.querySelector('button')?.focus({ preventScroll: true })
})
onUnmounted(() => trigger?.focus?.({ preventScroll: true }))
const active = ref(0)
const open = ref(true)
const busy = ref(false)
const error = ref('')
const s = computed(() => props.settings)
const dimensions = computed(() => {
  try { return imageExportDimensions(s.value) } catch { return null }
})
const readout = computed(() => {
  if (!dimensions.value) return 'Choose smaller, positive dimensions'
  const { width, height } = dimensions.value
  const mm = journalSizes[s.value.aspectRatio]
  const print = px => +(px * 25.4 / s.value.dpi).toFixed(1)
  return `${mm?.width ?? print(width)} × ${mm?.height ?? print(height)} mm · ${width} × ${height} px`
})
function selectPreset(key) {
  s.value.aspectRatio = key
  if (journalSizes[key]) s.value.dpi = 300
}
async function run(action) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await action()
    if (result?.occluded_sites) error.value = 'Some sites are still covered. Pan the map or reduce the scale.'
  } catch (e) { error.value = e.message }
  finally { busy.value = false }
}
</script>

<template>
  <aside ref="panel" class="figure" aria-label="Figure Export" @keydown.esc="emit('close')">
    <nav v-if="mobile" class="quick" aria-label="Figure preview">
      <button @click="emit('close')">Close</button>
      <button :aria-expanded="open" @click="open = !open">Customize</button>
      <select v-model="s.format" aria-label="Figure format">
        <option v-for="(label, key) in formats" :key="key" :value="key">{{ label }}</option>
      </select>
      <button class="primary" :disabled="busy || !dimensions" @click="run(download)">Download</button>
    </nav>
    <div v-if="!mobile || open" class="card">
      <header v-if="!mobile">
        <Frame :size="18" /> Figure Export
        <button aria-label="Close figure export" @click="emit('close')"><X :size="17" /></button>
      </header>
      <div v-else class="row">
        <button v-for="(name, i) in groups" :key="name" :aria-pressed="active === i" @click="active = i">{{ name }}</button>
      </div>
      <div class="scroll">
        <template v-for="(name, i) in groups" :key="name">
          <button v-if="!mobile" class="heading" :aria-expanded="active === i" @click="active = active === i ? -1 : i">
            <component :is="[Frame, Layers, Download][i]" :size="16" />{{ name }}
            <ChevronDown :size="16" />
          </button>
          <section v-if="active === i" :aria-label="name">
            <template v-if="i === 0">
              <div class="grid">
                <button v-for="(label, key) in presets" :key="key" :aria-pressed="s.aspectRatio === key" @click="selectPreset(key)">{{ label }}</button>
              </div>
              <div v-if="s.aspectRatio === 'custom'" class="row">
                <label>Width (px at 100 DPI)<input v-model.number="s.customWidth" type="number" min="100" /></label>
                <label>Height (px at 100 DPI)<input v-model.number="s.customHeight" type="number" min="100" /></label>
              </div>
              <div class="row">
                <button :aria-pressed="!s.journalLight" @click="s.journalLight = false">Match Map</button>
                <button :aria-pressed="s.journalLight" @click="s.journalLight = true">Journal Light</button>
              </div>
              <div class="row">
                <button v-for="dpi in [150, 300]" :key="dpi" :aria-pressed="s.dpi === dpi" @click="s.dpi = dpi">{{ dpi }} DPI</button>
              </div>
              <output>{{ readout }}</output>
            </template>
            <template v-else-if="i === 1">
              <div class="grid toggles">
                <button v-for="(label, key) in options" :key="key" :aria-pressed="s[key]" @click="s[key] = !s[key]">
                  <span><Check v-if="s[key]" :size="13" /></span>{{ label }}
                </button>
              </div>
              <div class="row">
                <label>Panel Badge<input v-model.trim="s.panelBadge" maxlength="2" placeholder="A" /></label>
                <label>Title<input v-model="s.title" maxlength="64" placeholder="Optional" /></label>
              </div>
              <label>Text &amp; Chrome Scale · {{ Math.round(s.uiScale * 100) }}%
                <input v-model.number="s.uiScale" type="range" min="0.7" max="1.6" step="0.05" />
              </label>
              <button :disabled="busy || !s.includeLegend" @click="run(placeLegend)">Auto-place Legend</button>
            </template>
            <template v-else>
              <div class="row">
                <button v-for="(label, key) in formats" :key="key" :aria-pressed="s.format === key" @click="s.format = key">{{ label }}</button>
              </div>
              <output>{{ readout }} · {{ s.dpi }} DPI</output>
              <small v-if="s.format === 'svg'">Editable layers for Illustrator or Inkscape</small>
            </template>
          </section>
        </template>
      </div>
      <footer v-if="!mobile || active === 2 || warning || error">
        <span v-if="error || warning" class="notice" role="status"><AlertTriangle :size="14" aria-hidden="true" />{{ error || warning }}</span>
        <button v-if="!mobile || active === 2" class="primary" :disabled="busy || !dimensions" @click="run(download)">
          <Download :size="16" />{{ busy ? 'Preparing…' : 'Download Figure' }} · {{ formats[s.format] }}
        </button>
      </footer>
    </div>
  </aside>
</template>

<style scoped>
.figure { flex: 0 0 320px; align-self: center; margin: 16px; color: var(--color-text-primary); font-size: 13px; }
.card, .quick { background: var(--color-bg-secondary); border: 1px solid var(--color-border-control); border-radius: 14px; box-shadow: var(--shadow-md); }
.card { display: flex; flex-direction: column; max-height: calc(100dvh - 32px); padding: 14px; }
.scroll { overflow: auto; overscroll-behavior: contain; }
header, button, .row, .quick { display: flex; align-items: center; gap: 6px; }
header { font-size: 16px; font-weight: 700; padding-bottom: 10px; }
header button, .heading svg:last-child { margin-left: auto; }
button, input, select { min-height: 34px; padding: 5px 8px; border: 1px solid var(--color-border-control); border-radius: 7px; background: var(--color-bg-primary); color: inherit; font: inherit; }
button, select { justify-content: center; font-size: 12px; font-weight: 600; cursor: pointer; }
button:disabled { opacity: .6; cursor: wait; }
button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--color-accent-text); outline-offset: -3px; }
button:enabled:hover, button[aria-pressed=true] { color: var(--color-accent-text); border-color: var(--color-accent); background: rgb(var(--color-accent-rgb) / .1); }
button:active { transform: translateY(1px); }
.heading { width: 100%; justify-content: start; background: transparent; border: 0; border-top: 1px solid var(--color-border); border-radius: 0; min-height: 44px; font-size: 13px; }
.heading[aria-expanded=true] svg:last-child { transform: rotate(180deg); }
section, footer { display: grid; gap: 12px; }
section { padding: 2px 0 14px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.grid button:last-child:nth-child(odd) { grid-column: 1 / -1; }
.row > *, select { flex: 1 1 auto; min-width: 0; }
.row label:first-child { flex-basis: 42%; }
.toggles button { justify-content: start; }
.toggles span { width: 15px; height: 15px; border: 1px solid currentColor; border-radius: 4px; }
label, output, small { color: var(--color-text-secondary); font-size: 12px; }
input { display: block; width: 100%; margin-top: 4px; color: var(--color-text-primary); accent-color: var(--color-accent); }
output, small { text-align: center; font-variant-numeric: tabular-nums; }
footer { border-top: 1px solid var(--color-border); padding-top: 12px; }
[role=status] { display: flex; align-items: center; gap: 7px; border: 1px solid var(--color-accent); background: rgb(var(--color-accent-rgb) / .08); color: var(--color-text-primary); font-size: 12px; font-weight: 500; padding: 7px 10px; border-radius: 8px; }
[role=status] svg { flex: none; color: var(--color-accent-text); }
.primary, .primary:enabled:hover { background: var(--color-accent); color: var(--color-on-accent); border: none; min-height: 44px; font-size: 13px; }
.primary:enabled:hover { background: var(--color-accent-hover); }
@media (max-width: 768px) {
  .figure { order: 2; flex: none; width: 100%; margin: 0; }
  .quick { position: absolute; top: var(--phone-top); left: var(--phone-left); right: var(--phone-right); z-index: 100; padding: 4px; gap: 3px; }
  .quick > * { padding: 4px; flex: 1 1 auto; }
  .card { max-height: 51dvh; border-radius: 18px 18px 0 0; gap: 10px; padding: 12px; }
  section { gap: 8px; padding-bottom: 2px; }
  button, input, select { min-width: 44px; min-height: 44px; }
  input { font-size: 16px; }
  .row > button { padding: 4px; }
}
</style>
