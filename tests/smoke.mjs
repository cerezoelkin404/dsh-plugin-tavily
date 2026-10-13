/**
 * Real-API smoke test for the built dsh-plugin-tavily. Exercises the plugin's real code
 * path end to end — `apply()` registers the provider into `ctx.web`, reading the
 * section through the `Volatile` references the exported schema produces — then a live
 * `search()` hits api.tavily.com and maps the response — without constructing the full
 * harness runtime (whose peer closure has cross-package version skew). The full harness
 * registration path is covered by installing the plugin into a real `dsh` profile
 * (`dsh plugin --profile web add ...`).
 *
 * The config the harness hands `apply` is exactly what `Config(...)` returns, so the
 * test builds it the same way instead of hand-rolling references.
 *
 * Usage:
 *   node tests/smoke.mjs          # needs TAVILY_API_KEY exported (or source ../.env)
 */
import assert from 'node:assert/strict'
import * as plugin from '../lib/index.mjs'

const apiKey = process.env.TAVILY_API_KEY
if (apiKey === undefined || apiKey.length === 0) {
  console.error('TAVILY_API_KEY is not set — export it or source the repo .env before running.')
  process.exit(1)
}

// The host half registers into the web provider registry and an HTTP route; the
// settings form is derived by the framework from the exported Config schema, so
// there is no settings seam for apply() to install.
assert.deepEqual(plugin.inject, ['web', 'webServer'], 'host inject list must stay web + webServer')

const registered = []
const fetched = []
const routes = []
const ctx = {
  web: {
    registerSearchProvider(provider) {
      registered.push(provider)
      return () => {}
    },
    registerFetchProvider(provider) {
      fetched.push(provider)
      return () => {}
    },
  },
  webServer: {
    register(route) {
      routes.push(route)
      return () => {}
    },
  },
  logger: () => ({ warn: () => {}, info: () => {}, error: () => {}, debug: () => {} }),
  // No credentials service on this fiber, so the environment is the credential
  // plane; launchEnvironmentOf falls back to the inherited process environment.
  get: () => undefined,
}

// `Config(...)` validates the composition entry AND wraps every field in the
// stable reference `apply` reads — the same object the Loader passes it.
const config = plugin.Config({ apiKey })
assert.equal(typeof config.apiKey.get, 'function', 'validated config fields must be Volatile references')
assert.equal(config.apiKey.get(), apiKey, 'the literal key must survive validation')
assert.equal(config.apiKeyEnv.get(), 'TAVILY_API_KEY', 'the credential reference must default to TAVILY_API_KEY')
assert.equal(config.maxResults.get(), 5, 'maxResults must carry the schema default')
assert.equal(config.engine.get(), 'tavily', 'engine must default to tavily')

plugin.apply(ctx, config)

const provider = registered[0]
if (provider === undefined) {
  console.error('FAIL — apply() did not register a search provider.')
  process.exit(1)
}
if (provider.id !== 'tavily') {
  console.error(`FAIL — registered provider id is "${provider.id}", expected "tavily".`)
  process.exit(1)
}
if (provider.available() !== true) {
  console.error('FAIL — provider reports unavailable despite a valid apiKey.')
  process.exit(1)
}

const fetchProvider = fetched[0]
if (fetchProvider === undefined || fetchProvider.id !== 'tavily-extract') {
  console.error('FAIL — apply() did not register the tavily-extract fetch provider.')
  process.exit(1)
}
if (fetchProvider.available() !== true) {
  console.error('FAIL — fetch provider reports unavailable despite a valid apiKey.')
  process.exit(1)
}

const result = await provider.search({ query: 'DeepSeek Harness', maxResults: 5 })
console.log(`OK — ${result.sources.length} sources returned, generated answer: ${result.content != null ? 'yes' : 'no'}`)
for (const source of result.sources.slice(0, 3)) {
  console.log(`  - ${source.title ?? '(no title)'}\n    ${source.url}`)
}

if (result.sources.length === 0) {
  console.error('FAIL — the live search returned no sources.')
  process.exit(1)
}
console.log('smoke passed.')
