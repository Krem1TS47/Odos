import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

for (const file of ['content.js', 'application-run.js', 'review-panel.js']) {
  const filePath = path.resolve(__dirname, '../extension/dist', file);
  if (!fs.existsSync(filePath)) {
    console.error(`Missing ${file}. Run "npm run build" first.`);
    process.exitCode = 1;
    continue;
  }
  const bytes = fs.readFileSync(filePath);
  const compressed = zlib.gzipSync(bytes).length;
  console.log(`${file}: ${(compressed / 1024).toFixed(2)} KiB gzipped (50 KiB budget)`);
  if (compressed > 50 * 1024) process.exitCode = 1;
}
