import * as esbuild from 'esbuild'
import fs from 'node:fs'

fs.rmSync('public/assets', { recursive: true, force: true })
const shared = { bundle: true, minify: true, outdir: 'public/assets', loader: { '.ttf': 'file', '.woff2': 'file', '.woff': 'file' }, assetNames: '[name]-[hash]', publicPath: '/assets', logLevel: 'warning' }

await Promise.all([
  // The room (and Monaco with it) is a separate entry, so the other pages stay light.
  esbuild.build({ ...shared, entryPoints: { main: 'src/main.js', room: 'src/room/index.js' }, format: 'esm', splitting: true, chunkNames: 'chunk-[hash]' }),
  esbuild.build({
    ...shared,
    format: 'iife',
    entryPoints: {
      'editor.worker': 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js',
      'ts.worker': 'node_modules/monaco-editor/esm/vs/language/typescript/ts.worker.js',
      'json.worker': 'node_modules/monaco-editor/esm/vs/language/json/json.worker.js',
      'css.worker': 'node_modules/monaco-editor/esm/vs/language/css/css.worker.js',
      'html.worker': 'node_modules/monaco-editor/esm/vs/language/html/html.worker.js',
    },
  }),
])
