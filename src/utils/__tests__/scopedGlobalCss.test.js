// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const srcRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))

function walkVueFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      walkVueFiles(full, out)
    } else if (entry.endsWith('.vue')) {
      out.push(full)
    }
  }
  return out
}

it('forbids trailing selectors after :global(...) in <style scoped> blocks', () => {
  // Vue's scoped CSS compiler drops any selector trailing :global(...), turning
  // `:global([data-mode="light"]) .foo` into a bare `[data-mode=light]` rule on <html>.
  const badPattern = /:global\([^)]*\)\s+[.\[#\w]/g
  const scopedStyleRe = /<style\b[^>]*\bscoped\b[^>]*>([\s\S]*?)<\/style>/g
  const violations = []

  for (const file of walkVueFiles(srcRoot)) {
    const source = readFileSync(file, 'utf8')
    for (const block of source.matchAll(scopedStyleRe)) {
      const blockStart = source.slice(0, block.index).split('\n').length
      const css = block[1]
      for (const match of css.matchAll(badPattern)) {
        const offsetLines = css.slice(0, match.index).split('\n').length - 1
        violations.push(`${relative(srcRoot, file)}:${blockStart + offsetLines}: ${match[0]}`)
      }
    }
  }

  expect(violations).toEqual([])
})
