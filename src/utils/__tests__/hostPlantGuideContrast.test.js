// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { themes } from '../../themes/presets'
import { EVIDENCE_TIERS, tierClass } from '../hostPlantTiers'

// The host-plant colours of index.css in all ten states: five palettes, light and dark.
const css = readFileSync(resolve(import.meta.dirname, '../../index.css'), 'utf8')
const block = selector => {
  const found = new RegExp(`${selector}[^{}]*\\{([^}]*)\\}`).exec(css)
  if (!found) throw new Error(`no block for ${selector}`)
  return Object.fromEntries([...found[1].matchAll(/--([a-z-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]))
}
const shared = { light: block(':root,\\s*\\[data-mode="light"\\]\\s*'), dark: block('\\n\\[data-mode="dark"\\]\\s*') }

const colour = (value, tokens) => {
  const name = /^var\(--([a-z-]+)\)$/.exec(value)?.[1]
  if (name) return colour(tokens[name], tokens)
  if (/^#[0-9a-f]{6}$/i.test(value)) return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16)).concat(1)
  const parts = value.match(/[\d.]+/g)?.map(Number)
  if (!/^rgba?\(/.test(value) || parts.length < 3) throw new Error(`not a colour: ${value}`)
  return [...parts.slice(0, 3), parts[3] ?? 1]
}
const over = (top, base) => [0, 1, 2].map(i => top[i] * top[3] + base[i] * (1 - top[3])).concat(1)
const luminance = rgb => rgb.slice(0, 3).map(v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
const contrast = (a, b) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}
const SURFACES = ['color-bg-primary', 'color-bg-secondary', 'color-bg-tertiary']
const states = Object.keys(themes).flatMap(palette => ['light', 'dark'].map(mode => [palette, mode]))

describe('host-plant colours', () => {
  it('covers ten states', () => expect(states).toHaveLength(10))

  it.each(states)('are readable in %s %s', (palette, mode) => {
    const tokens = { ...shared[mode], ...block(`\\[data-theme="${palette}"\\]\\[data-mode="${mode}"\\]`) }
    const failures = []
    for (const surface of SURFACES) {
      const base = colour(tokens[surface], tokens)
      const check = (name, fg, bg, bar) => {
        const value = contrast(over(fg, bg), bg)
        if (value < bar) failures.push(`${name} on ${surface}: ${value.toFixed(2)} < ${bar}`)
      }
      for (const { key } of EVIDENCE_TIERS) {
        const tier = block(`\\.${tierClass(key)}\\s*`)
        const text = colour(tier['tier-color'], tokens)
        check(key, text, over(colour(tier['tier-fill'], tokens), base), 4.5)
        check(`${key} edge`, text, base, 3)
      }
      for (const name of ['color-text-primary', 'color-text-secondary', 'color-text-muted', 'color-accent-text']) check(name, colour(tokens[name], tokens), base, 4.5)
      for (const name of ['color-success-text', 'color-tier-verify']) check(name, colour(tokens[name], tokens), base, 4.5)
      // The chosen name in the guide's list, and its pressed buttons.
      const chosen = over(colour(tokens['color-accent-subtle'], tokens), base)
      for (const name of ['color-text-primary', 'color-accent-text']) check(`${name} when chosen`, colour(tokens[name], tokens), chosen, 4.5)
      for (const name of ['color-border-control', 'color-focus']) check(name, colour(tokens[name], tokens), base, 3)
    }
    check2(failures, tokens)
    expect(failures).toEqual([])
  })
  function check2(failures, tokens) {
    const value = contrast(colour(tokens['color-on-accent'], tokens), colour(tokens['color-accent'], tokens))
    if (value < 4.5) failures.push(`color-on-accent: ${value.toFixed(2)}`)
  }

  it.each(['light', 'dark'])('never give a catalogue or captive record a warning colour (%s)', mode => {
    const of = key => colour(block(`\\.${tierClass(key)}\\s*`)['tier-color'], shared[mode]).join()
    const warnings = [shared[mode]['color-warning-text'], shared[mode]['color-danger-text']].map(value => colour(value, shared[mode]).join())
    expect(warnings).not.toContain(of('catalogue_record'))
    expect(warnings).not.toContain(of('captive_experimental'))
    expect(new Set(EVIDENCE_TIERS.map(({ key }) => of(key))).size).toBe(5)
  })
})
