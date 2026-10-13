/**
 * Artifact pin for the host half's configuration contract.
 *
 * dsh 0.2.0-rc.2 dropped the settings seam a plugin used to install its own
 * section through: `@deepseek-ai/dsh-settings` now derives every plugin's form
 * from its exported `Config` schema and its Loader entry id, and hands `apply`
 * the validated config with each field wrapped in a `Volatile` reference. Two
 * failure modes this test keeps from returning:
 *
 *  1. a named import of a removed export (`installSettingsSection`,
 *     `settingsNamespace`) — a SyntaxError at plugin load;
 *  2. reading a config field as a plain value instead of through `.get()`,
 *     which silently yields a reference object where a string belongs.
 *
 * Usage: pnpm build && node tests/settings-export-compat.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const built = readFileSync(join(here, '../lib/index.mjs'), 'utf8')

assert.doesNotMatch(
  built,
  /import\s*\{[^}]*\binstallSettingsSection\b/,
  'host bundle must not named-import installSettingsSection (removed in dsh-settings@0.1.2)',
)
assert.doesNotMatch(
  built,
  /import\s*\{[^}]*\bsettingsNamespace\b/,
  'host bundle must not named-import settingsNamespace (removed in dsh-settings@0.1.2)',
)
assert.doesNotMatch(
  built,
  /from\s*["']@deepseek-ai\/dsh-settings["']/,
  'host bundle must not runtime-import @deepseek-ai/dsh-settings; the framework derives the form from the exported Config schema',
)
assert.doesNotMatch(
  built,
  /installSection|\.settings\.register\(/,
  'host bundle must not install its own settings section; the Loader entry id names the namespace',
)

// The Volatile read path: every field apply() consumes is unwrapped per call.
assert.match(
  built,
  /config\.apiKey\.get\(\)/,
  'host bundle must read the API key through its Volatile reference',
)
assert.match(
  built,
  /config\.apiKeyEnv\.get\(\)/,
  'host bundle must read the credential reference through its Volatile reference',
)
assert.match(
  built,
  /launchEnvironmentOf\(/,
  'host bundle must resolve environment fallbacks through launchEnvironmentOf(ctx), not process.env',
)
assert.doesNotMatch(
  built,
  /process\.env\[/,
  'host bundle must not read process.env directly; the launcher snapshot records which layer supplied a value',
)

const patch = readFileSync(join(here, '../cordis.patch.yml'), 'utf8')
assert.match(
  patch,
  /^\s+searchProvider:\s*tavily\s*$/m,
  'bundle patch must elect web.searchProvider: tavily',
)
assert.match(
  patch,
  /^\s+fetchProvider:\s*tavily-extract\s*$/m,
  'bundle patch must elect web.fetchProvider: tavily-extract (else web_fetch throws WEB_PROVIDER_AMBIGUOUS)',
)
assert.match(
  patch,
  /^\s+- id:\s*web-search-tavily\s*$/m,
  'bundle patch must insert the entry under the web-search-tavily Loader id (the settings namespace)',
)

console.log('OK — host bundle reads Volatile refs + launchEnvironmentOf; no settings seam; patch elects tavily + tavily-extract')
