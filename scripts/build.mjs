import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { zipSync } from 'fflate'

const read = p => JSON.parse(readFileSync(p))
const sha = b => createHash('sha256').update(b).digest('hex')
const manifest = read('plugin.json')
const { id, name, version, author, repository } = manifest
assert.match(version, /^\d+\.\d+\.\d+$/)
assert.equal(version, read('package.json').version)
assert.equal(sha(readFileSync('sdk/coda.d.ts')), 'e3d6f99096381d57af2e6767c75d23265165ccacba126be380bd1e178caf087e')
const result = await build({
  entryPoints: ['src/index.ts'], target: ['es2020', 'safari16'], format: 'cjs',
  platform: 'neutral', bundle: true, write: false, charset: 'utf8', legalComments: 'none',
  banner: { js: '// SPDX-License-Identifier: AGPL-3.0-or-later\n// Source: ' + repository + '/tree/v' + version }
})
const files = { 'index.js': result.outputFiles[0].contents }
for (const path of ['plugin.json', 'assets/icon.png', 'LICENSE', 'THIRD_PARTY.md']) files[path] = readFileSync(path)
mkdirSync('dist/plugin/assets', { recursive: true })
for (const [path, bytes] of Object.entries(files)) writeFileSync('dist/plugin/' + path, bytes)
const file = id + '.codaplugin'
const archive = zipSync(files, { level: 9, mtime: new Date(2020, 0, 1) })
writeFileSync('dist/' + file, archive)
const raw = repository.replace('github.com/', 'raw.githubusercontent.com/')
const update = { version, url: raw + '/v' + version + '/' + file, sha256: sha(archive) }
const index = { name: author + ' · ' + name, plugins: [
  { id, name, author, description: manifest.description['zh-Hans'], ...update }
] }
for (const [path, value] of Object.entries({ index, update })) {
  writeFileSync('dist/' + path + '.json', JSON.stringify(value, null, 2) + '\n')
}
writeFileSync('dist/SHA256SUMS', [file, 'index.json', 'update.json'].map(p =>
  sha(readFileSync('dist/' + p)) + '  ' + p + '\n').join(''))
console.log(file, update.sha256)
