import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC_DIR = resolve(ROOT, 'simulator');
const DST_DIR = resolve(ROOT, 'android-app', 'www');
const FILES = ['model.onnx', 'model.onnx.data', 'model.contract.json', 'norm_stats.json'];

const sha256 = async (filePath) => {
  const buf = await readFile(filePath);
  return createHash('sha256').update(buf).digest('hex');
};

const contract = JSON.parse(await readFile(resolve(SRC_DIR, 'model.contract.json'), 'utf8'));
const norm = JSON.parse(await readFile(resolve(SRC_DIR, 'norm_stats.json'), 'utf8'));
if (
  contract.window_size !== 200 ||
  contract.sample_rate_hz !== 10 ||
  contract.mean?.length !== 6 ||
  contract.std?.length !== 6 ||
  JSON.stringify(contract.mean) !== JSON.stringify(norm.mean) ||
  JSON.stringify(contract.std) !== JSON.stringify(norm.std)
) {
  throw new Error('Canonical model contract or normalization stats mismatch.');
}

await mkdir(DST_DIR, { recursive: true });
for (const name of FILES) {
  const src = resolve(SRC_DIR, name);
  const dst = resolve(DST_DIR, name);
  const srcHash = await sha256(src);
  await copyFile(src, dst);
  const dstHash = await sha256(dst);
  if (srcHash !== dstHash) {
    throw new Error(`Checksum mismatch while syncing ${name}`);
  }
}
console.log('Synced canonical model artifacts from simulator/ to android-app/www/');
