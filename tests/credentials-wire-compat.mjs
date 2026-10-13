/**
 * Artifact pin for the credentials write path.
 *
 * The card reaches the credentials domain through the `remote.credentials`
 * namespace it declares in its fiber `inject`, with positional arguments
 * (`describe([ref])`, `set(ref, value)`). The older `connection.api.credentials`
 * face (object payload `{ ref, value }`) and the `credentials/updated`
 * invalidation event are both gone in 0.2.0-rc.2: a write sent through them is
 * silently dropped and the card reports "本部署没有接受这些值".
 *
 * Usage: pnpm build && node tests/credentials-wire-compat.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const bundle = readFileSync(join(here, '../lib/client.cjs'), 'utf8')

assert.match(
  bundle,
  /remote\.credentials/,
  'client bundle must reach credentials through ctx.remote.credentials',
)
assert.match(
  bundle,
  /credentials\/reference-updated/,
  'client bundle must subscribe to the credentials/reference-updated invalidation',
)
assert.match(
  bundle,
  /get\(["']remote\.credentials["']\)/,
  'client bundle must also resolve credentials via ctx.get("remote.credentials")',
)
assert.match(
  bundle,
  /inject = \[[^\]]*"remote\.credentials"/,
  'client bundle must declare remote.credentials in its fiber inject list, not inject() it later',
)

for (const [pattern, why] of [
  [/\.api\.credentials/, 'connection.api.credentials was removed in 0.2.0-rc.2'],
  [/credentials\/updated/, 'credentials/updated was renamed to credentials/reference-updated'],
  [/bindCredentialContext/, 'the inner inject([remote.credentials]) re-bind is obsolete'],
]) {
  assert.doesNotMatch(bundle, pattern, `client bundle must not carry ${String(pattern)} — ${why}`)
}

console.log('OK — client bundle speaks the remote.credentials wire face only')
