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
  // Honour explicit PYTHON whether given as a path or a command name (e.g. python3.11).
  if (process.env.PYTHON && hasPytest(process.env.PYTHON)) {
    return process.env.PYTHON
  }

  const venvCandidates = [
    process.env.VIRTUAL_ENV && resolve(process.env.VIRTUAL_ENV, 'bin/python'),
    process.env.VIRTUAL_ENV && resolve(process.env.VIRTUAL_ENV, 'Scripts/python.exe'),
    resolve(root, '.venv/bin/python'),
    resolve(root, '.venv/Scripts/python.exe'),
    resolve(root, 'venv/bin/python'),
    resolve(root, 'venv/Scripts/python.exe'),
  ].filter(Boolean)

  for (const candidate of venvCandidates) {
    if (existsSync(candidate) && hasPytest(candidate)) return candidate
  }

  for (const candidate of ['python3', 'python']) {
    if (hasPytest(candidate)) return candidate
  }

  return null
}

function runCliSmokeChecks(pythonBin) {
  // Run entry scripts directly with PYTHONPATH unset so a missing editable install
  // cannot hide behind pytest's `pythonpath = ["."]` setting in pyproject.toml.
  const smokeEnv = { ...process.env }
  delete smokeEnv.PYTHONPATH

  const scripts = [
    'scripts/refresh_sequencing_evidence.py',
    'scripts/taxonomic_curation.py',
    'sdm/04_run_sdm.py',
    'sdm/04_run_sdm_tuned.py',
  ]

  for (const script of scripts) {
    const res = spawnSync(pythonBin, [script, '--help'], {
      cwd: root,
      env: smokeEnv,
      encoding: 'utf-8',
    })
    if (res.status !== 0) {
      console.error(`Direct CLI smoke check failed for ${script} (PYTHONPATH unset):`)
      if (res.stderr) console.error(res.stderr.trim())
      console.error('Install the editable package from the repository root: python -m pip install --no-deps -e .')
      return res.status ?? 1
    }
  }
  return 0
}

const extraArgs = process.argv.slice(2)
const args = ['-m', 'pytest', '-q', 'test/', ...extraArgs]
const pythonBin = resolvePython()

if (!pythonBin) {
  const fallback = spawnSync('pytest', ['-q', 'test/', ...extraArgs], {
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
if ((result.status ?? 1) !== 0) {
  process.exit(result.status ?? 1)
}

if (extraArgs.length === 0) {
  const smokeStatus = runCliSmokeChecks(pythonBin)
  if (smokeStatus !== 0) {
    process.exit(smokeStatus)
  }
}

process.exit(0)
