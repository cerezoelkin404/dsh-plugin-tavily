/**
 * Pin for the card's fetch-engine switch: `web.fetchProvider` stays
 * `tavily-extract`, and TavilyExtractProvider delegates `http` / `firecrawl`
 * (or extracts itself) based on `fetchEngine`.
 *
 * Usage: pnpm build && node tests/fetch-engine.mjs
 */
import assert from 'node:assert/strict'
import { TavilyExtractProvider } from '../lib/index.mjs'

const PAGE = {
  url: 'https://example.com',
  statusCode: 200,
  body: { kind: 'text', content: 'hello' },
  truncated: false,
}

function options(fetchEngine) {
  return {
    baseURL: 'https://api.tavily.com',
    searchDepth: 'basic',
    topic: 'general',
    includeAnswer: true,
    includeRawContent: false,
    fetchEngine,
    resolveApiKey: async () => {
      throw new Error('Tavily key must not be resolved when fetchEngine delegates')
    },
  }
}

{
  const calls = []
  const provider = new TavilyExtractProvider(
    () => options('http'),
    (id) => async () => {
      calls.push(id)
      return PAGE
    },
  )
  const result = await provider.fetch({ url: 'https://example.com' })
  assert.equal(result.body.content, 'hello')
  assert.deepEqual(calls, ['http'])
}

{
  const calls = []
  const provider = new TavilyExtractProvider(
    () => options('firecrawl'),
    (id) => async () => {
      calls.push(id)
      return PAGE
    },
  )
  const result = await provider.fetch({ url: 'https://example.com' })
  assert.equal(result.body.content, 'hello')
  assert.deepEqual(calls, ['firecrawl'])
}

{
  const provider = new TavilyExtractProvider(() => options('http'))
  await assert.rejects(
    () => provider.fetch({ url: 'https://example.com' }),
    /no http fetch is available/,
  )
}

{
  const orig = globalThis.fetch
  let extractCalls = 0
  globalThis.fetch = async () => {
    extractCalls += 1
    return new Response(
      JSON.stringify({ results: [{ url: 'https://example.com', raw_content: 'extracted' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  try {
    const provider = new TavilyExtractProvider(
      () => ({
        ...options('tavily-extract'),
        resolveApiKey: async () => 'tvly-test',
      }),
      () => {
        throw new Error('delegate must not run for tavily-extract')
      },
    )
    const result = await provider.fetch({ url: 'https://example.com' })
    assert.equal(extractCalls, 1)
    assert.equal(result.body.content, 'extracted')
  } finally {
    globalThis.fetch = orig
  }
}

console.log('OK — fetchEngine http/firecrawl delegates; tavily-extract extracts')
