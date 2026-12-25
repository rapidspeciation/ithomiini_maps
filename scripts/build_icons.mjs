// Renders the app icons in public/icons/ from icon.svg with Playwright's Chromium: node scripts/build_icons.mjs
// The maskable and Apple icons are full squares (the system rounds them); the maskable mark keeps to the safe zone.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const folder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/icons')
const svg = await readFile(path.join(folder, 'icon.svg'), 'utf8')
const full = scale => svg.replace('rx="112"', '')
  .replace('<g id="mark">', `<g id="mark" transform="translate(256 256) scale(${scale}) translate(-256 -256)">`)

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
for (const [name, size, source] of [
  ['icon-192.png', 192, svg],
  ['icon-512.png', 512, svg],
  ['icon-maskable-512.png', 512, full(0.8)],
  ['apple-touch-icon.png', 180, full(0.92)],
]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${source}`)
  await page.screenshot({ path: path.join(folder, name), omitBackground: true })
  await page.close()
}
await browser.close()
