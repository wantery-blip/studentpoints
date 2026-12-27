import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DRAW_CARD_DEFAULTS } from '../src/domain.mjs';

const distDir = resolve('dist');
const indexPath = resolve(distDir, 'index.html');
assert(existsSync(indexPath), '找不到 dist/index.html；請先執行 npm run build');
const html = readFileSync(indexPath, 'utf8');
assert(!html.includes('/src/main.tsx'), '建置結果仍引用開發期 src/main.tsx');

const expectedBase = process.env.VITE_BASE_PATH || (() => {
  const [owner, repo] = (process.env.GITHUB_REPOSITORY || '').split('/');
  return owner && repo && repo.toLowerCase() !== `${owner.toLowerCase()}.github.io` ? `/${repo}/` : '/';
})();
const assetUrls = [...html.matchAll(/(?:src|href)="([^"]*assets\/[^"]+)"/g)].map(match => match[1]);
assert(assetUrls.length > 0, 'index.html 未產生 CSS 或 JavaScript 資產連結');
for (const assetUrl of assetUrls) {
  assert(assetUrl.startsWith(expectedBase), `資產路徑 ${assetUrl} 未使用預期 GitHub Pages base ${expectedBase}`);
}

assert(existsSync(resolve(distDir, 'draw-card.html')), '找不到 dist/draw-card.html');

// 檢查建置後 CSS 內所有 url(...) 都使用正確 base 且對應檔案存在於 dist/
const assetsDir = resolve(distDir, 'assets');
const cssFiles = existsSync(assetsDir) ? readdirSync(assetsDir).filter(file => file.endsWith('.css')) : [];
assert(cssFiles.length > 0, 'dist/assets/ 中找不到任何 CSS 檔案');

let verifiedCssUrlCount = 0;
for (const cssFile of cssFiles) {
  const css = readFileSync(resolve(assetsDir, cssFile), 'utf8');
  const matches = [...css.matchAll(/url\(([^)]+)\)/g)];
  for (const match of matches) {
    const rawUrl = match[1].trim().replace(/^['"]|['"]$/g, '');
    if (!rawUrl || /^(?:data:|https?:|#)/i.test(rawUrl)) continue;
    assert(rawUrl.startsWith(expectedBase), `CSS 資產路徑 ${rawUrl}（${cssFile}）未使用預期 GitHub Pages base ${expectedBase}`);
    const cleanUrl = decodeURIComponent(rawUrl.slice(expectedBase.length).split(/[?#]/)[0]);
    const targetPath = resolve(distDir, cleanUrl);
    assert(existsSync(targetPath), `CSS 資產檔案不存在於 dist/: ${cleanUrl}（來源 ${cssFile}）`);
    verifiedCssUrlCount += 1;
  }
}

// 驗證五套主題的 18 階成長圖、魔法學院 7 張 UI 素材、以及 17 張預設獎勵卡圖檔皆存在於 dist/
const requiredAssets = [];
for (let stage = 1; stage <= 18; stage += 1) {
  const num = String(stage).padStart(2, '0');
  requiredAssets.push(`forest-assets/growth-stages-18/student-growth-stage-${num}.png`);
  requiredAssets.push(`ocean-emoji/ocean-growth-${num}.png`);
  requiredAssets.push(`space-theme/space-growth-${num}.png`);
  requiredAssets.push(`bakery-theme/bakery-growth-${num}.png`);
  requiredAssets.push(`magic-theme/magic-growth-${num}.png`);
}
for (const uiFile of [
  'dashboard.png',
  'topbar.png',
  'honor.png',
  'honor-medal-gold.png',
  'honor-medal-silver.png',
  'honor-medal-bronze.png',
  'student-card-star-top-right.png',
]) {
  requiredAssets.push(`magic-theme/${uiFile}`);
}
for (const card of DRAW_CARD_DEFAULTS) {
  requiredAssets.push(`reward-cards/${card.id}.jpg`);
}

for (const relPath of requiredAssets) {
  assert(existsSync(resolve(distDir, relPath)), `dist/ 缺少必要圖檔: ${relPath}`);
}

console.log(
  `PASS: dist/index.html 與 dist/draw-card.html 已產生，資產使用 GitHub Pages base ${expectedBase}` +
  `（已驗證 ${verifiedCssUrlCount} 個 CSS url() 與 ${requiredAssets.length} 個必要圖檔）`
);
