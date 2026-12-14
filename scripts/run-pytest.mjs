import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function hasPytest(pythonBin) {
  const probe = spawnSync(pythonBin, ['-c', 'import pytest'], { stdio: 'ignore' })
  return probe.status === 0
}

function resolvePython() {
  const explicit = [
    process.env.PYTHON,
    process.env.VIRTUAL_ENV && resolve(process.env.VIRTUAL_ENV, 'bin/python'),
    resolve(root, '.venv/bin/python'),
    resolve(root, 'venv/bin/python'),
  ].filter(Boolean)

  for (const candidate of explicit) {
    if (existsSync(candidate) && hasPytest(candidate)) return candidate
  }

  for (const candidate of ['python3', 'python']) {
    if (hasPytest(candidate)) return candidate
  }

  return null
}

const args = ['-m', 'pytest', '-q', 'test/', ...process.argv.slice(2)]
const pythonBin = resolvePython()

if (!pythonBin) {
  const fallback = spawnSync('pytest', ['-q', 'test/', ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
  })
  if (fallback.error) {
    console.error('Could not find a Python interpreter with pytest installed. Set PYTHON or activate a venv.')
    process.exit(1)
  }
  process.exit(fallback.status ?? 1)
}

const result = spawnSync(pythonBin, args, { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
