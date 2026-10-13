/**
 * `@dsh-external/dsh-plugin-tavily`: a DeepSeek Harness bundle plugin that registers a
 * Tavily-backed `WebSearchProvider` into the `ctx.web` seam and exposes its configurable
 * section to the web settings surface (`设置 → 插件 → 网页搜索`, card `web-search-tavily`).
 *
 * A function/namespace plugin (`inject: ['web']`) — it registers INTO the seam's
 * provider registry and does not own the `ctx.web` key. Once installed, select the
 * provider with `searchProvider: tavily` (web config) or `DSH_WEB_SEARCH_PROVIDER=tavily`.
 *
 * The API key never needs to enter a configuration file: the section names a credential
 * reference (`apiKeyEnv`, default `TAVILY_API_KEY`), the provider resolves it per search
 * through the credentials seam (or the launching environment), and the settings card
 * writes it through the credentials domain, never into the section.
 *
 * @module dsh-plugin-tavily
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import type { WebFetchProvider, WebFetchRequest, WebFetchResult, WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web'
// Type-only: pulls the ctx.webServer Context merge so the probe route is typed.
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  FirecrawlFetchProvider,
  TavilySearchProvider,
  TavilyExtractProvider,
  TAVILY_DEFAULT_API_KEY_ENV,
  TAVILY_DEFAULT_BASE_URL,
  TAVILY_DEFAULT_CACHE_BYPASS_FRESH,
  TAVILY_DEFAULT_CACHE_MAX_ENTRIES,
  TAVILY_DEFAULT_CACHE_TTL_MS,
  TAVILY_DEFAULT_CHUNKS_PER_SOURCE,
  TAVILY_DEFAULT_INCLUDE_ANSWER,
  TAVILY_DEFAULT_INCLUDE_RAW_CONTENT,
  TAVILY_DEFAULT_MAX_RESULTS,
  TAVILY_DEFAULT_RETRY_MAX_ATTEMPTS,
  TAVILY_DEFAULT_SEARCH_DEPTH,
  TAVILY_DEFAULT_TIMEOUT,
  TAVILY_DEFAULT_TOPIC,
  TAVILY_EXTRACT_PROVIDER_ID,
  TAVILY_PROVIDER_ID,
  FIRECRAWL_DEFAULT_API_KEY_ENV,
  FIRECRAWL_DEFAULT_BASE_URL,
  FIRECRAWL_PROVIDER_ID,
} from './provider'
import type { DelegateFetch, DelegateSearch, FetchEngine, FirecrawlProviderOptions, TavilySearchProviderOptions } from './provider'

export {
  TAVILY_DEFAULT_API_KEY_ENV,
  TAVILY_DEFAULT_BASE_URL,
  TAVILY_DEFAULT_CACHE_BYPASS_FRESH,
  TAVILY_DEFAULT_CACHE_MAX_ENTRIES,
  TAVILY_DEFAULT_INCLUDE_ANSWER,
  TAVILY_DEFAULT_INCLUDE_RAW_CONTENT,
  TAVILY_DEFAULT_MAX_RESULTS,
  TAVILY_DEFAULT_SEARCH_DEPTH,
  TAVILY_DEFAULT_TIMEOUT,
  TAVILY_DEFAULT_TOPIC,
  TAVILY_DEFAULT_EXTRACT_PATH,
  TAVILY_DEFAULT_USAGE_PATH,
  TAVILY_EXTRACT_PROVIDER_ID,
  TAVILY_PROVIDER_ID,
  FIRECRAWL_DEFAULT_API_KEY_ENV,
  FIRECRAWL_DEFAULT_BASE_URL,
  FIRECRAWL_PROVIDER_ID,
  TavilySearchProvider,
  TavilyExtractProvider,
  FirecrawlFetchProvider,
  estimateSearchCredits,
} from './provider'
export type { DelegateFetch, FetchEngine, FirecrawlProviderOptions, TavilySearchProviderOptions } from './provider'
export type { TavilyStatus, TavilyStatusCodes } from './types'
export type { TavilyUsage } from './types'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-tavily'

/** The seams this plugin registers into: web providers + an HTTP probe route. */
export const inject = ['web', 'webServer']

/**
 * One resolved section, as the provider reads it: every `Volatile` reference in
 * {@link Config} unwrapped into the plain value a single operation uses.
 *
 * The settings layer resolves the layers for us — user (WebUI) over composition
 * (`cordis.patch.yml`) over the schema default — so this shape carries no
 * "yaml wins" bookkeeping of its own.
 */
interface ResolvedConfig {
  /** Literal Tavily API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey?: string
  /** Credential reference resolved for each search; defaults to `TAVILY_API_KEY`. */
  apiKeyEnv?: string
  /** Endpoint base; `/search` is appended. Defaults to the public API. */
  baseURL?: string
  /** Search depth sent as Tavily's `search_depth`. Defaults to `basic`. */
  searchDepth?: 'basic' | 'advanced' | 'fast' | 'ultra-fast'
  /** Topic sent as Tavily's `topic`. Defaults to `general`. */
  topic?: 'general' | 'news' | 'finance'
  /** Recency window in days; sent only when set (news/finance topics). */
  days?: number
  /** Answer request: quick (`true`/`basic`) or detailed (`advanced`). Defaults to `true`. */
  includeAnswer?: boolean | 'basic' | 'advanced'
  /** Raw content request: boolean, `markdown`, or `text`. Defaults to `false`. */
  includeRawContent?: boolean | 'markdown' | 'text'
  /** Request timeout in milliseconds. Defaults to 30000. */
  timeout?: number
  /** Snippet chunks per source (1–3). Defaults to 3. */
  chunksPerSource?: number
  /** Recency preset for news/finance topics (e.g. `day`, `week`, `month`). */
  timeRange?: 'day' | 'week' | 'month' | 'year' | 'd' | 'w' | 'm' | 'y'
  /** Include only results published/updated after this `YYYY-MM-DD`. */
  startDate?: string
  /** Include only results published/updated before this `YYYY-MM-DD`. */
  endDate?: string
  /** Collect query-related and per-source images. */
  includeImages?: boolean
  /** With `includeImages`, add a description per image. */
  includeImageDescriptions?: boolean
  /** Include the favicon URL for each result. */
  includeFavicon?: boolean
  /** Only include these domains in results. */
  includeDomains?: readonly string[]
  /** Exclude these domains from results. */
  excludeDomains?: readonly string[]
  /** Boost results from one country (general topic). */
  country?: string
  /** Default result count when a request carries no `maxResults`. Defaults to 5. */
  maxResults?: number
  /** Extra attempts after a rate-limited (429) response. Defaults to 2. */
  retryMaxAttempts?: number
  /** Query-cache TTL in seconds; `0` disables the in-memory result cache. Defaults to 0. */
  cacheTtlSeconds?: number
  /** Maximum cached search entries (LRU cap); the oldest entry is evicted past it. Defaults to 200. */
  cacheMaxEntries?: number
  /** Skip the result cache for recency-sensitive searches (news/finance topic or a time window). Defaults to true. */
  cacheBypassFresh?: boolean
  /** Optional JSON file the result cache is persisted to (survives restarts); `~/` expands, relative = cwd. Defaults to unset (disabled). */
  cacheFile?: string
  /** Concise per-search debug logging (never the key or raw response bodies). Defaults to false. */
  debug?: boolean
  /**
   * Ordered list of additional credential references (e.g. `TAVILY_API_KEY_1`,
   * `TAVILY_API_KEY_2`) forming the multi-key rotation ring together with
   * {@link apiKey} and {@link apiKeyEnv}. Refs only — keys stay in the
   * credentials store / environment. A search rotates through the ring on
   * key-level failures (429 / invalid key / insufficient credits).
   */
  apiKeyRefs?: readonly string[]
  /** How the answer and sources are formatted for the model: `plain` (default) or `footnote` (numbered citations). */
  citeFormat?: 'plain' | 'footnote'
  /** On a Tavily-side failure (timeout / network / 5xx), answer via the official DeepSeek search. `none` (default) or `deepseek`. */
  fallbackEngine?: 'none' | 'deepseek'
  /** Optional Firecrawl fetch provider: endpoint base; `/scrape` appended. Defaults to https://api.firecrawl.dev/v1. */
  firecrawlBaseURL?: string
  /** Optional Firecrawl literal API key; prefer {@link firecrawlApiKeyEnv}. */
  firecrawlApiKey?: string
  /** Firecrawl credential reference resolved for each fetch; defaults to `FIRECRAWL_API_KEY`. */
  firecrawlApiKeyEnv?: string
  /** @deprecated Use {@link maxResults} instead. */
  numResults?: number
  /**
   * Which engine answers `web_search`. `tavily` (default): this provider; if a
   * key is set, Tavily with that key, else keyless. `deepseek`: the official
   * DeepSeek search (useful to switch back without uninstalling). This is the
   * card's engine switch — the single, non-overlapping provider selector.
   */
  engine?: 'tavily' | 'deepseek'
  /**
   * Which engine answers `web_fetch`. `tavily-extract` (default): this plugin's
   * Extract provider. `http`: the official HTTP retriever. `firecrawl`: the
   * Firecrawl scrape provider (own key, default ref `FIRECRAWL_API_KEY`). The
   * plugin stays elected as `web.fetchProvider: tavily-extract`; this switch
   * delegates underneath so the seam is never ambiguous.
   */
  fetchEngine?: FetchEngine
}

/**
 * Plugin config, as cordis hands it to {@link apply}: one `Volatile` reference
 * per field. A reference is stable for the life of the plugin while its value
 * is updated in place, so `apply` reads every field per operation instead of
 * capturing the value it saw at mount — a WebUI edit then reaches the next
 * search without a reload.
 *
 * Fields the schema declares a `.default()` for are non-optional here; the rest
 * stay `| undefined` because a deployment may leave them out entirely.
 */
export interface Config {
  /** Literal Tavily API key; prefer {@link Config.apiKeyEnv} so no secret enters configuration files. */
  apiKey: Volatile<string | undefined>
  /** Credential reference resolved for each search; defaults to `TAVILY_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** Endpoint base; `/search` is appended. Falls back to the launch environment, then the public API. */
  baseURL: Volatile<string | undefined>
  /** Search depth sent as Tavily's `search_depth`. */
  searchDepth: Volatile<'basic' | 'advanced' | 'fast' | 'ultra-fast'>
  /** Topic sent as Tavily's `topic`. */
  topic: Volatile<'general' | 'news' | 'finance'>
  /** Recency window in days; sent only when set (news/finance topics). */
  days: Volatile<number | undefined>
  /** Answer request: quick (`true`/`basic`) or detailed (`advanced`). */
  includeAnswer: Volatile<boolean | 'basic' | 'advanced'>
  /** Raw content request: boolean, `markdown`, or `text`. */
  includeRawContent: Volatile<boolean | 'markdown' | 'text'>
  /** Request timeout in milliseconds. */
  timeout: Volatile<number>
  /** Snippet chunks per source (1–3). */
  chunksPerSource: Volatile<number>
  /** Recency preset for news/finance topics (e.g. `day`, `week`, `month`). */
  timeRange: Volatile<'day' | 'week' | 'month' | 'year' | 'd' | 'w' | 'm' | 'y' | undefined>
  /** Include only results published/updated after this `YYYY-MM-DD`. */
  startDate: Volatile<string | undefined>
  /** Include only results published/updated before this `YYYY-MM-DD`. */
  endDate: Volatile<string | undefined>
  /** Collect query-related and per-source images. */
  includeImages: Volatile<boolean>
  /** With `includeImages`, add a description per image. */
  includeImageDescriptions: Volatile<boolean>
  /** Include the favicon URL for each result. */
  includeFavicon: Volatile<boolean>
  /** Only include these domains in results. */
  includeDomains: Volatile<string[]>
  /** Exclude these domains from results. */
  excludeDomains: Volatile<string[]>
  /** Boost results from one country (general topic). */
  country: Volatile<string | undefined>
  /** Default result count when a request carries no `maxResults`. */
  maxResults: Volatile<number>
  /** Extra attempts after a rate-limited (429) response. */
  retryMaxAttempts: Volatile<number>
  /** Query-cache TTL in seconds; `0` disables the in-memory result cache. */
  cacheTtlSeconds: Volatile<number>
  /** Maximum cached search entries (LRU cap); the oldest entry is evicted past it. */
  cacheMaxEntries: Volatile<number>
  /** Skip the result cache for recency-sensitive searches (news/finance topic or a time window). */
  cacheBypassFresh: Volatile<boolean>
  /** Optional JSON file the result cache is persisted to (survives restarts); `~/` expands, relative = cwd. */
  cacheFile: Volatile<string | undefined>
  /** Concise per-search debug logging (never the key or raw response bodies). */
  debug: Volatile<boolean>
  /**
   * Ordered list of additional credential references (e.g. `TAVILY_API_KEY_1`,
   * `TAVILY_API_KEY_2`) forming the multi-key rotation ring together with
   * {@link Config.apiKey} and {@link Config.apiKeyEnv}. Refs only — keys stay in
   * the credentials store / environment. A search rotates through the ring on
   * key-level failures (429 / invalid key / insufficient credits).
   */
  apiKeyRefs: Volatile<string[]>
  /** How the answer and sources are formatted for the model: `plain` (default) or `footnote` (numbered citations). */
  citeFormat: Volatile<'plain' | 'footnote'>
  /** On a Tavily-side failure (timeout / network / 5xx), answer via the official DeepSeek search. `none` (default) or `deepseek`. */
  fallbackEngine: Volatile<'none' | 'deepseek'>
  /** Optional Firecrawl fetch provider: endpoint base; `/scrape` appended. */
  firecrawlBaseURL: Volatile<string | undefined>
  /** Optional Firecrawl literal API key; prefer {@link Config.firecrawlApiKeyEnv}. */
  firecrawlApiKey: Volatile<string | undefined>
  /** Firecrawl credential reference resolved for each fetch; defaults to `FIRECRAWL_API_KEY`. */
  firecrawlApiKeyEnv: Volatile<string>
  /** @deprecated Use {@link Config.maxResults} instead. */
  numResults: Volatile<number | undefined>
  /**
   * Which engine answers `web_search`. `tavily` (default): this provider; if a
   * key is set, Tavily with that key, else keyless. `deepseek`: the official
   * DeepSeek search (useful to switch back without uninstalling). This is the
   * card's engine switch — the single, non-overlapping provider selector.
   */
  engine: Volatile<'tavily' | 'deepseek'>
  /**
   * Which engine answers `web_fetch`. `tavily-extract` (default): this plugin's
   * Extract provider. `http`: the official HTTP retriever. `firecrawl`: the
   * Firecrawl scrape provider (own key, default ref `FIRECRAWL_API_KEY`). The
   * plugin stays elected as `web.fetchProvider: tavily-extract`; this switch
   * delegates underneath so the seam is never ambiguous.
   */
  fetchEngine: Volatile<FetchEngine>
}

export const Config = z.object({
  apiKey: z.string().role('secret').description('Literal Tavily API key. Prefer storing the key through the credentials service instead.').volatile(),
  apiKeyEnv: z.string().role('credential-ref').description('Credential reference (environment variable name) resolved for each search.').default(TAVILY_DEFAULT_API_KEY_ENV).volatile(),
  baseURL: z.string().description('Tavily-compatible endpoint base; `/search` is appended.').volatile(),
  searchDepth: z.union(['basic', 'advanced', 'fast', 'ultra-fast'] as const).description('Search depth: basic (balanced), advanced (deeper), fast, ultra-fast (lowest latency).').default(TAVILY_DEFAULT_SEARCH_DEPTH).volatile(),
  topic: z.union(['general', 'news', 'finance'] as const).description('Search topic: general web, news, or finance.').default(TAVILY_DEFAULT_TOPIC).volatile(),
  days: z.number().step(1).min(1).max(365).description('Recency window in days; used with news/finance topics.').volatile(),
  includeAnswer: z.union([z.boolean(), z.union(['basic', 'advanced'] as const)]).description('Answer request: true/basic quick, advanced detailed.').default(TAVILY_DEFAULT_INCLUDE_ANSWER).volatile(),
  includeRawContent: z.union([z.boolean(), z.union(['markdown', 'text'] as const)]).description('Raw page content: boolean, markdown, or text; greatly increases context token usage.').default(TAVILY_DEFAULT_INCLUDE_RAW_CONTENT).volatile(),
  timeout: z.number().step(100).min(1000).description('Request timeout in milliseconds.').default(TAVILY_DEFAULT_TIMEOUT).volatile(),
  chunksPerSource: z.number().step(1).min(1).max(3).description('Snippet chunks per source (1–3); larger is richer, more tokens.').default(TAVILY_DEFAULT_CHUNKS_PER_SOURCE).volatile(),
  timeRange: z.union(['day', 'week', 'month', 'year', 'd', 'w', 'm', 'y'] as const).description('Recency preset for news/finance topics.').volatile(),
  startDate: z.string().description('Include only results after this YYYY-MM-DD date.').volatile(),
  endDate: z.string().description('Include only results before this YYYY-MM-DD date.').volatile(),
  includeImages: z.boolean().description('Collect query-related and per-source images.').default(false).volatile(),
  includeImageDescriptions: z.boolean().description('With includeImages, add a description per image.').default(false).volatile(),
  includeFavicon: z.boolean().description('Include the favicon URL for each result.').default(false).volatile(),
  includeDomains: z.array(z.string()).description('Only include these domains in results.').volatile(),
  excludeDomains: z.array(z.string()).description('Exclude these domains from results.').volatile(),
  country: z.string().description('Boost results from one country (general topic).').volatile(),
  maxResults: z.number().step(1).min(1).max(20).description('Default number of web results per search.').default(TAVILY_DEFAULT_MAX_RESULTS).volatile(),
  retryMaxAttempts: z.number().step(1).min(0).max(5).description('Extra attempts after a rate-limited (429) response.').default(TAVILY_DEFAULT_RETRY_MAX_ATTEMPTS).volatile(),
  cacheTtlSeconds: z.number().step(1).min(0).max(3600).description('Query-cache TTL in seconds (0 disables the cache).').default(TAVILY_DEFAULT_CACHE_TTL_MS / 1000).volatile(),
  cacheMaxEntries: z.number().step(1).min(1).max(10000).description('Maximum cached search entries (LRU cap; the oldest entry is evicted past it).').default(TAVILY_DEFAULT_CACHE_MAX_ENTRIES).volatile(),
  cacheBypassFresh: z.boolean().description('Skip the result cache for recency-sensitive searches (news/finance topic or a time window).').default(TAVILY_DEFAULT_CACHE_BYPASS_FRESH).volatile(),
  cacheFile: z.string().description('Optional JSON file the result cache is persisted to (`~/` expands; relative paths resolve against the working directory); unset/empty disables persistence.').volatile(),
  debug: z.boolean().description('Concise per-search debug logging (never the key or raw response bodies).').default(false).volatile(),
  apiKeyRefs: z.array(z.string().role('credential-ref')).description('Ordered extra credential references forming the multi-key rotation ring (refs only — keys stay in the credentials store / environment).').volatile(),
  citeFormat: z.union(['plain', 'footnote'] as const).description('How the answer and sources are formatted for the model: plain (Tavily answer alone) or footnote (numbered citation block).').default('plain').volatile(),
  fallbackEngine: z.union(['none', 'deepseek'] as const).description('On a Tavily-side failure (timeout / network / 5xx), answer via the official DeepSeek search instead.').default('none').volatile(),
  firecrawlBaseURL: z.string().description('Optional Firecrawl fetch provider endpoint base; `/scrape` is appended.').volatile(),
  firecrawlApiKey: z.string().role('secret').description('Optional Firecrawl literal API key; prefer the firecrawlApiKeyEnv credential reference.').volatile(),
  firecrawlApiKeyEnv: z.string().role('credential-ref').description('Firecrawl credential reference resolved for each fetch (default FIRECRAWL_API_KEY).').default(FIRECRAWL_DEFAULT_API_KEY_ENV).volatile(),
  numResults: z.number().step(1).min(1).max(20).description('Legacy alias for maxResults; prefer maxResults.').volatile(),
  engine: z.union(['tavily', 'deepseek'] as const).description('Answer web_search with Tavily (keyless if no key) or the official DeepSeek provider.').default('tavily').volatile(),
  fetchEngine: z.union(['tavily-extract', 'http', 'firecrawl'] as const).description('Answer web_fetch with Tavily Extract (default), the official HTTP retriever, or Firecrawl.').default('tavily-extract').volatile(),
})

/** Settings namespace carrying this provider's endpoint, depth, topic, and key reference. */
export const WEB_SEARCH_TAVILY_SETTINGS_NAMESPACE = 'web-search-tavily'

/**
 * Project a resolved section into the options the provider serves its next
 * search with.
 *
 * The settings layer already resolved the layers for us — user (WebUI) over
 * composition (`cordis.patch.yml`) over the schema default — so the values here
 * are authoritative as they stand. Only values the schema leaves open (the
 * endpoint, the key) fall through to the launch environment and the code
 * constants.
 *
 * @param ctx - plugin context supplying the credential and environment planes.
 * @param config - the currently authoritative section, unwrapped from its references.
 * @returns options for one search.
 */
function resolveOptions(ctx: Context, config: ResolvedConfig): TavilySearchProviderOptions {
  const effective = config
  const apiKeyEnv = credentialRef(effective.apiKeyEnv ?? TAVILY_DEFAULT_API_KEY_ENV)
  const literalApiKey = effective.apiKey !== undefined && effective.apiKey.length > 0
    ? effective.apiKey
    : undefined
  return {
    ...literalApiKey === undefined ? {} : { apiKey: literalApiKey },
    resolveApiKey: async () => {
      const credentials = ctx.get('credentials')
      if (credentials !== undefined) return (await credentials.resolve(apiKeyEnv))?.value
      // Without the seam the launching environment is the whole credential plane.
      const ambient = launchEnvironmentOf(ctx).get(apiKeyEnv)
      return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
    },
    // The multi-key rotation ring resolves each configured reference in order
    // through the same credential plane the single key uses.
    resolveKeyRefs: async (refs) => {
      const credentials = ctx.get('credentials')
      const out: Array<string | undefined> = []
      for (const ref of refs) {
        const reference = credentialRef(ref)
        if (credentials !== undefined) {
          out.push((await credentials.resolve(reference))?.value)
        } else {
          const ambient = launchEnvironmentOf(ctx).get(reference)
          out.push(ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined)
        }
      }
      return out
    },
    // The card's Tavily/DeepSeek switch travels as a normal, readable settings
    // field (`engine`), so the provider just derives it per op.
    resolveEnabled: async () => (effective.engine ?? 'tavily') === 'tavily',
    apiKeyEnv,
    baseURL: effective.baseURL ?? TAVILY_DEFAULT_BASE_URL,
    searchDepth: effective.searchDepth ?? TAVILY_DEFAULT_SEARCH_DEPTH,
    topic: effective.topic ?? TAVILY_DEFAULT_TOPIC,
    includeAnswer: effective.includeAnswer ?? TAVILY_DEFAULT_INCLUDE_ANSWER,
    includeRawContent: effective.includeRawContent ?? TAVILY_DEFAULT_INCLUDE_RAW_CONTENT,
    timeout: effective.timeout ?? TAVILY_DEFAULT_TIMEOUT,
    maxResults: effective.maxResults ?? effective.numResults ?? TAVILY_DEFAULT_MAX_RESULTS,
    ...effective.days !== undefined ? { days: effective.days } : {},
    ...effective.chunksPerSource !== undefined ? { chunksPerSource: effective.chunksPerSource } : {},
    ...effective.timeRange !== undefined ? { timeRange: effective.timeRange } : {},
    ...effective.startDate !== undefined ? { startDate: effective.startDate } : {},
    ...effective.endDate !== undefined ? { endDate: effective.endDate } : {},
    ...effective.includeImages !== undefined ? { includeImages: effective.includeImages } : {},
    ...effective.includeImageDescriptions !== undefined ? { includeImageDescriptions: effective.includeImageDescriptions } : {},
    ...effective.includeFavicon !== undefined ? { includeFavicon: effective.includeFavicon } : {},
    ...effective.includeDomains !== undefined ? { includeDomains: effective.includeDomains } : {},
    ...effective.excludeDomains !== undefined ? { excludeDomains: effective.excludeDomains } : {},
    ...effective.country !== undefined ? { country: effective.country } : {},
    ...effective.retryMaxAttempts !== undefined ? { retryMaxAttempts: effective.retryMaxAttempts } : {},
    ...effective.cacheTtlSeconds !== undefined ? { cacheTtlMs: effective.cacheTtlSeconds * 1000 } : {},
    ...effective.cacheMaxEntries !== undefined ? { cacheMaxEntries: effective.cacheMaxEntries } : {},
    ...effective.cacheBypassFresh !== undefined ? { cacheBypassFresh: effective.cacheBypassFresh } : {},
    ...effective.cacheFile !== undefined ? { cacheFile: effective.cacheFile } : {},
    ...effective.debug !== undefined ? { debug: effective.debug } : {},
    ...effective.apiKeyRefs !== undefined ? { apiKeyRefs: effective.apiKeyRefs } : {},
    ...effective.citeFormat !== undefined ? { citeFormat: effective.citeFormat } : {},
    ...effective.fallbackEngine !== undefined ? { fallbackEngine: effective.fallbackEngine } : {},
    fetchEngine: effective.fetchEngine ?? 'tavily-extract',
    log: (message: string) => { ctx.logger('dsh-plugin-tavily').info(message) },
  }
}

/**
 * Build the official DeepSeek search used when the card's engine switch is
 * `deepseek`. The web seam deliberately exposes no public provider-lookup API,
 * so this reads the registry through the runtime's internal map (guarded: an
 * absent map yields no delegate). It looks for a registered provider whose id
 * is `deepseek` (or contains `deepseek`) and is `available()`. If none exists,
 * the provider throws a clear error instead of silently degrading.
 */
function deepseekSearch(ctx: Context): DelegateSearch {
  return async (request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult | undefined> => {
    const web = ctx.web as unknown as { searchProviders?: Map<string, WebSearchProvider> }
    const providers = web.searchProviders
    if (providers === undefined) return undefined
    const direct = providers.get('deepseek')
    const secondary = direct ?? [...providers.values()].find(provider => (
      provider.id !== TAVILY_PROVIDER_ID && provider.id.includes('deepseek') && provider.available()
    ))
    if (secondary === undefined || !secondary.available()) return undefined
    return secondary.search(request, signal)
  }
}

/**
 * Build a fetch delegate for the card's fetch-engine switch (`http` /
 * `firecrawl`). Same internal-map read as {@link deepseekSearch}: the web seam
 * has no public provider-lookup API. An absent map or missing/unavailable
 * provider yields `undefined` so the extract provider can throw a clear error.
 */
function registeredFetch(ctx: Context, id: Exclude<FetchEngine, 'tavily-extract'>): DelegateFetch {
  return async (request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult | undefined> => {
    const web = ctx.web as unknown as { fetchProviders?: Map<string, WebFetchProvider> }
    const provider = web.fetchProviders?.get(id)
    if (provider === undefined || !provider.available()) return undefined
    return provider.fetch(request, signal)
  }
}

/**
 * Resolve the web seam's configured search-provider id (`config.searchProvider`
 * ?? `DSH_WEB_SEARCH_PROVIDER`), or `undefined` when selection is left to the
 * seam's auto-selection rules.
 *
 * This is an informational read of a runtime-internal field; it never mutates
 * anything and is only used to warn when the active provider is not Tavily.
 */
function configuredSearchProviderId(ctx: Context): string | undefined {
  const web = ctx.web as unknown as { searchProviderId?: string }
  return web.searchProviderId
}

/**
 * Project the resolved section into options for the optional Firecrawl fetch
 * provider. Same contract as {@link resolveOptions}: the settings layer has
 * already resolved user over composition over default. Firecrawl only answers
 * URL retrieval (the fetch seam); search always stays on Tavily.
 * @param ctx - plugin context supplying the credential and environment planes.
 * @param config - the currently authoritative section, unwrapped from its references.
 * @returns options for one Firecrawl fetch.
 */
function resolveFirecrawlOptions(ctx: Context, config: ResolvedConfig): FirecrawlProviderOptions {
  const effective = config
  const apiKeyEnv = credentialRef(effective.firecrawlApiKeyEnv ?? FIRECRAWL_DEFAULT_API_KEY_ENV)
  const literalKey = effective.firecrawlApiKey !== undefined && effective.firecrawlApiKey.length > 0
    ? effective.firecrawlApiKey
    : undefined
  return {
    ...literalKey === undefined ? {} : { apiKey: literalKey },
    resolveApiKey: async () => {
      const credentials = ctx.get('credentials')
      if (credentials !== undefined) return (await credentials.resolve(apiKeyEnv))?.value
      const ambient = launchEnvironmentOf(ctx).get(apiKeyEnv)
      return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
    },
    apiKeyEnv,
    baseURL: effective.firecrawlBaseURL ?? FIRECRAWL_DEFAULT_BASE_URL,
    timeout: effective.timeout ?? TAVILY_DEFAULT_TIMEOUT,
    ...effective.debug !== undefined ? { debug: effective.debug } : {},
    log: (message: string) => { ctx.logger('dsh-plugin-tavily').info(message) },
  }
}

/**
 * Unwrap every `Volatile` reference of one validated section into the plain
 * values a single operation reads.
 *
 * The plugin framework no longer routes a provider's config through a settings
 * section it installs itself: `dsh-settings` derives the form from the exported
 * {@link Config} schema and the Loader entry id, resolves the layers, and keeps
 * the reference in place. Reading the reference per operation is what makes a
 * WebUI edit reach the next search.
 * @param config - the validated config handed to {@link apply}.
 * @returns the plain values, with `undefined` for fields no layer set.
 */
function readConfig(config: Config): ResolvedConfig {
  return {
    apiKey: config.apiKey.get(),
    apiKeyEnv: config.apiKeyEnv.get(),
    baseURL: config.baseURL.get(),
    searchDepth: config.searchDepth.get(),
    topic: config.topic.get(),
    days: config.days.get(),
    includeAnswer: config.includeAnswer.get(),
    includeRawContent: config.includeRawContent.get(),
    timeout: config.timeout.get(),
    chunksPerSource: config.chunksPerSource.get(),
    timeRange: config.timeRange.get(),
    startDate: config.startDate.get(),
    endDate: config.endDate.get(),
    includeImages: config.includeImages.get(),
    includeImageDescriptions: config.includeImageDescriptions.get(),
    includeFavicon: config.includeFavicon.get(),
    includeDomains: config.includeDomains.get(),
    excludeDomains: config.excludeDomains.get(),
    country: config.country.get(),
    maxResults: config.maxResults.get(),
    retryMaxAttempts: config.retryMaxAttempts.get(),
    cacheTtlSeconds: config.cacheTtlSeconds.get(),
    cacheMaxEntries: config.cacheMaxEntries.get(),
    cacheBypassFresh: config.cacheBypassFresh.get(),
    cacheFile: config.cacheFile.get(),
    debug: config.debug.get(),
    apiKeyRefs: config.apiKeyRefs.get(),
    citeFormat: config.citeFormat.get(),
    fallbackEngine: config.fallbackEngine.get(),
    firecrawlBaseURL: config.firecrawlBaseURL.get(),
    firecrawlApiKey: config.firecrawlApiKey.get(),
    firecrawlApiKeyEnv: config.firecrawlApiKeyEnv.get(),
    numResults: config.numResults.get(),
    engine: config.engine.get(),
    fetchEngine: config.fetchEngine.get(),
  }
}

/** Register the Tavily search provider with `ctx.web`. */
export function apply(ctx: Context, config: Config): void {
  // One read per operation, never a snapshot captured at mount: the references
  // stay stable while their values are replaced by a settings write.
  const current = (): ResolvedConfig => readConfig(config)
  const provider = new TavilySearchProvider(
    () => resolveOptions(ctx, current()),
    // When the card's engine switch is `deepseek`, answer through the official
    // DeepSeek provider (the one registered by dsh-web-search-deepseek).
    () => deepseekSearch(ctx),
  )
  ctx.web.registerSearchProvider(provider)
  // Dual-half: also register a Tavily Extract-backed fetch provider. The
  // plugin's cordis.patch.yml elects it (`fetchProvider: tavily-extract`).
  ctx.web.registerFetchProvider(
    new TavilyExtractProvider(
      () => resolveOptions(ctx, current()),
      (id) => registeredFetch(ctx, id),
    ),
  )
  // Optional second fetch provider: Firecrawl-backed page retrieval. The card's
  // fetch-engine switch delegates here while `tavily-extract` stays elected;
  // yaml `fetchProvider: firecrawl` still selects it directly.
  ctx.web.registerFetchProvider(
    new FirecrawlFetchProvider(() => resolveFirecrawlOptions(ctx, current())),
  )
  // Server-side probe so the card can test a stored key (browsers cannot read
  // stored secrets back). POST /api/tavily-probe { apiKey?, clearKey? }.
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/tavily-probe',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, code: 'other', error: 'method not allowed' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const draft = typeof body.apiKey === 'string' ? body.apiKey : undefined
        const clearKey = body.clearKey === true
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(await provider.probe(draft, clearKey)))
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        if (detail === 'invalid JSON body' || detail === 'body too large') {
          sendJson(res, 400, { ok: false, code: 'other', error: detail })
          return
        }
        sendJson(res, 200, { ok: false, code: 'other', error: detail })
      }
    },
  })
  // Server-side status for the card's indicator: GET /api/tavily-status reads
  // the stored key (browsers cannot read it) and Tavily GET /usage — which
  // costs no search credits — then reports ok/low/error in a structured payload.
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/tavily-status',
    handler: async (req, res) => {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, code: 'other', error: 'method not allowed' })
        return
      }
      try {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(await provider.status()))
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        sendJson(res, 200, { ok: false, code: 'other', error: detail, checkedAt: Date.now() })
      }
    },
  })
  warnIfNotActiveSearchProvider(ctx)
}

/** Serialize a JSON response. */
function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

/** Read and parse a small JSON request body. */
function readJsonBody(req: IncomingMessage, limit = 4096): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolve({})
        return
      }
      try {
        const json = JSON.parse(text)
        resolve(json !== null && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : {})
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Warn when another provider is elected for `web_search` instead of this
 * plugin's `tavily`. Because the bundle now elects `tavily` itself
 * (`web.searchProvider: tavily`), a fresh install should not hit this; it fires
 * only if a later `web` patch overrides the provider. `engine` (the card switch)
 * selects between Tavily and official DeepSeek underneath the single provider.
 */
function warnIfNotActiveSearchProvider(ctx: Context): void {
  const logger = ctx.logger('dsh-plugin-tavily')
  const active = configuredSearchProviderId(ctx)
  const FIX = 'ensure web.config.searchProvider: tavily in cordis.patch.yml (the plugin already sets it), then restart dsh.'
  if (active !== undefined && active !== TAVILY_PROVIDER_ID) {
    logger.warn(
      `web_search is currently configured to the "${active}" search provider, NOT Tavily.`
      + ` To use this plugin, ${FIX}`,
    )
  } else if (active === undefined) {
    logger.warn(
      'no web search provider is explicitly selected; the seam auto-selects.'
      + ` If web_search is answered by another provider (e.g. deepseek) and reports a missing DeepSeek key, ${FIX}`,
    )
  }
}
