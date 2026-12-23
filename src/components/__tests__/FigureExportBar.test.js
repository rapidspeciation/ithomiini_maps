// @vitest-environment happy-dom
import { createApp, reactive, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import FigureExportBar from '../FigureExportBar.vue'

let app
afterEach(() => app.unmount())

function mount(mobile = false, props = {}) {
  const host = document.createElement('div')
  const settings = reactive({ aspectRatio: '16:9', dpi: 150, format: 'png', uiScale: 1, includeLegend: true })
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
  expect(host.querySelector('[role=status]').textContent).toContain('still covers some sites')
  expect(host.textContent).not.toContain('Suitability scale')
  app.unmount()
  const withSdm = mount(false, { suitability: true })
  // With a prediction the panel opens on Elements.
  await withSdm.click('Suitability scale')
  expect(withSdm.settings.includeSuitability).toBe(true)
})
