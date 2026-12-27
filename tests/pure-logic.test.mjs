import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  DRAW_CARD_DEFAULTS,
  formatPoints,
  formatStudentCardPoints,
  growthStageFor,
  growthStageMilestonesFor,
  growthStepsFromThresholds,
  growthThresholdsFromSteps,
  isThreeCharacterName,
  normalizeGender,
  normalizeGrowthThresholds,
  normalizeSeatNumber,
  parseBatchStudents,
  resolveCardImageFile,
} from '../src/domain.mjs';

test('成長分數區間與 18 階門檻換算正確', () => {
  const defaults = growthThresholdsFromSteps([30, 40, 50, 60]);
  assert.deepEqual(defaults, [120, 280, 480, 780]);
  assert.deepEqual(growthStepsFromThresholds(defaults), [30, 40, 50, 60]);

  const milestones = growthStageMilestonesFor(defaults);
  assert.equal(milestones.length, 18);
  assert.equal(milestones[0], 0);
  assert.equal(milestones[4], 120);
  assert.equal(milestones[8], 280);
  assert.equal(milestones[12], 480);
  assert.equal(milestones[17], 780);

  assert.equal(growthStageFor(-10, defaults), 0);
  assert.equal(growthStageFor(0, defaults), 0);
  assert.equal(growthStageFor(29.9, defaults), 0);
  assert.equal(growthStageFor(30, defaults), 1);
  assert.equal(growthStageFor(779.9, defaults), 16);
  assert.equal(growthStageFor(780, defaults), 17);
  assert.equal(growthStageFor(9999, defaults), 17);

  // 非法門檻應退回預設值
  assert.deepEqual(normalizeGrowthThresholds([100, 90, 200, 300]), defaults);
  assert.deepEqual(normalizeGrowthThresholds([10, 20, 30]), defaults);
  assert.deepEqual(normalizeGrowthThresholds(null), defaults);
});

test('分數格式化與學生姓名判斷正確', () => {
  assert.equal(formatPoints(10), '10');
  assert.equal(formatPoints(12.5), '12.50');
  assert.equal(formatStudentCardPoints(50.25), '50.3');
  assert.equal(formatStudentCardPoints(90.0), '90');
  assert.equal(formatStudentCardPoints(-12.54), '-12.5');
  assert.equal(isThreeCharacterName('王小明'), true);
  assert.equal(isThreeCharacterName('歐陽小軒'), false);
});

test('座號、性別正規化與批次名單解析支援有無座號兩種格式', () => {
  assert.equal(normalizeSeatNumber('01'), '1');
  assert.equal(normalizeSeatNumber(' A2 '), 'A2');
  assert.equal(normalizeGender('男'), 'male');
  assert.equal(normalizeGender('FEMALE'), 'female');
  assert.equal(normalizeGender('m'), 'male');
  assert.equal(normalizeGender('未知'), '');

  const parsed = parseBatchStudents([
    '01 王小明 男',
    '02,陳小華,女',
    '03. 張大同',
    '王小明 男',
    '林小美,female',
    '純名字',
    '',
    '99',
  ].join('\n'));

  assert.deepEqual(parsed, [
    { studentNumber: '01', name: '王小明', gender: 'male', line: 1 },
    { studentNumber: '02', name: '陳小華', gender: 'female', line: 2 },
    { studentNumber: '03', name: '張大同', gender: '', line: 3 },
    { studentNumber: '', name: '王小明', gender: 'male', line: 4 },
    { studentNumber: '', name: '林小美', gender: 'female', line: 5 },
    { studentNumber: '', name: '純名字', gender: '', line: 6 },
    { studentNumber: '', name: '', gender: '', line: 8 },
  ]);
});

test('獎勵卡圖檔解析優先使用 imageFile 並擋掉不安全檔名', () => {
  assert.equal(resolveCardImageFile({ id: 'custom_123', imageKey: 'custom_123', imageFile: 'special_card.webp' }), 'special_card.webp');
  assert.equal(resolveCardImageFile({ id: 'snack_1', imageKey: 'snack_1', imageFile: '../evil.jpg' }), 'snack_1.jpg');
  assert.equal(resolveCardImageFile({ id: 'custom_123', imageKey: 'custom_123' }), 'class_applause.jpg');
  assert.equal(resolveCardImageFile('recess_free'), 'recess_free.jpg');
  assert.equal(resolveCardImageFile({}), 'class_applause.jpg');
});

test('17 張預設獎勵卡皆存在對應 jpg 且 recess_free 名稱正確', () => {
  assert.equal(DRAW_CARD_DEFAULTS.length, 17);
  for (const card of DRAW_CARD_DEFAULTS) {
    assert.ok(card.id, `獎勵卡缺少 id: ${card.name}`);
    const file = `${card.id}.jpg`;
    assert.ok(existsSync(resolve('public/reward-cards', file)), `缺少獎勵卡圖檔: public/reward-cards/${file}`);
  }
  const recess = DRAW_CARD_DEFAULTS.find(card => card.id === 'recess_free');
  assert.ok(recess, '找不到 recess_free 預設獎卡');
  assert.equal(recess.name, '下課自由卡');
});

test('多主題 18 階陣列、魔法學院 4 字命名與抽獎頁 imageFile 整合靜態檢查', () => {
  const appTsx = readFileSync(resolve('src/App.tsx'), 'utf8');
  const extract = (name) => {
    const m = appTsx.match(new RegExp(`const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\];`));
    assert.ok(m, `找不到陣列 ${name}`);
    return [...m[1].matchAll(/'([^']+)'/g)].map(item => item[1]);
  };

  for (const name of [
    'GROWTH_STAGE_LABELS',
    'OCEAN_STAGE_LABELS',
    'SPACE_STAGE_LABELS',
    'BAKERY_STAGE_LABELS',
    'MAGIC_STAGE_LABELS',
    'SPACE_CARD_SKIES',
    'BAKERY_CARD_SKIES',
    'MAGIC_CARD_SKIES',
  ]) {
    assert.equal(extract(name).length, 18, `${name} 長度必須為 18`);
  }

  const magicLabels = extract('MAGIC_STAGE_LABELS');
  for (const label of magicLabels) {
    assert.equal(Array.from(label).length, 4, `魔法學院階段名稱必須為 4 字: ${label}`);
  }

  const drawCardHtml = readFileSync(resolve('public/draw-card.html'), 'utf8');
  assert.ok(drawCardHtml.includes('imageFile'), 'draw-card.html 必須支援 imageFile');
  assert.ok(drawCardHtml.includes('CARD_IMAGE_FILE_PATTERN'), 'draw-card.html 必須驗證 imageFile 格式');
  assert.ok(drawCardHtml.includes('resolveCardImageSrc'), 'draw-card.html 必須使用 resolveCardImageSrc');
});
