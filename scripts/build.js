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

  // Step 4: Verify Content Script Performance Budget (< 50 KB gzipped)
  for (const file of ['content.js', 'application-run.js', 'review-panel.js']) {
    const contentPath = path.resolve(outDir, file);
    const rawBytes = fs.readFileSync(contentPath);
    const gzipped = zlib.gzipSync(rawBytes);
    const rawKb = (rawBytes.length / 1024).toFixed(2);
    const gzipKb = (gzipped.length / 1024).toFixed(2);

    console.log(`\n📊 Performance Budget Check:`);
    console.log(`   ${file} raw: ${rawKb} KB`);
    console.log(`   Content script gzipped: ${gzipKb} KB (Budget: < 50 KB)`);

    if (gzipped.length > 50 * 1024) {
      console.error(`❌ Content script exceeded budget! (${gzipKb} KB > 50 KB)`);
      process.exit(1);
    } else {
      console.log(`✅ Content script is well within budget!`);
    }
  }

  console.log('\n🎉 Build completed successfully! Extension ready in extension/dist/');
}

runBuild().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
