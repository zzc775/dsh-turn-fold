import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Plugin source files that ship in the package. */
function shippedFiles() {
  const out = []
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(path)
    }
  }
  for (const file of readdirSync(ROOT, { withFileTypes: true })) {
    if (file.isFile() && file.name.endsWith('.js')) out.push(join(ROOT, file.name))
  }
  for (const directory of ['core', 'protocol', 'placement', 'adapters']) {
    const path = join(ROOT, directory)
    if (existsSync(path)) walk(path)
  }
  return [...new Set(out)]
}

/** Every relative specifier in a file. */
function relativeImports(file) {
  const source = readFileSync(file, 'utf8')
  return [...source.matchAll(/from ['"](\.[^'"]+)['"]/g)].map(match => match[1])
}

test('every relative import in shipped code resolves', () => {
  const broken = []
  for (const file of shippedFiles()) {
    for (const specifier of relativeImports(file)) {
      const target = resolve(dirname(file), specifier)
      if (!existsSync(target)) broken.push(`${file.replace(ROOT, '.')} -> ${specifier}`)
    }
  }
  assert.deepEqual(broken, [], `unresolvable imports:\n  ${broken.join('\n  ')}`)
})

test('every top-level module is listed in the package files', () => {
  const manifest = require(join(ROOT, 'package.json'))
  const patterns = manifest.files ?? []
  // A wildcard covers every top-level module; otherwise each must be named.
  const covered = name => patterns.includes('*.js') || patterns.includes(name)
  const missing = readdirSync(ROOT, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => entry.name)
    .filter(name => !covered(name))
  assert.deepEqual(missing, [], `not shipped by package.json files: ${missing.join(', ')}`)
})

test('every shipped directory is listed in the package files', () => {
  const manifest = require(join(ROOT, 'package.json'))
  const patterns = manifest.files ?? []
  const missing = ['core', 'protocol', 'placement', 'adapters']
    .filter(directory => existsSync(join(ROOT, directory)) && !patterns.includes(directory))
  assert.deepEqual(missing, [], `directory not shipped: ${missing.join(', ')}`)
})

test('the entry module exists and exports the plugin surface', async () => {
  const module = await import(new URL('../index.js', import.meta.url).href)
  assert.equal(typeof module.apply, 'function')
  assert.ok(module.Config, 'the config schema is required for the settings form')
  assert.equal(module.name, 'turn-fold')
})
