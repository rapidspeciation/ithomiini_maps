import { test, expect } from '@playwright/test'

test.describe('Mobile layout', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  test.beforeEach(async ({ page }, testInfo) => {
    // test.use above gives both projects the same phone; run it once, under the mobile project.
    test.skip(testInfo.project.name !== 'mobile', 'Same phone settings as the mobile project')
    await page.goto('./')
  })

  test('keeps the map visible and desktop sidebar closed', async ({ page }) => {
    await expect(page.locator('.map')).toBeVisible()
    await expect(page.locator('.sidebar').first()).not.toBeVisible()
    await expect(page.locator('.mobile-quick-bar')).toBeVisible()
  })

  test('opens and closes the mobile sidebar', async ({ page }) => {
    await page.locator('.mobile-menu-btn').click()
    await expect(page.locator('.mobile-sidebar-panel')).toBeVisible()
    await page.getByRole('button', { name: 'Close menu', exact: true }).click()
    await expect(page.locator('.mobile-sidebar-panel')).toHaveCount(0)
    await expect(page.locator('.mobile-quick-bar')).toBeVisible()
  })

  test('switches map and table from the quick controls', async ({ page }) => {
    const controls = page.locator('.mobile-quick-bar')
    await controls.getByRole('button', { name: 'Table', exact: true }).click()
    await expect(page.locator('.map')).not.toBeVisible()
    await controls.getByRole('button', { name: 'Map', exact: true }).click()
    await expect(page.locator('.map')).toBeVisible()
  })

  test('keeps one row of touch controls and clears Android browser insets after resize', async ({ page }) => {
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 28 } })
    await expect(page.locator('.legend-container')).toBeVisible()
    const buttons = page.locator('.mobile-quick-bar button')
    await expect(buttons).toHaveText(['Menu', 'Map', 'Table', 'Gallery', 'Search', 'Mimicry'])
    for (const [width, height] of [[390, 844], [390, 700], [360, 700]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect()
        const header = rect('.mobile-quick-bar')
        const legend = rect('.legend-container')
        const credits = rect('.maplibregl-ctrl-attrib')
        const ruler = rect('.maplibregl-ctrl-scale')
        const count = rect('.mobile-record-count')
        const tools = rect('.map-tools-button')
        const zoom = rect('.maplibregl-ctrl-zoom-in')
        return rect('.map').height === innerHeight - 28 &&
          Math.max(credits.bottom, legend.bottom) <= innerHeight - 38 &&
          (legend.right <= ruler.left || legend.bottom <= ruler.top) &&
          (legend.right <= credits.left || legend.bottom <= credits.top) &&
          header.bottom <= count.top && count.right < tools.left && tools.bottom <= zoom.top
      })).toBe(true)
      const boxes = await buttons.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))
      expect(boxes.every(b => b.y === boxes[0].y && b.width >= 40 && b.height >= 40 && b.right <= width)).toBe(true)
    }
  })

  test('offers secondary map controls on demand and restores the compass after rotation or tilt', async ({ page }) => {
    const tools = page.getByRole('button', { name: 'Map layers and tools' })
    await expect(page.locator('.maplibregl-ctrl-fullscreen')).toBeVisible()
    await expect(page.locator('.maplibregl-ctrl-compass')).toBeHidden()
    await expect(page.locator('.map-mode-switch')).toBeHidden()
    await tools.tap()
    await expect(page.locator('.mobile-record-count')).toBeHidden()
    await expect(page.getByRole('combobox', { name: 'Basemap' })).toBeVisible()
    await page.getByRole('radio', { name: 'Heatmap' }).tap()
    await page.keyboard.press('Escape')
    await expect(tools).toBeFocused()
    await expect(page.locator('.density-legend')).toBeVisible()
    await tools.tap()
    await page.getByRole('button', { name: 'Field sites', exact: true }).tap()
    await expect(page.locator('#field-sites-panel')).toBeVisible()
    await page.getByRole('button', { name: 'Collapse field sites' }).tap()
    await expect(tools).toBeVisible()
    await page.waitForFunction(() => document.querySelector('#app').__vue_app__._instance.setupState.mapRef)
    await page.evaluate(() => document.querySelector('#app').__vue_app__._instance.setupState.mapRef.setBearing(25))
    await expect(page.locator('.maplibregl-ctrl-compass')).toBeVisible()
    const compass = page.locator('.maplibregl-ctrl-compass')
    await compass.tap()
    await expect(compass).toBeHidden()
    await page.evaluate(() => document.querySelector('#app').__vue_app__._instance.setupState.mapRef.setPitch(35))
    await expect(compass).toBeVisible()
    await compass.tap()
    await expect(compass).toBeHidden()
    expect(await page.evaluate(() => document.querySelector('#app').__vue_app__._instance.setupState.mapRef.getPitch())).toBe(0)
  })

  test('selects and clears an area by touch and can cancel before drawing', async ({ page }) => {
    await page.waitForFunction(() => document.querySelector('#app').__vue_app__._instance.setupState.mapRef)
    const tools = page.getByRole('button', { name: 'Map layers and tools' })
    const select = page.getByRole('button', { name: 'Select area' })
    await tools.tap()
    await select.tap()
    await page.getByRole('button', { name: 'Cancel area selection' }).tap()
    await tools.tap()
    await select.tap()
    const session = await page.context().newCDPSession(page)
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 40, y: 180 }] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 225, y: 410 }] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await tools.tap()
    await page.getByRole('button', { name: 'Clear area' }).tap()
    await expect(page.locator('.mobile-record-count')).toBeVisible()
  })
})
