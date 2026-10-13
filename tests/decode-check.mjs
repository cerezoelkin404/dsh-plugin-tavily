// Reproduce the client decode path (rehydrateSchema + validateDraft) for the
// Tavily Config schema, using the same schemastery the harness ships.
//
// The schema under test is the SHIPPED one (`lib/index.mjs`), not a mirror: a
// hand-copied schema is exactly what drifts when a field is added, and the
// client's rehydration path is what a drifted schema breaks.
import assert from 'node:assert/strict'
import Schema from '@deepseek-ai/schemastery'
import { Config } from '../lib/index.mjs'

function rehydrateSchema(serialized) {
  return new Schema(serialized)
}

function validateDraft(schema, draft) {
  try {
    schema(draft)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// 1) serialize the schema exactly as the host does (schema.toJSON()).
//    schemastery emits a reference table — `{ uid, refs }`, where every node's
//    `dict` values are ids into `refs` — so the shape assertions resolve
//    through it the same way the client's rehydrator does.
const serialized = Config.toJSON()
const nodeAt = (id) => serialized.refs[id]
const root = nodeAt(serialized.uid)
assert.equal(root?.type, 'object', 'serialized schema root must be an object schema')
const fields = Object.keys(root.dict ?? {})
assert.ok(fields.length >= 34, `serialized schema must carry every field (got ${fields.length})`)
const fieldNode = (name) => nodeAt(root.dict[name])

// Every field is live: the settings form is only offered for volatile paths.
for (const name of fields) {
  assert.equal(
    fieldNode(name).meta?.volatile,
    true,
    `serialized field ${name} must carry meta.volatile (the form is derived from it)`,
  )
}
// A secret's default never rides the wire.
assert.equal(fieldNode('apiKey').meta.role, 'secret', 'apiKey must stay a secret field')
assert.equal(fieldNode('apiKey').meta.default, undefined, 'a secret field must not serialize a default')
assert.equal(fieldNode('apiKeyEnv').meta.default, 'TAVILY_API_KEY', 'apiKeyEnv must serialize its default')
assert.equal(fieldNode('apiKeyEnv').meta.role, 'credential-ref', 'apiKeyEnv must stay a credential reference')

// 2) rehydrate like the client
const rehydrated = rehydrateSchema(serialized)

// 3) validate typical values the way the config form's decode does. The
//    accepted cases must pass; the rejected ones must fail loudly rather than
//    silently storing a value the provider cannot use.
const accepted = [
  ['absent section', {}],
  ['full explicit section', {
    apiKeyEnv: 'TAVILY_API_KEY', baseURL: 'https://api.tavily.com',
    searchDepth: 'basic', topic: 'general', days: 7,
    includeAnswer: true, includeRawContent: false,
    timeout: 30000, maxResults: 5, engine: 'tavily',
  }],
  ['user overrides', {
    apiKeyEnv: 'MY_KEY', baseURL: 'https://x', searchDepth: 'advanced',
    topic: 'news', days: 3, includeAnswer: false, includeRawContent: 'markdown',
    timeout: 15000, maxResults: 10, engine: 'deepseek',
  }],
  ['full new-parameter section', {
    searchDepth: 'ultra-fast', timeRange: 'w', startDate: '2025-01-01', endDate: '2025-02-01',
    includeAnswer: 'advanced', includeRawContent: 'text', chunksPerSource: 3,
    includeDomains: ['example.com'], excludeDomains: ['spam.com'], country: 'japan',
    includeImages: true, includeImageDescriptions: true, includeFavicon: true,
  }],
  ['retry/cache valid', { retryMaxAttempts: 2, cacheTtlSeconds: 60 }],
  ['cache cap/bypass/debug valid', { cacheMaxEntries: 500, cacheBypassFresh: false, debug: true }],
  ['engine deepseek valid', { engine: 'deepseek' }],
  ['cite format valid', { citeFormat: 'footnote' }],
  ['fallback engine valid', { fallbackEngine: 'deepseek' }],
  ['key refs valid', { apiKeyRefs: ['TAVILY_API_KEY_1', 'TAVILY_API_KEY_2'] }],
  ['firecrawl config valid', { firecrawlBaseURL: 'https://api.firecrawl.dev/v1', firecrawlApiKey: 'fc-x', firecrawlApiKeyEnv: 'FIRECRAWL_API_KEY' }],
  ['cache file valid', { cacheFile: '~/.dsh/cache/tavily.json' }],
]

const rejected = [
  ['string where number', { days: '7' }],
  ['maxResults out of range', { maxResults: 21 }],
  ['chunksPerSource out of range', { chunksPerSource: 0 }],
  ['cache cap too small', { cacheMaxEntries: 0 }],
  ['cache cap too large', { cacheMaxEntries: 10001 }],
  ['retry attempts too high', { retryMaxAttempts: 9 }],
  ['invalid engine', { engine: 'exa' }],
  ['cite format invalid', { citeFormat: 'bibtex' }],
  ['fallback engine invalid', { fallbackEngine: 'searxng' }],
  ['key refs not strings', { apiKeyRefs: [7] }],
  ['invalid timeRange', { timeRange: 'foo' }],
]

for (const [label, value] of accepted) {
  const failure = validateDraft(rehydrated, value)
  assert.equal(failure, undefined, `rehydrated schema must accept ${label}: ${failure}`)
}

for (const [label, value] of rejected) {
  assert.notEqual(validateDraft(rehydrated, value), undefined, `rehydrated schema must reject ${label}`)
}

// 4) The validated draft is what `apply` receives: every field a reference.
const parsed = Config({ apiKey: 'k', searchDepth: 'advanced' })
assert.equal(parsed.searchDepth.get(), 'advanced', 'a supplied value must survive as the reference value')
assert.equal(parsed.topic.get(), 'general', 'an absent field must carry its schema default')
assert.equal(parsed.baseURL.get(), undefined, 'a default-free field must stay undefined')

console.log(`decode-check: ok — ${fields.length} volatile fields serialize, rehydrate, and validate (${accepted.length} accepted / ${rejected.length} rejected)`)
