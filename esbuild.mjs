import esbuild from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const watch = process.argv.includes('--watch');
const root = dirname(fileURLToPath(import.meta.url));
const builds = [
  { entryPoints: [join(root, 'src/extension.ts')], outfile: join(root, 'dist/extension.js'), platform: 'node', format: 'cjs', external: ['vscode'] },
  { entryPoints: [join(root, 'src/webview/main.ts')], outfile: join(root, 'dist/webview.js'), platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' } },
  { entryPoints: [join(root, 'node_modules/pdfjs-dist/build/pdf.worker.mjs')], outfile: join(root, 'dist/pdf.worker.js'), platform: 'browser', format: 'esm' },
];

for (const options of builds) {
  const context = await esbuild.context({ ...options, bundle: true, sourcemap: true, minify: !watch, logLevel: 'info' });
  if (watch) await context.watch(); else { await context.rebuild(); await context.dispose(); }
}
