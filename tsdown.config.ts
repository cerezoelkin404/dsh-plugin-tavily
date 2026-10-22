import { defineConfig } from 'tsdown'

/**
 * dsh-plugin-tavily dual build:
 *
 * 1. Node ESM `lib/index.mjs` — the Host half. `@deepseek-ai/*` seam and
 *    framework packages are externalized (declared as peerDependencies), so
 *    the artifact imports the single already-loaded copies rather than
 *    bundling duplicates.
 *
 * 2. Browser CJS `lib/client.js` — the Client half, fetched by the harness's
 *    client module loader at `/plugins/@dsh-external/dsh-plugin-tavily/client.js`.
 *    The banner wraps the bundle in `window.__ModuleLoader__.load({ id,
 *    factory })`; the loader's `require` answers only platform seed words,
 *    and everything else — this plugin's own card code — is inlined so the
 *    factory is self-contained.
 */

// Specifiers the browser shell seeds into the module table. dsh 0.2.1-rc.2
// seeds exactly react, react/jsx-runtime, react-dom, react-dom/client,
// @deepseek-ai/cordis, zod, @tanstack/react-virtual,
// @deepseek-ai/dsh-client-store, @deepseek-ai/dsh-client-ui-slots,
// @deepseek-ai/dsh-client-ui-primitives and @deepseek-ai/dsh-client-ui-dockkit
// — anything else required from the client factory is a load-time "missed the
// module table" throw. `id` in the load banner must equal the package name; the
// loader resolves `./client` from exports. The table grows between releases
// (0.2.1-rc.2 added zod and @tanstack/react-virtual), so entries are listed
// here even when this plugin does not require them yet: sharing the shell's
// instance is what keeps a single copy of a stateful module in the page.
const PACKAGE_ID = '@dsh-external/dsh-plugin-tavily'

const CLIENT_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
]

export default defineConfig([
  {
    name: PACKAGE_ID,
    entry: ['src/index.ts'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2022',
    dts: false,
    clean: true,
    deps: {
      neverBundle: [/@deepseek-ai\//],
    },
  },
  {
    name: `${PACKAGE_ID}/client`,
    entry: { client: 'src/client/index.ts' },
    // Browser bundle lands next to the node half (single lib/ artifact dir;
    // the entryFileNames pin keeps it exactly lib/client.js). clean must stay
    // off — a default clean would wipe the node-half output emitted above.
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    dts: false,
    clean: false,
    sourcemap: true,
    external: [...CLIENT_EXTERNALS],
    // Anything NOT in the loader module table must inline instead (this
    // plugin's own card code). A require() the table cannot answer is a
    // guaranteed runtime throw, so the rule is the table list itself: no
    // opinion for table entries (external above wins), bundle everything else.
    noExternal: (id: string) => (CLIENT_EXTERNALS.includes(id) ? undefined : true),
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
    },
    outputOptions: {
      entryFileNames: 'client.cjs',
      banner: `if (typeof window !== 'undefined') {
window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });\n} else {\nmodule.exports = {};\n}',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
