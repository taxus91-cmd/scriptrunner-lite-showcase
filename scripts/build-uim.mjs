import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const entryFile = resolve(rootDir, 'static/uim/index.js');
const outDir = resolve(rootDir, 'static/uim/dist');

mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [entryFile],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['es2020'],
  minify: true,
  outfile: resolve(outDir, 'bundle.js')
});

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ScriptForge UI Modifications</title>
  </head>
  <body>
    <script src="./bundle.js"></script>
  </body>
</html>
`;

writeFileSync(resolve(outDir, 'index.html'), html, 'utf8');
console.log('[build-uim] Built static/uim/dist/index.html and static/uim/dist/bundle.js');
