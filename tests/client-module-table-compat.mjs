/**
 * Artifact pin for the client module-table contract.
 *
 * The browser shell seeds a fixed set of platform modules into the loader. A
 * `require()` of anything else is a load-time throw:
 *   client-modules: require("…") missed the module table
 * which is the install failure this test exists to keep from returning.
 *
 * The seed set lives inside the shipped shell bundle, so it can grow between
 * dsh releases (0.2.1-rc.2 added `zod` and `@tanstack/react-virtual`; nothing
 * this plugin uses was removed). Point `DSH_FRONTEND_DIR` at a dsh install's
 * `dsh-web-frontend/dist` to verify the pin below against the real shell:
 *
 *   DSH_FRONTEND_DIR=…/dsh-web-frontend/dist node tests/client-module-table-compat.mjs
 *
 * Usage: pnpm build && node tests/client-module-table-compat.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const bundle = readFileSync(join(here, '../lib/client.cjs'), 'utf8')

// Seed table as built by the dsh 0.2.1-rc.2 web shell (the `{react: …}` literal
// its module-table factory returns). A require() outside this set throws at load.
const PINNED_SEED_WORDS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]

/**
 * Read the seed table out of a real shell bundle so the pin cannot drift.
 * @param dir - the `dsh-web-frontend/dist` directory of an installed dsh.
 * @returns the module specifiers the shell seeds.
 */
function seedsFromShell(dir) {
  const assets = join(dir, 'assets')
  const candidates = readdirSync(assets).filter((f) => f.endsWith('.js'))
  for (const file of candidates) {
    const source = readFileSync(join(assets, file), 'utf8')
    const literal = /\{react:[^{}]*\}/.exec(source)
    if (literal === null) continue
    return literal[0]
      .slice(1, -1)
      .split(',')
      .map((entry) => entry.slice(0, entry.lastIndexOf(':')).trim().replace(/^"|"$/g, ''))
  }
  throw new Error(`no module-table literal found under ${assets}`)
}

const shellDir = process.env.DSH_FRONTEND_DIR
const SEED_WORDS = new Set(shellDir ? seedsFromShell(shellDir) : PINNED_SEED_WORDS)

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
    `client bundle must not require("${spec}") — it is not in the shell's module table`,
  )
}

const source = shellDir ? `shell at ${shellDir}` : 'pinned list'
console.log(`OK — client bundle require() specs are seed words only (${source}): ${[...new Set(required)].join(', ')}`)
