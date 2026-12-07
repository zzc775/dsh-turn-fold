/**
 * Link the DSH-provided peer dependency for local testing.
 *
 * `@deepseek-ai/schemastery` is a peer dependency: DSH supplies it at runtime,
 * so this repository must not vendor it. Prefer npm install for development. This
 * script writes a small re-export shim under `node_modules/` pointing at the
 * explicitly selected package. It never searches profiles or replaces a peer.
 *
 * Usage: node scripts/link-peer.mjs <path-to-schemastery-package>
 * Or set TURNFOLD_SCHEMASTERY_PATH to that package directory.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const selected = process.argv[2] ?? process.env.TURNFOLD_SCHEMASTERY_PATH
if (!selected?.trim()) {
  console.error('usage: node scripts/link-peer.mjs <path-to-schemastery-package>')
  console.error('Alternatively set TURNFOLD_SCHEMASTERY_PATH. No profiles are searched automatically.')
  process.exit(2)
}

const target = resolve(selected)
const directory = join(ROOT, 'node_modules', '@deepseek-ai', 'schemastery')
if (existsSync(directory)) throw new Error('The local peer already exists; it will not be overwritten. Use the existing package or npm install.')
for (const parent of [join(ROOT, 'node_modules'), join(ROOT, 'node_modules', '@deepseek-ai')]) {
  if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Refusing to write through a linked node_modules directory.')
}

const entry = join(target, 'package.json')
const manifest = JSON.parse(readFileSync(entry, 'utf8'))
if (manifest.name !== '@deepseek-ai/schemastery') throw new Error('The selected directory is not @deepseek-ai/schemastery.')
const main = manifest.module ?? manifest.main ?? 'index.js'
if (typeof main !== 'string' || isAbsolute(main)) throw new Error('The selected package does not declare a relative JavaScript entry.')
const modulePath = resolve(target, main)
if (!existsSync(modulePath)) throw new Error('The selected package entry does not exist.')
mkdirSync(directory, { recursive: true })

writeFileSync(join(directory, 'package.json'), JSON.stringify({
  name: '@deepseek-ai/schemastery',
  version: manifest.version,
  type: 'module',
  main: './index.js',
  exports: { '.': './index.js' },
}, null, 2), { encoding: 'utf8', flag: 'wx' })

// The shim re-exports the installed build; nothing is copied.
const moduleUrl = JSON.stringify(pathToFileURL(modulePath).href)
writeFileSync(join(directory, 'index.js'),
  'export * from ' + moduleUrl + '\nexport { default } from ' + moduleUrl + '\n',
  { encoding: 'utf8', flag: 'wx' })

console.log(`linked @deepseek-ai/schemastery ${manifest.version} -> ${target}`)
