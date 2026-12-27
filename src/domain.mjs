import {
  DEFAULT_GROWTH_STAGE_STEPS,
  DEFAULT_GROWTH_THRESHOLDS,
  GROWTH_STAGE_SEGMENTS,
  growthStageFor,
  growthThresholdsFromSteps,
  normalizeGrowthThresholds,
} from '../server/growth-stages.mjs';

export {
  DEFAULT_GROWTH_STAGE_STEPS,
  DEFAULT_GROWTH_THRESHOLDS,
  GROWTH_STAGE_SEGMENTS,
  growthStageFor,
  growthThresholdsFromSteps,
  normalizeGrowthThresholds,
};

export const DRAW_CARD_DEFAULTS = [
  ['class_applause', '全班讚賞卡', '全班給你 10 秒鐘的熱烈掌聲鼓勵。', 8, '#BCE0E6'],
  ['dj_song', '點歌 DJ 卡', '下課或潔牙後，挑選 2 首正向歌曲播放給全班聽。', 7, '#FFE58F'],
  ['class_bonus', '全班加分卡', '老師幫全班加上 5 個榮譽點數。', 7, '#BCE2CE'],
  ['self_bonus', '自己加分卡', '老師幫你加上 10 個榮譽點數。', 7, '#F7C699'],
  ['snack_1', '活力補給卡', '可以兌換 1 包餅乾。', 7, '#FAD199'],
  ['snack_2', '活力加倍卡', '可以兌換 2 包餅乾。', 7, '#FAD199'],
  ['drink_1', '精力補給卡', '可以兌換一瓶飲料。', 7, '#BCE2F7'],
  ['less_homework', '作業少寫卡', '課文寫前面一半，另一半用唸的。', 7, '#BCE2F7'],
  ['exam_hint', '考試有神卡', '小考時，老師可以提示一題不會的題目。', 7, '#BCE2CE'],
  ['stationery', '文具兌換卡', '可以兌換紅筆、藍筆或橡皮擦。', 7, '#F7C6CC'],
  ['nap_free', '午休自由卡', '午休時間可安靜做自己的事或寫功課。', 7, '#BCE2E6'],
  ['show_toy', '今日炫寶卡', '今天可以帶一個玩具到校並於下課使用。', 7, '#D6C4E8'],
  ['recess_free', '下課自由卡', '可以自由下課。', 7, '#FAD199'],
  ['super_lucky', '超級幸運卡', '可以再抽兩張卡片！', 2, '#FFE066'],
  ['double_points', '加分加倍卡', '老師幫你加上 20 個榮譽點數。', 2, '#F7C6D0'],
  ['teacher_help', '老師代勞卡', '老師幫你抄一天的聯絡簿。', 2, '#D6C4E8'],
  ['warm_card', '溫馨卡片卡', '獲得老師寫的一張鼓勵小卡。', 2, '#F7C6CC']
].map(([id, name, desc, weight, borderColor]) => ({ id, name, desc, weight, borderColor, enabled: true }));

export const CARD_IMAGE_FILE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,80}\.(jpg|jpeg|png|webp)$/i;
export const CARD_IMAGE_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,80}$/i;

export const resolveCardImageFile = (cardOrImageKey) => {
  const imageFile = typeof cardOrImageKey === 'object' && typeof cardOrImageKey?.imageFile === 'string'
    ? cardOrImageKey.imageFile.trim()
    : '';
  if (imageFile && CARD_IMAGE_FILE_PATTERN.test(imageFile)) {
    return imageFile;
  }
  const rawKey = typeof cardOrImageKey === 'object' ? cardOrImageKey?.imageKey : cardOrImageKey;
  const imageKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (imageKey && CARD_IMAGE_KEY_PATTERN.test(imageKey) && !/^custom_/i.test(imageKey)) {
    return `${imageKey}.jpg`;
  }
  return 'class_applause.jpg';
};

export const withCardImages = (cards) =>
  cards.map(card => ({ ...card, imageKey: card.imageKey || card.id || 'class_applause' }));

export const growthStepsFromThresholds = (configuredThresholds = DEFAULT_GROWTH_THRESHOLDS) => {
  const thresholds = normalizeGrowthThresholds(configuredThresholds);
  return GROWTH_STAGE_SEGMENTS.map(({ stageCount }, index) => {
    const prev = index === 0 ? 0 : thresholds[index - 1];
    const span = Math.max(1, thresholds[index] - prev);
    return Math.max(1, Math.round(span / stageCount));
  });
};

export const growthStageMilestonesFor = (configuredThresholds = DEFAULT_GROWTH_THRESHOLDS) => {
  const [phase2, phase3, phase4, maxStage] = normalizeGrowthThresholds(configuredThresholds);
  const bounds = [0, phase2, phase3, phase4, maxStage];
  const starts = [];
  GROWTH_STAGE_SEGMENTS.forEach(({ stageCount }, segmentIndex) => {
    const start = bounds[segmentIndex];
    const span = Math.max(1, bounds[segmentIndex + 1] - start);
    for (let offset = 0; offset < stageCount; offset += 1) {
      starts.push(Math.round((start + (span * offset) / stageCount) * 10) / 10);
    }
  });
  starts.push(maxStage);
  return starts;
};

export const formatPoints = (value) =>
  Number.isInteger(value) ? String(value) : Number(value).toFixed(2).replace(/\.00$/, '');

export const formatStudentCardPoints = (value) => {
  const rounded = Math.round(Number(value || 0) * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};

export const isThreeCharacterName = (name) => Array.from(String(name || '').trim()).length === 3;

export const normalizeSeatNumber = (value) => {
  const trimmed = String(value ?? '').trim();
  return /^\d+$/.test(trimmed) ? String(Number(trimmed)) : trimmed;
};

export const normalizeGender = (value) => {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === '男' || normalized === 'male' || normalized === 'm') return 'male';
  if (normalized === '女' || normalized === 'female' || normalized === 'f') return 'female';
  return '';
};

export const parseBatchStudents = (input) => input
  .split(/\r?\n/)
  .map((rawLine, index) => {
    const line = rawLine.trim();
    if (!line) return null;

    // 支援「01 王小明 男」、「01,王小明,女」、「01. 王小明」、「王小明 男」與僅輸入姓名。
    const numbered = line.match(/^(\d+)\s*[,.、，\t ]+(.+?)(?:\s*[,.、，\t ]+(男|女|male|female|m|f))?$/i);
    if (numbered) {
      return { studentNumber: numbered[1], name: numbered[2].trim(), gender: normalizeGender(numbered[3]), line: index + 1 };
    }
    if (/^\d+$/.test(line)) return { studentNumber: '', name: '', gender: '', line: index + 1 };
    const unnumberedWithGender = line.match(/^(.+?)\s*[,.、，\t ]+(男|女|male|female|m|f)$/i);
    if (unnumberedWithGender) {
      return { studentNumber: '', name: unnumberedWithGender[1].trim(), gender: normalizeGender(unnumberedWithGender[2]), line: index + 1 };
    }
    return { studentNumber: '', name: line, gender: '', line: index + 1 };
  })
  .filter(Boolean);
