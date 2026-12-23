import { test, expect } from '@playwright/test'

const none = { type: 'FeatureCollection', features: [] }
// A basemap with one place-name layer and an app-like symbol layer; tiles are empty.
const BASEMAP = {
  version: 8,
  sources: { carto: { type: 'vector', tiles: ['https://basemaps.cartocdn.com/{z}/{x}/{y}.pbf'], maxzoom: 14 }, own: { type: 'geojson', data: none } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#e0e8ed' } },
    { id: 'place_country', type: 'symbol', source: 'carto', 'source-layer': 'place', layout: {} },
    { id: 'place_hidden', type: 'symbol', source: 'carto', 'source-layer': 'place', layout: { visibility: 'none' } },
    { id: 'own_symbols', type: 'symbol', source: 'own', layout: {} },
  ],
}
const settle = page => page.evaluate(() => window.testApp.mapEngineRef.waitForVisualReady())
const visibility = page => page.evaluate(() => Object.fromEntries(['place_country', 'place_hidden', 'own_symbols']
  .map(id => [id, window.testApp.mapRef.getLayoutProperty(id, 'visibility') ?? 'visible'])))

let errors
test.beforeEach(async ({ page }) => {
  errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('https://basemaps.cartocdn.com/**', route => (route.request().url().endsWith('.pbf')
    ? route.fulfill({ status: 204 })
    : route.fulfill({ contentType: 'application/json', body: JSON.stringify(BASEMAP) })))
  await page.goto('./')
  await page.waitForFunction(() => {
    const app = document.querySelector('#app')?.__vue_app__
    const store = app?.config.globalProperties.$pinia._s.get('data')
    return app?._instance?.setupState.mapRef && store && !store.loading && store.allFeatures.length > 0
  })
  await page.evaluate(() => {
    const app = document.querySelector('#app').__vue_app__
    window.testApp = app._instance.setupState
    window.testStores = Object.fromEntries(app.config.globalProperties.$pinia._s)
    window.testStores.data.filters.species = ['Mechanitis polymnia']
  })
  await page.waitForTimeout(100)
  await page.waitForFunction(() => window.testApp.mapRef.loaded() && !window.testApp.mapRef.isMoving())
})
test.afterEach(() => expect(errors).toEqual([]))

const setFigure = (page, enabled) => page.evaluate(async on => {
  window.testStores.data.exportSettings.enabled = on
  await window.testApp.mapEngineRef.waitForVisualReady()
}, enabled)

test('basemap place names are hidden in a figure, also after a basemap switch, and come back', async ({ page }) => {
  const live = await visibility(page)
  expect(live).toEqual({ place_country: 'visible', place_hidden: 'none', own_symbols: 'visible' })
  const inFigure = { ...live, place_country: 'none' }
  await setFigure(page, true)
  expect(await visibility(page)).toEqual(inFigure)
  for (const journalLight of [false, true]) {
    await page.evaluate(value => { window.testStores.data.exportSettings.journalLight = value }, journalLight)
    await settle(page)
    await expect.poll(() => visibility(page)).toEqual(inFigure)
  }
  await setFigure(page, false)
  await expect.poll(() => visibility(page)).toEqual(live)
})

test('Occurrences takes markers and legend off the figure and brings both back without moving the map', async ({ page }) => {
  await setFigure(page, true)
  const seen = () => page.evaluate(async () => {
    await window.testApp.mapEngineRef.waitForVisualReady()
    const { markers } = await window.testApp.mapEngineRef.collectExportState()
    return { markers: markers.length, legend: document.querySelectorAll('.legend-container').length,
      center: window.testApp.mapRef.getCenter().toArray(), zoom: window.testApp.mapRef.getZoom() }
  })
  const toggle = on => page.evaluate(value => { window.testStores.data.exportSettings.includeOccurrences = value }, on)
  const before = await seen()
  expect(before.markers).toBeGreaterThan(3)
  expect(before.legend).toBe(1)
  await toggle(false)
  await page.waitForTimeout(300)
  expect(await seen()).toEqual({ ...before, markers: 0, legend: 0 })
  await toggle(true)
  await page.waitForTimeout(300)
  expect(await seen()).toEqual(before)
  // A figure closed without occurrences leaves the live map whole.
  await toggle(false)
  await setFigure(page, false)
  await expect(page.locator('.legend-container')).toHaveCount(1)
})

test('the panel says when records are outside the frame, until they are fitted', async ({ page }) => {
  test.skip(test.info().project.name === 'mobile', 'the phone panel opens folded')
  await page.getByRole('button', { name: 'Figure Export' }).click()
  const notice = page.getByText('Some records are outside the frame')
  await page.evaluate(() => window.testApp.mapRef.jumpTo({ center: [-60, -5], zoom: 7 }))
  await page.getByRole('button', { name: 'Elements' }).click()
  await expect(notice).toBeVisible()
  await page.getByRole('button', { name: 'Fit to records' }).click()
  await expect(notice).toHaveCount(0)
})

test('borders come from the app itself', async ({ page }) => {
  const own = page.waitForResponse(/geo\/countries\.json$/)
  await setFigure(page, true)
  await page.evaluate(() => { window.testStores.data.exportSettings.includeBorders = true })
  expect((await own).ok()).toBe(true)
  await page.waitForFunction(() => window.testApp.mapRef.getLayer('country-boundaries-line'))
})

test('missing borders give a warning', async ({ page }) => {
  await page.route(/geo\/countries\.json$/, route => route.fulfill({ status: 404, body: '' }))
  await setFigure(page, true)
  await page.evaluate(() => { window.testStores.data.exportSettings.includeBorders = true })
  await page.waitForFunction(() => window.testApp.figureWarning.includes('Borders could not load'))
})

test('a figure can zoom out further than the live map, so a phone frame holds what a laptop frame does', async ({ page }) => {
  await setFigure(page, true)
  const zoom = () => page.evaluate(() => window.testApp.mapRef.getZoom())
  await page.evaluate(() => window.testApp.mapRef.jumpTo({ center: [-65, -5], zoom: 1.7 }))
  expect(await zoom()).toBeCloseTo(1.7, 3)
  await setFigure(page, false)
  expect(await zoom()).toBeGreaterThanOrEqual(2)
  expect(await page.evaluate(() => window.testApp.mapRef.getMinZoom())).toBe(2)
})
