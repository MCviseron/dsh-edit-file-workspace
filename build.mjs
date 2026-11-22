import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'

const sharedExternal = [
  '@deepseek-ai/*',
  'react',
  'react/*',
  'react-dom',
  'react-dom/*',
]

await mkdir('lib', { recursive: true })

/**
 * Drop esbuild's module-provenance comments for installed packages.
 *
 * Those comments carry pnpm's virtual-store path, including a peer-resolution
 * hash (`zustand@4.4.7_@types+react@…`) that the install graph mints per
 * environment. Keeping them makes the committed bundles depend on how one
 * machine happened to resolve its store, which is exactly what CI's
 * "lib/ must match a fresh build" check is there to catch. Source comments
 * (`// src/...`) stay, so a bundle still maps back to this repository.
 */
function stripPackageComments(code) {
  return code.replace(/^\/\/ (?:\.\.\/)*node_modules\/.*\n/gm, '')
}

const host = await build({
  entryPoints: ['src/index.ts'],
  write: false,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  external: sharedExternal,
  sourcemap: false,
  logLevel: 'info',
})

await writeFile('lib/index.js', stripPackageComments(host.outputFiles[0]?.text ?? ''), 'utf8')

const client = await build({
  entryPoints: ['src/client/index.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: [
    'react',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-locale/client',
  ],
  sourcemap: false,
  write: false,
  logLevel: 'info',
})

let code = stripPackageComments(client.outputFiles[0]?.text ?? '')
const useStrict = code.startsWith('"use strict";\n') ? '"use strict";\n' : code.startsWith("'use strict';\n") ? "'use strict';\n" : ''
if (useStrict !== '') code = code.slice(useStrict.length)
const wrapped = [
  'window.__ModuleLoader__.load({',
  '  id: "dsh-edit-file-workspace",',
  '  factory: (require) => {',
  useStrict,
  '    var module = { exports: {} };',
  '    var exports = module.exports;',
  '    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });',
  code,
  '    return module.exports;',
  '  }',
  '});',
  '',
].filter(line => line !== '').join('\n')

await writeFile('lib/client.js', wrapped, 'utf8')
console.log('built lib/index.js and lib/client.js')
