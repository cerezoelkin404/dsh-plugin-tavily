/**
 * Real-profile boot smoke for the built dsh-plugin-tavily.
 *
 * Installs the packed plugin into a fresh dsh web profile, boots `dsh --profile web`
 * headless, authenticates with the launch token the CLI prints, and asserts:
 *
 *   1. the plugin was accepted (the compatibility gate did not skip it as an
 *      incompatible plugin — the failure this test exists to keep from
 *      returning);
 *   2. the shell's boot graph references the plugin's client bundle;
 *   3. the served bytes carry the `plugins.item` card registration (`id` +
 *      `order`) and the `whileServed` gate;
 *   4. no plugin-load failure markers appear in the boot log.
 *
 * dsh 0.2.x and 0.4.0-rc.1 serve plugin client code through a COMBO route
 * (`/plugins/??<id>/client.js,<id>/client.js&rev=<hash>`) behind a
 * cookie-session gate: `GET /?token=<launch token>` answers 303 with the
 * session cookie, and every later request must carry it. The plugin's own
 * bytes are therefore located through the reference the document emits, not
 * through a fixed per-package URL.
 *
 * The slot-contract semantics of the served registration are pinned separately
 * by `tests/slot-contract-compat.mjs` (run per `@deepseek-ai/dsh-client-ui-slots`
 * version).
 *
 * Env:
 *   PLUGIN_TGZ       path to the packed plugin tarball (required)
 *   DSH_CMD          dsh CLI invocation (default `dsh`; e.g.
 *                    `npx --yes --package @deepseek-ai/dsh@0.2.1-rc.2 dsh`)
 *   DSH_BIN          path to the installed dsh/lib/bin.js (preferred; avoids
 *                    a shell wrapper and lets us stop only the spawned process)
 *   SMOKE_DSH_HOME   profile root (default: a fresh temp dir; the ambient
 *                    DSH_HOME is deliberately NEVER used, so a developer's
 *                    real profile can't be touched by accident)
 *   PORT             fixed listen port (default 46999)
 *
 * Usage:
 *   pnpm build && pnpm pack --pack-destination /tmp
 *   PLUGIN_TGZ=/tmp/dsh-external-dsh-plugin-tavily-*.tgz node tests/profile-boot-smoke.mjs
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { connect } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const PLUGIN_TGZ = process.env.PLUGIN_TGZ
assert.ok(PLUGIN_TGZ, 'PLUGIN_TGZ must point at the packed plugin tarball')
const DSH_CMD = process.env.DSH_CMD ?? 'dsh'
const DSH_BIN = process.env.DSH_BIN && resolve(process.env.DSH_BIN)
const explicitHome = process.env.SMOKE_DSH_HOME
const DSH_HOME = explicitHome ?? mkdtempSync(join(tmpdir(), 'dsh-profile-smoke-'))
const HOME_CREATED = !explicitHome
const PORT = Number(process.env.PORT ?? 46999)
const PACKAGE_NAME = '@dsh-external/dsh-plugin-tavily'
const env = { ...process.env, DSH_HOME, DSH_AGENTS_HOME: join(DSH_HOME, 'agents'), TAVILY_API_KEY: '' }

const FAILURE_MARKERS = [
  /Failed to load plugins/i,
  /requires options\.(id|key)/,
  /unhandled|ECONNREFUSED/i,
  /does not provide an export named/,
  /missed the module table/,
  /incompatible with dsh/i,
  /skipping profile bundle/i,
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const redact = (log) => log.replace(/([?&]token=)[A-Za-z0-9_-]+/g, '$1[redacted]')

function invocation(args) {
  if (DSH_BIN) return [process.execPath, [DSH_BIN, ...args], { env }]
  // DSH_CMD may itself be a compound command (e.g. `npx --package … dsh`), so
  // preserve the legacy shell-based invocation for that workflow.
  return [[DSH_CMD, ...args].join(' '), [], { env, shell: true }]
}

function run(args, opts = {}) {
  const [command, argv, options] = invocation(args)
  const res = spawnSync(command, argv, { encoding: 'utf8', ...options, ...opts })
  if (res.error) throw res.error
  return res
}

function waitForPort(port, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      if (Date.now() > deadline) return reject(new Error(`port ${port} never opened within ${timeoutMs}ms`))
      const sock = connect(port, '127.0.0.1')
      sock.once('connect', () => { sock.destroy(); resolve() })
      sock.once('error', () => { sock.destroy(); setTimeout(tryOnce, 500) })
    }
    tryOnce()
  })
}

/** Wait for the launch token `dsh web` prints in its listen URL. */
async function waitForToken(readLog, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(readLog())
    if (match) return match[1]
    await sleep(250)
  }
  throw new Error('dsh web never printed a launch token')
}

/**
 * Exchange the launch token for the session cookie the rest of the server
 * requires. The 303's `Location` is document-relative, so the token is
 * deliberately NOT followed as a redirect: it must not leak into later URLs.
 */
async function authenticate(base, token) {
  const res = await fetch(`${base}/?token=${token}`, { redirect: 'manual' })
  assert.equal(res.status, 303, `token exchange must answer 303, got ${res.status}`)
  const cookie = res.headers.get('set-cookie')
  assert.ok(cookie, 'token exchange must set the session cookie')
  return cookie.split(';')[0]
}

let server
let exit
try {
  // 1. Install the plugin into a fresh web profile (initializes + pnpm add).
  const add = run(['plugin', '--profile', 'web', 'add', resolve(PLUGIN_TGZ)], { timeout: 180_000 })
  assert.equal(add.status, 0, `dsh plugin add failed:\n${add.stdout}\n${add.stderr}`)
  // The compatibility gate reports an incompatible plugin but still installs
  // it; the marker check below is what fails the run in that case.
  assert.doesNotMatch(
    `${add.stdout}${add.stderr}`,
    /incompatible with dsh/i,
    `dsh plugin add reported a peer-incompatibility:\n${add.stdout}\n${add.stderr}`,
  )

  // 2. Boot the same profile entry point people run, without opening a browser.
  const [command, argv, options] = invocation(['--profile', 'web', '--no-open', '--port', String(PORT)])
  server = spawn(command, argv, options)
  let bootLog = ''
  server.stdout.on('data', (d) => { bootLog += d })
  server.stderr.on('data', (d) => { bootLog += d })
  exit = new Promise((resolve) => server.once('exit', (code, sig) => resolve({ code, sig })))
  await waitForPort(PORT)
  const token = await waitForToken(() => bootLog)
  const base = `http://127.0.0.1:${PORT}`
  const cookie = await authenticate(base, token)

  // 3. The document must reference this plugin's client bundle in its boot
  //    graph, and the served combo must carry the card registration.
  const html = await (await fetch(`${base}/`, { headers: { cookie } })).text()
  assert.ok(html.length > 0, 'the shell document must not be empty')
  const references = [...new Set(
    [...html.matchAll(/["'`]([^"'`]*plugins\/\?\?[^"'`]*)["'`]/g)].map((match) => match[1]),
  )].filter((ref) => ref.includes(`${PACKAGE_NAME}/client.js`))
  assert.ok(
    references.length > 0,
    `the boot graph must reference ${PACKAGE_NAME}/client.js (the plugin was skipped or its client half is not declared)`,
  )

  let served = ''
  for (const reference of references) {
    // The document HTML-escapes the combo's `&rev=`, so the reference has to be
    // unescaped before it is fetched as a URL.
    const url = `${base}/${reference.replace(/&amp;/g, '&').replace(/^\/+/, '')}`
    const res = await fetch(url, { headers: { cookie } })
    if (res.status !== 200) continue
    served += await res.text()
  }
  assert.ok(served.length > 0, `no combo carrying ${PACKAGE_NAME} could be fetched`)
  assert.ok(served.includes('web-search-tavily'), 'served client bundle must contain the tavily card namespace')
  assert.ok(served.includes('plugins.item'), 'served client bundle must register into the plugins.item slot')
  assert.ok(served.includes('whileServed'), 'served client bundle must gate the page on configForms.whileServed')
  for (const [field, constName] of [['id', 'CARD_ID'], ['order', 'CARD_ORDER']]) {
    assert.ok(
      new RegExp(`\\b${field}: ${constName}`).test(served),
      `served client bundle must register with \`${field}\``,
    )
  }

  // The meaningful liveness guarantee is "still serving when the checks above
  // ran" — dsh web shuts down gracefully (exit 0) on SIGTERM, so a post-kill
  // exit code is expected. Only a pre-kill exit is a failure.
  assert.ok(
    server.exitCode === null && server.signalCode === null,
    `dsh web exited before the smoke finished (code=${server.exitCode}, sig=${server.signalCode})`,
  )
  // 4. Boot log must carry no plugin-load failure markers.
  const hits = FAILURE_MARKERS.filter((m) => m.test(bootLog))
  assert.deepEqual(hits, [], `boot log contains failure markers:\n${redact(bootLog)}`)

  console.log(`profile-boot-smoke: ok — ${DSH_HOME} installed, dsh web served the plugins.item client bundle (port ${PORT})`)
} finally {
  // Also stop the exact spawned process when any assertion fails.
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM')
    await Promise.race([exit, sleep(5000)])
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL')
  }
  if (HOME_CREATED) rmSync(DSH_HOME, { recursive: true, force: true })
}

// dsh web may leave a descendant process holding the stdio pipes after the
// server itself has exited; that would keep this script's event loop alive and
// hang the CI step long past a passed smoke. Exit explicitly so the runner sees
// a finished step. Everything above the try/finally has already run; on an
// assertion throw the finally still cleans up and the uncaught error exits with
// code 1 first.
process.exit(0)
