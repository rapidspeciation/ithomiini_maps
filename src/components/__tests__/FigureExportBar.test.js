// @vitest-environment happy-dom
import { createApp, reactive, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import FigureExportBar from '../FigureExportBar.vue'

let app
afterEach(() => app.unmount())

function mount(mobile = false) {
  const host = document.createElement('div')
  const settings = reactive({ aspectRatio: '16:9', dpi: 150, format: 'png', uiScale: 1, includeLegend: true })
  const download = vi.fn()
  const placeLegend = vi.fn()
  app = createApp(FigureExportBar, { settings, mobile, download, placeLegend, warning: 'Legend truncated' })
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
  await click('Frame & Preset')
  expect(host.querySelector('section')).toBeNull()
  await click('Download Figure · PNG')
  expect(download).toHaveBeenCalledOnce()
})

it('keeps mobile options when folded and exposes format, warnings and auto-placement', async () => {
  const { host, settings, click, placeLegend } = mount(true)
  await click('Elements')
  await click('Coord Grid')
  await click('North Arrow')
  await click('Auto-place Legend')
  expect(placeLegend).toHaveBeenCalledOnce()
  await click('Customize')
  expect(host.querySelector('section')).toBeNull()
  await click('Customize')
  expect(settings.showCoordinates && settings.includeNorthArrow).toBe(true)
  host.querySelector('.card .row button:last-child').click()
  await nextTick()
  await click('Hybrid SVG')
  expect(settings.format).toBe('svg')
  expect(host.textContent).toContain('Legend truncated')
})
