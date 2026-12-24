// @vitest-environment happy-dom
import { createApp, reactive, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import FigureExportBar from '../FigureExportBar.vue'

let app
afterEach(() => app.unmount())

function mount(mobile = false, props = {}) {
  const host = document.createElement('div')
  const settings = reactive({ aspectRatio: '16:9', dpi: 150, format: 'png', uiScale: 1, includeOccurrences: true, includeLegend: true })
  const download = vi.fn()
  const placeLegend = vi.fn()
  app = createApp(FigureExportBar, { settings, mobile, download, placeLegend, warning: 'Legend truncated', ...props })
  app.mount(host)
  const click = async label => {
    const button = [...host.querySelectorAll('button')].find(el => el.textContent.trim() === label)
    expect(button, label).toBeTruthy()
    button.click()
    await nextTick()
  }
  return { host, settings, click, download, placeLegend }
}

it('switches journal columns and DPI, then downloads through the pinned action', async () => {
  const { host, settings, click, download } = mount()
  await click('2-Col 180 mm')
  expect(host.textContent).toContain('180 × 120 mm · 2126 × 1417 px')
  await click('150 DPI')
  expect(host.textContent).toContain('1063 × 709 px')
  await click('1-Col 85 mm')
  expect(settings.dpi).toBe(300)
  await click('Journal Light')
  expect(settings.journalLight).toBe(true)
  await click('Download Figure · PNG')
  expect(download).toHaveBeenCalledOnce()
})

it('keeps mobile options when folded and exposes format, warnings and auto-placement', async () => {
  const { host, settings, click, placeLegend } = mount(true)
  await click('Elements')
  await click('Coordinates')
  await click('North arrow')
  await click('Auto-place Legend')
  expect(placeLegend).toHaveBeenCalledOnce()
  await click('Customize')
  expect(host.querySelector('section')).toBeNull()
  await click('Customize')
  expect(settings.showCoordinates && settings.includeNorthArrow).toBe(true)
  const format = host.querySelector('.quick select')
  format.value = 'svg'
  format.dispatchEvent(new Event('change'))
  await nextTick()
  expect(settings.format).toBe('svg')
  expect(host.textContent).toContain('Legend truncated')
})

it('frames the records, and offers the suitability scale only with a prediction on the map', async () => {
  const fitRecords = vi.fn(async () => ({ occluded_sites: 1 }))
  const { host, click } = mount(false, { fitRecords, warning: '' })
  await click('Elements')
  await click('Fit to records')
  await nextTick()
  expect(fitRecords).toHaveBeenCalledOnce()
  expect(host.querySelector('[role=status]').textContent).toContain('still covers 1 marker.')
  expect(host.textContent).not.toContain('Suitability scale')
  app.unmount()
  const withSdm = mount(false, { suitability: true })
  // With a prediction the panel opens on Elements.
  await withSdm.click('Suitability scale')
  expect(withSdm.settings.includeSuitability).toBe(true)
})

it('turns the occurrences and everything that describes them off together', async () => {
  const { host, settings, click } = mount(false, { suitability: true, outside: true, warning: '' })
  const button = label => [...host.querySelectorAll('button')].find(el => el.textContent.trim() === label)
  expect(host.textContent).toContain('Some records are outside the frame')
  await click('Occurrences')
  expect(settings.includeOccurrences).toBe(false)
  for (const label of ['Legend', 'Site labels']) expect(button(label).disabled, label).toBe(true)
  expect(button('Legend').getAttribute('aria-pressed')).toBe('false')
  expect(button('Suitability scale').disabled).toBe(false)
  expect(button('Fit to map')).toBeTruthy()
  expect(host.textContent).not.toContain('Some records are outside the frame')
  await click('Occurrences')
  // The legend comes back as it was.
  expect(settings.includeLegend).toBe(true)
  expect(button('Legend').getAttribute('aria-pressed')).toBe('true')
  expect(button('Fit to records')).toBeTruthy()
})

it('offers a half-page figure and a custom print size in millimetres', async () => {
  const { host, settings, click } = mount()
  await click('Half page 88 mm')
  expect(settings.aspectRatio).toBe('half-page')
  expect(host.textContent).toContain('88 × 73 mm · 1039 × 862 px')
  Object.assign(settings, { aspectRatio: 'custom', customUnit: 'mm', customWidthMm: 120, customHeightMm: 100 })
  await nextTick()
  expect(host.textContent).toContain('1417 × 1181 px')
})

it('offers the marker sizes only when markers are sized by their records', async () => {
  const { host, settings, click } = mount(false, { markerSizes: true })
  await click('Elements')
  await click('Marker size')
  expect(settings.includeMarkerSizes).toBe(true)
  app.unmount()
  const without = mount()
  await without.click('Elements')
  expect(without.host.textContent).not.toContain('Marker size')
  expect(host).toBeTruthy()
})
