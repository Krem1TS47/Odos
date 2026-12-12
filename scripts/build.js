import { build } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(rootDir, 'extension/dist');

async function runBuild() {
  process.env.NODE_ENV ??= 'production';
  console.log('🚀 Building Odos Extension...');

  // Ensure clean output directory
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  const alias = {
    '@core': path.resolve(rootDir, 'extension/src/core'),
    '@content': path.resolve(rootDir, 'extension/src/content'),
    '@background': path.resolve(rootDir, 'extension/src/background'),
    '@dashboard': path.resolve(rootDir, 'extension/src/dashboard'),
    '@popup': path.resolve(rootDir, 'extension/src/popup'),
    '@ui': path.resolve(rootDir, 'extension/src/components/ui'),
    '@lib': path.resolve(rootDir, 'extension/src/lib')
  };

  // Build identifier: shown in the review panel, the popup and chrome://extensions so a stale
  // load is obvious at a glance.
  const buildId = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
  const define = { __ODOS_BUILD__: JSON.stringify(buildId) };
  console.log(`\n🏷  Build id: ${buildId}`);

  // Step 1: Build Pages & Background (ES Module)
  console.log('\n📦 Step 1: Building Dashboard, Popup & Background...');
  await build({
    root: path.resolve(rootDir, 'extension'),
    plugins: [react()],
    resolve: { alias },
    define,
    build: {
      outDir,
      emptyOutDir: false,
      rollupOptions: {
        input: {
          dashboard: path.resolve(rootDir, 'extension/dashboard.html'),
          popup: path.resolve(rootDir, 'extension/popup.html'),
          background: path.resolve(rootDir, 'extension/src/background/index.ts')
        },
        output: {
          entryFileNames: (chunkInfo) => {
            if (chunkInfo.name === 'background') return 'background.js';
            return 'assets/[name]-[hash].js';
          },
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]'
        }
      }
    }
  });

  // Only the listener and submission guard are injected on page load. Fill and review run on request.
  for (const [name, entry, file] of [
    ['OdosContent', 'index.ts', 'content.js'],
    ['OdosApplication', 'run/applicationRun.ts', 'application-run.js'],
    ['OdosReview', 'ui/panel.ts', 'review-panel.js']
  ]) {
    await build({
      root: path.resolve(rootDir, 'extension'),
      resolve: { alias },
      define,
      build: {
        outDir,
        emptyOutDir: false,
        // MV3 needs Chrome 88+, and the unpacked build runs in a current Chrome. Targeting ES2022
        // keeps class fields native instead of shipping a helper call per field (~1.5 KB gzipped).
        target: 'es2022',
        lib: { entry: path.resolve(rootDir, 'extension/src/content', entry), name, formats: ['iife'], fileName: () => file }
      }
    });
  }

  // Step 3: Copy manifest.json & public static assets
  console.log('\n📄 Step 3: Copying manifest and assets...');
  {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'extension/manifest.json'), 'utf-8'));
    manifest.version_name = `${manifest.version} (build ${buildId})`;
    fs.writeFileSync(path.resolve(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');
  }

  const publicDir = path.resolve(rootDir, 'extension/public');
  if (fs.existsSync(publicDir)) {
    fs.cpSync(publicDir, outDir, { recursive: true });
  }

  // Step 4: Verify size budgets (gzipped). content.js is injected into every matching page at
  // document_start, so it stays small. The other two are injected from disk only after the
  // applicant starts a fill, so they get a looser limit that still catches runaway growth.
  const budgetsKb = { 'content.js': 50, 'application-run.js': 80, 'review-panel.js': 80 };
  for (const [file, budgetKb] of Object.entries(budgetsKb)) {
    const contentPath = path.resolve(outDir, file);
    const rawBytes = fs.readFileSync(contentPath);
    const gzipped = zlib.gzipSync(rawBytes);
    const rawKb = (rawBytes.length / 1024).toFixed(2);
    const gzipKb = (gzipped.length / 1024).toFixed(2);

    console.log(`\n📊 Size Budget Check:`);
    console.log(`   ${file} raw: ${rawKb} KB`);
    console.log(`   Gzipped: ${gzipKb} KB (Budget: < ${budgetKb} KB)`);

    if (gzipped.length > budgetKb * 1024) {
      console.error(`❌ ${file} exceeded its budget! (${gzipKb} KB > ${budgetKb} KB)`);
      process.exit(1);
    } else {
      console.log(`✅ ${file} is within budget.`);
    }
  }

  console.log('\n🎉 Build completed successfully! Extension ready in extension/dist/');
}

runBuild().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
