import { test, expect } from '@playwright/test'

async function ensureFiltersOpen(page, isMobile) {
  if (!isMobile) return
  const toggle = page.locator('.plant-guide button.filters-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click()
  }
  await expect(page.locator('#host-plant-filters')).toBeVisible()
}

async function closeFiltersIfMobile(page, isMobile) {
  if (!isMobile) return
  const toggle = page.locator('.plant-guide button.filters-toggle')
  if ((await toggle.getAttribute('aria-expanded')) === 'true') {
    await toggle.click()
  }
}

async function pickTaxon(page, query, expectedText) {
  const input = page.locator('.plant-guide .picker input[inputmode="search"]')
  await input.click()
  await input.fill(query)
  const option = page.locator('.plant-guide .picker button[data-option]').filter({ hasText: expectedText }).first()
  await expect(option).toBeVisible()
  await option.click()
}

test.describe('Native Host Plants view', () => {
  test('routes via ?view=hostplants, ?view=hostguide alias, and Sidebar Plants button', async ({ page, isMobile }) => {
    await page.goto('./?view=hostplants')
    await expect(page.locator('section.plant-guide')).toBeVisible()
    await expect(page.locator('[data-result-title]')).toContainText('Mechanitis polymnia')

    // Backward-compatible ?view=hostguide alias canonicalizes to ?view=hostplants.
    await page.goto('./?view=hostguide')
    await expect(page.locator('section.plant-guide')).toBeVisible()
    await expect(page).toHaveURL(/[?&]view=hostplants(&|$)/)

    // Sidebar Plants button works on desktop and inside the mobile menu.
    await page.goto('./')
    await expect(page.locator('.maplibregl-canvas')).toBeVisible()
    if (isMobile) {
      await page.locator('.mobile-menu-btn').click()
      await expect(page.locator('.mobile-sidebar-panel')).toBeVisible()
    }
    const sidebar = page.locator('.sidebar:visible')
    await sidebar.getByRole('button', { name: 'Host Plants' }).click()
    await expect(page.locator('section.plant-guide')).toBeVisible()
    await expect(page).toHaveURL(/[?&]view=hostplants(&|$)/)
  })

  test('cross-links from Species panel, Table row, and Map popup including clicking the same butterfly twice', async ({ page, isMobile }) => {
    // 1) Species summary cross-link + clicking the same butterfly twice.
    await page.goto('./?species=Mechanitis%20polymnia')
    await expect(page.locator('.maplibregl-canvas')).toBeVisible()
    if (isMobile) await page.locator('.mobile-menu-btn').click()
    const summaryLink = page.locator('.sidebar:visible .species-summary button.host-plants-link').first()
    await expect(summaryLink).toBeVisible({ timeout: 15000 })
    await summaryLink.click()
    await expect(page.locator('section.plant-guide')).toBeVisible()
    await expect(page.locator('[data-result-title]')).toContainText('Mechanitis polymnia')

    // Switch away to a different butterfly, then go back to Map and click the SAME butterfly link a second time.
    await pickTaxon(page, 'Dione vanillae', 'Dione vanillae')
    await expect(page.locator('[data-result-title]')).toContainText('Dione vanillae')
    if (isMobile) {
      await page.locator('.mobile-quick-bar').getByRole('button', { name: 'Map', exact: true }).click()
      await page.locator('.mobile-menu-btn').click()
    } else {
      await page.locator('.sidebar:visible .view-toggle').getByRole('button', { name: 'Map' }).click()
    }
    await expect(summaryLink).toBeVisible({ timeout: 15000 })
    await summaryLink.click()
    await expect(page.locator('[data-result-title]')).toContainText('Mechanitis polymnia')

    // 2) Map popup cross-link (desktop — click a rendered occurrence site on points-layer).
    if (!isMobile) {
      await page.locator('.sidebar:visible .view-toggle').getByRole('button', { name: 'Map' }).click()
      await expect(page.locator('.maplibregl-canvas')).toBeVisible()
      // What App.vue provides to its children: Vue keeps app._instance only in development builds.
      await page.waitForFunction(() => {
        const map = document.querySelector('#app')?._vnode?.component?.provides.mapRef.value
        if (!map || !map.getLayer('points-layer') || !map.loaded()) return false
        const features = map.queryRenderedFeatures({ layers: ['points-layer'] })
        return features.length > 0
      }, { timeout: 15000 })
      const clickPoint = await page.evaluate(() => {
        const map = document.querySelector('#app')._vnode.component.provides.mapRef.value
        const canvas = map.getCanvas()
        const rect = canvas.getBoundingClientRect()
        const features = map.queryRenderedFeatures({ layers: ['points-layer'] })
        const candidates = features
          .map(f => ({ p: map.project(f.geometry.coordinates) }))
          .filter(({ p }) => p.x > 60 && p.x < rect.width - 60 && p.y > 60 && p.y < rect.height - 60)
        // Prefer a point away from the bottom-left legend and top-right controls.
        const centered = candidates.find(({ p }) => p.x > 240 && p.x < rect.width - 140 && p.y > 100 && p.y < rect.height - 180)
        const chosen = centered || candidates[0]
        return chosen ? { x: rect.left + chosen.p.x, y: rect.top + chosen.p.y } : null
      })
      expect(clickPoint).not.toBeNull()
      await page.mouse.click(clickPoint.x, clickPoint.y)
      const popup = page.locator('.maplibregl-popup').first()
      await expect(popup).toBeVisible({ timeout: 10000 })
      const speciesRow = popup.locator('button.species-row').first()
      if (await speciesRow.isVisible()) {
        await speciesRow.click()
      }
      const popupLink = popup.locator('button.host-plants-link').first()
      await expect(popupLink).toBeVisible({ timeout: 10000 })
      await popupLink.click()
      await expect(page.locator('section.plant-guide')).toBeVisible()
      await expect(page.locator('[data-result-title]')).toContainText('Mechanitis polymnia')
    }

    // 3) Table row cross-link (from DataTable Species / Host Plants sub-table).
    await page.goto('./?view=table')
    const hostPlantsTab = page.locator('main').getByRole('button', { name: 'Host Plants', exact: true })
    await expect(hostPlantsTab).toBeVisible({ timeout: 15000 })
    await hostPlantsTab.click()
    const tableLink = page.locator('table button.host-plants-link').first()
    await expect(tableLink).toBeVisible({ timeout: 15000 })
    const ariaLabel = await tableLink.getAttribute('aria-label')
    const expectedButterfly = ariaLabel?.match(/of\s+(.+)$/)?.[1]
    expect(expectedButterfly).toBeTruthy()
    await tableLink.click()
    await expect(page.locator('section.plant-guide')).toBeVisible()
    await expect(page.locator('[data-result-title]')).toContainText(expectedButterfly)
  })

  test('Mode 1 bidirectional lookup: synonym search, deduplication, 5-tier badges, calm Datura stramonium, and Show on map rules', async ({ page, isMobile }) => {
    await page.goto('./?view=hostplants')
    await expect(page.locator('section.plant-guide')).toBeVisible()
    await expect(page.locator('[data-result-title]')).toContainText('Mechanitis polymnia')

    // 5-tier filter controls: 3 default-ON, 2 default-OFF.
    await ensureFiltersOpen(page, isMobile)
    const tiers = page.locator('#host-plant-filters button.tier')
    await expect(tiers).toHaveCount(5)
    await expect(page.locator('#host-plant-filters button[data-tier="field_vouchered"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#host-plant-filters button[data-tier="primary_verified"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#host-plant-filters button[data-tier="catalogue_record"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#host-plant-filters button[data-tier="captive_experimental"]')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('#host-plant-filters button[data-tier="needs_verification"]')).toHaveAttribute('aria-pressed', 'false')
    await closeFiltersIfMobile(page, isMobile)

    // Plant deduplication + expandable multi-source provenance on Solanum jamaicense.
    const jamaicense = page.locator('article.host-card[data-host="Solanum jamaicense"]')
    await expect(jamaicense).toHaveCount(1)
    const sourcesBtn = jamaicense.locator('button.sources-toggle')
    await expect(sourcesBtn).toContainText(/\d+ sources/)
    await sourcesBtn.click()
    await expect(sourcesBtn).toHaveAttribute('aria-expanded', 'true')
    expect(await jamaicense.locator('ul.sources > li.source').count()).toBeGreaterThanOrEqual(2)

    // Datura stramonium on all 3 butterflies (assoc_0572, assoc_0500, assoc_0714):
    // calmly under Authoritative catalogue with ZERO doubtful / Needs check scare badges.
    for (const butterflyName of ['Mechanitis polymnia', 'Mechanitis lysimnia', 'Pagyris euryanassa']) {
      if (butterflyName !== 'Mechanitis polymnia') {
        await pickTaxon(page, butterflyName, butterflyName)
        await expect(page.locator('[data-result-title]')).toContainText(butterflyName)
      }
      const datura = page.locator('article.host-card[data-host="Datura stramonium"]')
      await expect(datura).toHaveCount(1)
      await expect(datura).toHaveClass(/tier-catalogue-record/)
      await expect(datura).toContainText('Authoritative catalogue')
      // The drawer too: its source notes once said "without a doubt mark".
      await datura.locator('button.sources-toggle').click()
      await expect(datura.locator('ul.sources > li.source').first()).toBeVisible()
      await expect(datura.locator('ul.sources')).toContainText(/Beccaloni|Drummond/)
      expect(await datura.innerText()).not.toMatch(/doubt|needs? (check|verification)|HOSTS IDs|raw location|ledger/i)
    }

    // Synonym alias search: Agraulis vanillae -> Dione vanillae.
    const input = page.locator('.plant-guide .picker input[inputmode="search"]')
    await input.click()
    await input.fill('Agraulis vanillae')
    const aliasOption = page.locator('.plant-guide .picker button[data-option]').filter({ hasText: 'Dione vanillae' }).first()
    await expect(aliasOption).toBeVisible()
    await expect(aliasOption).toContainText('Old name: Agraulis vanillae')
    await aliasOption.click()
    await expect(page.locator('[data-result-title]')).toContainText('Dione vanillae')

    // Passiflora lutea (occurrence_count == 0) must NOT have "Show on map".
    const lutea = page.locator('article.host-card[data-host="Passiflora lutea"]')
    await expect(lutea).toHaveCount(1)
    await expect(lutea.locator('button.show-map')).toHaveCount(0)

    // Genus & family records (Solanum genus, Solanaceae family) must NOT have "Show on map".
    await pickTaxon(page, 'Mechanitis polymnia', 'Mechanitis polymnia')
    await ensureFiltersOpen(page, isMobile)
    await page.locator('#host-plant-filters select[data-filter="rank"]').selectOption('genus')
    await closeFiltersIfMobile(page, isMobile)
    const solanumGenus = page.locator('article.host-card[data-host="Solanum"]')
    await expect(solanumGenus).toHaveCount(1)
    await expect(solanumGenus.locator('button.show-map')).toHaveCount(0)

    await ensureFiltersOpen(page, isMobile)
    await page.locator('#host-plant-filters select[data-filter="rank"]').selectOption('family')
    await closeFiltersIfMobile(page, isMobile)
    const solanaceae = page.locator('article.host-card[data-host="Solanaceae"]')
    await expect(solanaceae).toHaveCount(1)
    await expect(solanaceae.locator('button.show-map')).toHaveCount(0)

    // Solanum betaceum on Mechanitis menapis (needs Captive / Experimental ON) HAS "Show on map".
    await ensureFiltersOpen(page, isMobile)
    await page.locator('#host-plant-filters select[data-filter="rank"]').selectOption('')
    await page.locator('#host-plant-filters button[data-tier="captive_experimental"]').click()
    await closeFiltersIfMobile(page, isMobile)
    await pickTaxon(page, 'Mechanitis menapis', 'Mechanitis menapis')
    await expect(page.locator('[data-result-title]')).toContainText('Mechanitis menapis')
    const betaceum = page.locator('article.host-card[data-host="Solanum betaceum"]')
    await expect(betaceum).toHaveCount(1)
    const showMapBtn = betaceum.locator('button.show-map')
    await expect(showMapBtn).toBeVisible()
    await showMapBtn.click()
    await expect(page.locator('.maplibregl-canvas')).toBeVisible()
    await expect(page).toHaveURL(/hp_taxa=species_solanum_betaceum/)
  })

  test('Mode 2 reverse lookup: genus quick chips, reselecting Solanum with genus-only active, and family rollup', async ({ page }) => {
    await page.goto('./?view=hostplants')
    await expect(page.locator('section.plant-guide')).toBeVisible()
    await page.locator('[data-mode-button="plant"]').click()
    await expect(page.locator('[data-result-title]')).toContainText('Solanum')

    // Genus-only toggle, then re-clicking the Solanum quick chip resets back to All Solanum!
    const ownBtn = page.locator('button[data-rollup="own"]')
    const allBtn = page.locator('button[data-rollup="all"]')
    await expect(allBtn).toHaveAttribute('aria-pressed', 'true')
    await ownBtn.click()
    await expect(ownBtn).toHaveAttribute('aria-pressed', 'true')
    await page.locator('.genera button[data-genus="Solanum"]').click()
    await expect(allBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(ownBtn).toHaveAttribute('aria-pressed', 'false')

    // Click another quick chip (Passiflora) then roll up to its parent family (Passifloraceae).
    await page.locator('.genera button[data-genus="Passiflora"]').click()
    await expect(page.locator('[data-result-title]')).toContainText('Passiflora')
    await page.locator('button[data-parent="family"]').click()
    await expect(page.locator('[data-result-title]')).toContainText('Passifloraceae')
    expect(await page.locator('section.tier-group').count()).toBeGreaterThanOrEqual(1)
    expect(await page.locator('article.butterfly-row').count()).toBeGreaterThan(0)
  })

  test('EN <-> ES language switch updates both modes and the photo lightbox', async ({ page, isMobile }) => {
    await page.goto('./?view=hostplants')
    await expect(page.locator('section.plant-guide')).toBeVisible()

    // Switch to Spanish
    await page.locator('button[data-locale="es"]').click()
    await expect(page.locator('section.plant-guide')).toHaveAttribute('lang', 'es')
    await ensureFiltersOpen(page, isMobile)
    await expect(page.locator('#host-plant-filters button[data-tier="field_vouchered"]')).toContainText('Campo / Voucher')
    await expect(page.locator('#host-plant-filters button[data-tier="catalogue_record"]')).toContainText('Catálogo autorizado')
    await closeFiltersIfMobile(page, isMobile)

    // Check Spanish in Mode 2
    await page.locator('[data-mode-button="plant"]').click()
    await expect(page.locator('button[data-rollup="own"]')).toContainText('Solo registros de género')

    // Back to Mode 1 and check Spanish in the real Lightbox
    await page.locator('[data-mode-button="butterfly"]').click()
    const datura = page.locator('article.host-card[data-host="Datura stramonium"]')
    await datura.locator('button[data-photos]').click()
    const dialog = page.locator('.plant-lightbox[role="dialog"]')
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAttribute('lang', 'es')
    await expect(dialog.locator('.counter')).toContainText(/Foto \d+ de \d+/)
    await expect(dialog.getByRole('button', { name: 'Foto siguiente' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)

    // Switch back to English
    await page.locator('button[data-locale="en"]').click()
    await expect(page.locator('section.plant-guide')).toHaveAttribute('lang', 'en')
  })

  test('a "Host plants (N)" link opens on N plants, also for a butterfly with only evidence that is off at first', async ({ page, isMobile }) => {
    for (const [butterfly, plants] of [['Podotricha telesiphe', 23], ['Mechanitis polymnia', 54]]) {
      await page.goto(`./?species=${encodeURIComponent(butterfly)}`)
      await expect(page.locator('.maplibregl-canvas')).toBeVisible()
      if (isMobile) await page.locator('.mobile-menu-btn').click()
      const link = page.locator('.sidebar:visible .species-summary button.host-plants-link').first()
      await expect(link).toContainText(`Host plants (${plants})`, { timeout: 15000 })
      await link.click()
      await expect(page.locator('[data-result-title]')).toContainText(butterfly)
      await expect(page.locator('.taxon-head')).toContainText(`${plants} plants`)
      await expect(page.locator('article.host-card')).toHaveCount(plants)
    }
  })

  test('the atlas gallery keeps its plant while the photo viewer reads more photos', async ({ page, isMobile }) => {
    test.setTimeout(60000)
    await page.goto('./')
    await expect(page.locator('.maplibregl-canvas')).toBeVisible()
    const opener = isMobile ? page.locator('.mobile-quick-bar').getByRole('button', { name: /Gallery/ })
      : page.locator('.sidebar:visible .quick-actions').getByRole('button', { name: /Gallery/ })
    await opener.click()
    await page.getByRole('button', { name: 'Host Plants', exact: true }).filter({ visible: true }).last().click()
    const enlarge = page.locator('img.gallery-image[aria-label^="Enlarge"]').first()
    await expect(enlarge).toBeVisible({ timeout: 20000 })
    await enlarge.press('Enter')
    const dialog = page.locator('.plant-lightbox[role="dialog"]')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.strip button.thumb:not(.more)').nth(3)).toBeVisible({ timeout: 15000 })
    const plant = await dialog.locator('h2').innerText()
    const counter = dialog.locator('.counter')
    const [, first, total] = (await counter.innerText()).match(/^Photo (\d+) of (\d+)$/)
    // The same dialog has to stay: the viewer once reopened itself on another plant, without end.
    await dialog.evaluate(element => { element.dataset.opened = 'once' })
    for (let step = 1; step <= 3; step++) {
      await dialog.locator('button.next').click()
      await expect(counter).toHaveText(`Photo ${Number(first) + step} of ${total}`)
    }
    await page.waitForTimeout(2500)
    await expect(dialog).toHaveAttribute('data-opened', 'once')
    await expect(dialog.locator('h2')).toHaveText(plant)
    await expect(counter).toHaveText(`Photo ${Number(first) + 3} of ${total}`)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })

  test('Multi-photo lightbox regression guard: real component pair, stepping, keyboard, strip, zoom, contain, Escape & mobile Back', async ({ page, isMobile }) => {
    await page.goto('./?view=hostplants')
    await expect(page.locator('section.plant-guide')).toBeVisible()

    const datura = page.locator('article.host-card[data-host="Datura stramonium"]')
    const thumbBtn = datura.locator('button[data-photos]')
    await expect(thumbBtn).toBeVisible()
    await thumbBtn.click()

    const dialog = page.locator('.plant-lightbox[role="dialog"]')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('h2')).toContainText('Datura stramonium')

    // Wait for gallery shard page 1 to load (N > 1 photos).
    const counter = dialog.locator('.counter')
    await expect(counter).toHaveText(/Photo \d+ of \d+/, { timeout: 15000 })
    await expect.poll(async () => {
      const txt = await counter.innerText()
      const m = txt.match(/Photo (\d+) of (\d+)/)
      return m ? Number(m[2]) : 0
    }, { timeout: 15000 }).toBeGreaterThan(1)

    // Wait for strip thumbnails to populate (multiple slides loaded).
    const stripButtons = dialog.locator('.strip button.thumb:not(.more)')
    await expect.poll(() => stripButtons.count(), { timeout: 15000 }).toBeGreaterThan(3)

    // Verified license badge, creator, and clickable observation link.
    await expect(dialog.locator('.facts .license')).toBeVisible()
    await expect(dialog.locator('.facts .license')).toContainText(/CC0|CC BY/)
    await expect(dialog.locator('.facts [data-fact="creator"]')).toBeVisible()
    const obsLink = dialog.locator('.facts a.record[href]')
    await expect(obsLink).toBeVisible()
    expect(await obsLink.getAttribute('href')).toMatch(/^https?:\/\//)

    // Verify object-fit: contain AND that the photo box stays strictly contained inside .stage (uncropped).
    const photo = dialog.locator('.photo-layer img.photo')
    await expect(photo).toBeVisible()
    expect(await photo.evaluate(el => getComputedStyle(el).objectFit)).toBe('contain')
    const [stageBox, photoBox] = await Promise.all([dialog.locator('.stage').boundingBox(), photo.boundingBox()])
    expect(stageBox).not.toBeNull()
    expect(photoBox).not.toBeNull()
    expect(photoBox.width).toBeLessThanOrEqual(stageBox.width + 1)
    expect(photoBox.height).toBeLessThanOrEqual(stageBox.height + 1)

    // Next button must be >= 44x44 px.
    const nextBtn = dialog.locator('button.next')
    const nextBox = await nextBtn.boundingBox()
    expect(nextBox).not.toBeNull()
    expect(nextBox.width).toBeGreaterThanOrEqual(44)
    expect(nextBox.height).toBeGreaterThanOrEqual(44)

    // Jump to slide 1 first so we have deterministic starting index 0.
    await stripButtons.first().click()
    await expect(counter).toContainText(/^Photo 1 of /)
    const slide1Src = await photo.getAttribute('src')
    const slide1Href = await obsLink.getAttribute('href')

    // Click Next -> Photo 2, src/metadata update.
    await nextBtn.click()
    await expect(counter).toContainText(/^Photo 2 of /)
    const slide2Src = await photo.getAttribute('src')
    expect(slide2Src).not.toBe(slide1Src)

    // Press ArrowRight -> Photo 3.
    await page.keyboard.press('ArrowRight')
    await expect(counter).toContainText(/^Photo 3 of /)
    const slide3Src = await photo.getAttribute('src')
    expect(slide3Src).not.toBe(slide2Src)

    // Press ArrowLeft -> back to Photo 2.
    await page.keyboard.press('ArrowLeft')
    await expect(counter).toContainText(/^Photo 2 of /)

    // Click thumbnail strip item #4 -> Photo 4.
    await stripButtons.nth(3).click()
    await expect(counter).toContainText(/^Photo 4 of /)
    const slide4Href = await obsLink.getAttribute('href')
    expect(slide4Href).toBeTruthy()
    expect(await photo.getAttribute('src')).not.toBe(slide1Src)
    // Verify metadata link updates across slides (at least one differs from slide 1).
    expect(slide4Href !== slide1Href || slide3Src !== slide1Src).toBe(true)

    // Zoom in (+) and Reset.
    const zoomOutput = dialog.locator('.zoom output')
    await expect(zoomOutput).toHaveText('100%')
    await dialog.getByRole('button', { name: 'Zoom in' }).click()
    await expect.poll(async () => Number((await zoomOutput.innerText()).replace('%', ''))).toBeGreaterThan(100)
    await dialog.getByRole('button', { name: 'Reset' }).click()
    await expect(zoomOutput).toHaveText('100%')

    // Escape closes & restores focus to trigger thumbnail button.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(thumbBtn).toBeFocused()

    // Mobile/browser Back closes open lightbox without leaving ?view=hostplants.
    await thumbBtn.click()
    await expect(dialog).toBeVisible()
    await page.goBack()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('section.plant-guide')).toBeVisible()
    if (isMobile) {
      await expect(page).toHaveURL(/[?&]view=hostplants(&|$)/)
    }
  })
})
