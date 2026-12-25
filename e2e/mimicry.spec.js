import { test, expect } from '@playwright/test'

test('browses ranked covers and keeps the filter controls in view', async ({ page, isMobile }) => {
  if (isMobile) {
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 12, bottom: 28 } })
    await page.setViewportSize({ width: 390, height: 700 })
  }
  await page.goto('./')
  await page.locator(isMobile ? '.mobile-quick-bar button' : '.sidebar .action-btn')
    .filter({ hasText: 'Mimicry' }).click()
  const cards = page.locator('.ring-card')
  await expect(cards).toHaveCount(72)
  const agnosia = cards.filter({ hasText: 'Agnosia' })
  await expect(agnosia.locator('.species-name')).toHaveText('Pteronymia andreas')
  await agnosia.getByTitle('Next species').click()
  await expect(agnosia.locator('.species-name')).toHaveText('Episcada salvinia')
  await expect(page.locator('.btn-clear')).toBeDisabled()
  await expect(cards.filter({ hasText: 'Hermathena' })).toContainText('Photos only')
  const notLoaded = cards.filter({ hasText: 'Vestilla' })
  await expect(notLoaded).toContainText('Not in loaded sources')
  await notLoaded.click()
  await expect(page.locator('.btn-clear')).toBeDisabled()
  await cards.filter({ hasText: 'Theudelinda' }).locator('.ring-toggle').press('Space')
  await expect(page.locator('.btn-clear')).toBeEnabled()
  if (isMobile) {
    await page.setViewportSize({ width: 390, height: 640 })
    await expect.poll(() => page.evaluate(() => {
      const grid = document.querySelector('.ring-sections')
      const header = document.querySelector('.selector-header').getBoundingClientRect()
      const footer = document.querySelector('.selector-footer').getBoundingClientRect()
      const columns = getComputedStyle(document.querySelector('.ring-grid')).gridTemplateColumns
      return columns.split(' ').length === 2 && grid.scrollWidth === grid.clientWidth &&
        grid.scrollTop > 0 && header.top >= 12 && footer.bottom <= innerHeight - 28 &&
        grid.getBoundingClientRect().bottom <= footer.top
    })).toBe(true)
  }
  await page.locator('.btn-clear').click()
  await expect(page.locator('.mimicry-selector')).toBeHidden()
})
