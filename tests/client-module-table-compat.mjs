/**
 * Artifact pin for the client module-table contract.
 *
 * The browser shell seeds a fixed set of platform modules into the loader. A
 * `require()` of anything else is a load-time throw:
 *   client-modules: require("…") missed the module table
 * which is the install failure this test exists to keep from returning.
 *
 * Usage: pnpm build && node tests/client-module-table-compat.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const bundle = readFileSync(join(here, '../lib/client.cjs'), 'utf8')

// The exact seed table dsh 0.2.0-rc.2 installs in the web shell
// (`dsh-web-frontend` builds it in `rM()`); a require() outside this set throws
// at load.
const SEED_WORDS = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
])

// Packages this plugin's client half used to require. The runtime bundle that
// carried them is gone; requiring it now throws.
const FORBIDDEN = [
  '@deepseek-ai/dsh-client-runtime/client',
  '@deepseek-ai/dsh-client-runtime',
  '@deepseek-ai/dsh-client-connection',
  '@deepseek-ai/dsh-client-ui-settings-plugins',
]

const required = [...bundle.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1])
assert.ok(required.length > 0, 'client bundle must have at least one require() of a seed word')

for (const spec of required) {
  assert.ok(
    SEED_WORDS.has(spec),
    `client bundle require("${spec}") is not a platform seed word (build-time externals drift)`,
  )
}

for (const spec of FORBIDDEN) {
  assert.ok(
    !required.includes(spec),
    `client bundle must not require("${spec}") — it is not a seed word on dsh 0.2.0-rc.2`,
  )
}

console.log(`OK — client bundle require() specs are seed words only: ${[...new Set(required)].join(', ')}`)
