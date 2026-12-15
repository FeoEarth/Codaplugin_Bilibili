import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const bases = new Map([
  ['android', 'e4502bcf2081fb387e07a8f0ee50531185787761'],
  ['windows', 'b484893b87344fb5ead3bb5ffafcb89e295c6230'],
  ['apple', '1e8deb626ff2b2d270bd967a2a9e1c8f674b8c4c']
])
const [, , target, root, option] = process.argv
assert.ok(bases.has(target) && root && (!option || option === '--apply'),
  'node compat/apply.mjs android|windows|apple /path/to/host [--apply]')
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
assert.equal(git('rev-parse', 'HEAD'), bases.get(target), 'Use the specified host revision')
assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', 'Use a clean checkout')
const args = ['--unidiff-zero', fileURLToPath(new URL(target + '.patch', import.meta.url))]
git('apply', '--check', ...args)
if (option) git('apply', ...args)
console.log(target, option ? 'applied' : 'checked')
