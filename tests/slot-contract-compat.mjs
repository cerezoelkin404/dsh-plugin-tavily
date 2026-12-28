/**
 * Contract regression test for the `plugins.item` card registration.
 *
 * dsh 0.2.0-rc.2 replaced the old `settings.plugin.item` slot (list in
 * 0.1.0-rc.6, keyed from 0.1.1 on — the version skew this plugin used to bridge
 * by registering with BOTH `key` and `id`) with the Plugins page's
 * `plugins.item` LIST slot, owned by `@deepseek-ai/dsh-client-ui-plugin-manager`
 * and keyed by `id` + `order`.
 *
 * The test has two halves:
 *  1. It parses the SHIPPED bundle (lib/client.cjs) and asserts the card
 *     registration targets `plugins.item` and exposes `id` + `order`, and that
 *     the page is gated on the Host serving the provider's namespace.
 *  2. It feeds that shape into the REAL `SlotCore` under the `plugins.item`
 *     declaration, proving the registration is accepted — and pins the failure
 *     mode of an id-less registration.
 *
 * The SlotCore under test is the repo's installed copy by default; point
 * `SLOTS_PACKAGE_DIR` at another install (e.g. a matrix leg with a different
 * `@deepseek-ai/dsh-client-ui-slots` version, installed with
 * `npm install --prefix <dir> @deepseek-ai/dsh-client-ui-slots@<ver>`).
 *
 * Usage:
 *   pnpm build && node tests/slot-contract-compat.mjs
 *   pnpm build && SLOTS_PACKAGE_DIR=/tmp/slots/node_modules node tests/slot-contract-compat.mjs
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))

// Resolve SlotCore from SLOTS_PACKAGE_DIR when given, else from this repo's own
// node_modules (the rc.2 core the plugin is developed against).
const slotRoot = process.env.SLOTS_PACKAGE_DIR
  ? join(process.env.SLOTS_PACKAGE_DIR, '__probe__.mjs')
  : join(here, '__probe__.mjs')
const requireFrom = createRequire(pathToFileURL(slotRoot))
const slotsPackage = '@deepseek-ai/dsh-client-ui-slots'
let { SlotCore } = requireFrom(slotsPackage)
if (typeof SlotCore !== 'function') {
  // 0.4 separates the empty host entry from the browser ModuleLoader
  // bundle. Evaluate the real published client factory, not a mock core.
  const clientPath = requireFrom.resolve(slotsPackage + '/client')
  let clientExports
  runInNewContext(readFileSync(clientPath, 'utf8'), {
    window: { __ModuleLoader__: { load(entry) {
      assert.equal(entry.id, slotsPackage)
      clientExports = entry.factory((name) => {
        throw new Error(`unexpected dependency of SlotCore: ${name}`)
      })
    } } },
    queueMicrotask,
  }, { filename: clientPath, timeout: 5000 })
  SlotCore = clientExports?.SlotCore
}
assert.equal(typeof SlotCore, 'function', 'the runtime must expose the actual SlotCore')

// ---------------------------------------------------------------------------
// 1. The shipped bundle must carry the list-cell registration. This is the
//    artifact-level guard: it would catch a revert to the retired
//    `settings.plugin.item` slot or to a key-only registration.
// ---------------------------------------------------------------------------
const bundlePath = join(here, '..', 'lib', 'client.cjs')
let bundle
try {
  bundle = readFileSync(bundlePath, 'utf8')
} catch {
  throw new Error(`lib/client.cjs not found at ${bundlePath} — run \`pnpm build\` before this test`)
}

function shipped(field) {
  const match = new RegExp(`const ${field} = "([^"]+)"`).exec(bundle)
  assert.ok(match, `shipped bundle must define const ${field}`)
  return match[1]
}

const shippedId = shipped('CARD_ID')
assert.equal(shippedId, 'web-search-tavily', 'shipped card id must be the tavily namespace')

const orderMatch = /const CARD_ORDER = (\d+)/.exec(bundle)
assert.ok(orderMatch, 'shipped bundle must define const CARD_ORDER')
const shippedOrder = Number(orderMatch[1])

assert.match(bundle, /"plugins\.item"/, 'shipped bundle must register into the plugins.item slot')
assert.doesNotMatch(
  bundle,
  /settings\.plugin\.item/,
  'shipped bundle must not target the retired settings.plugin.item slot',
)
for (const field of ['id', 'order']) {
  assert.match(
    bundle,
    new RegExp(`\\b${field}: CARD_${field === 'order' ? 'ORDER' : 'ID'}`),
    `shipped card options must carry the \`${field}\` field`,
  )
}
assert.match(
  bundle,
  /whileServed/,
  'shipped bundle must gate the page on configForms.whileServed([TAVILY_NS])',
)

// The exact list-cell shape the bundle registers with (locale/inject are
// irrelevant to the slot-core contract, so only the cell fields are probed).
const CARD = { id: shippedId, order: shippedOrder }

/** Fresh core whose `root` entry declares `plugins.item` as the given kind. */
function coreWith(kind) {
  const core = new SlotCore()
  const dispose = core.register(
    { name: 'root', children: { 'plugins.item': { kind, scope: 'root' } } },
    () => {},
  )
  assert.equal(typeof dispose, 'function', 'slot declaration disposer should be returned')
  return core
}

// ---------------------------------------------------------------------------
// 2. The list-cell registration against the real SlotCore.
// ---------------------------------------------------------------------------
{
  const core = coreWith('list')

  // An id-less registration on a list slot throws the exact loader error this
  // plugin's card must never provoke again.
  assert.throws(
    () => core.register({ name: 'plugins.item', order: CARD.order }, () => {}),
    /list slot "plugins\.item" requires options\.id/,
    'id-less registration must throw on the list-slot runtime',
  )

  // The shipped id + order registers without error and keeps both cells.
  assert.doesNotThrow(
    () => core.register({ name: 'plugins.item', ...CARD }, () => {}),
    'shipped list-cell registration must be accepted by the runtime',
  )
  const [entry] = core.entriesOfSlot('plugins.item')
  assert.equal(entry.options.id, CARD.id, 'list cell identity must come from options.id')
  assert.equal(entry.options.order, CARD.order, 'list display order must be preserved')
  assert.equal(entry.options.key, undefined, 'a list cell must not carry a keyed-slot key')
}

const slotsVersion = requireFrom('@deepseek-ai/dsh-client-ui-slots/package.json').version
console.log(
  `slot-contract-compat: ok — shipped bundle registers into plugins.item by id+order and gates on whileServed (SlotCore ${slotsVersion})`,
)
