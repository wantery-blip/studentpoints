export const DEFAULT_GROWTH_STAGE_STEPS = [30, 40, 50, 60];
export const GROWTH_STAGE_SEGMENTS = [
  { firstStage: 0, stageCount: 4 },
  { firstStage: 4, stageCount: 4 },
  { firstStage: 8, stageCount: 4 },
  { firstStage: 12, stageCount: 5 },
];

export function growthThresholdsFromSteps(steps) {
  let total = 0;
  return GROWTH_STAGE_SEGMENTS.map(({ stageCount }, index) => {
    const parsed = Number(steps?.[index]);
    const safeStep = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_GROWTH_STAGE_STEPS[index];
    total += safeStep * stageCount;
    return total;
  });
}

export const DEFAULT_GROWTH_THRESHOLDS = growthThresholdsFromSteps(DEFAULT_GROWTH_STAGE_STEPS);

export function normalizeGrowthThresholds(value) {
  if (!Array.isArray(value) || value.length !== 4) return DEFAULT_GROWTH_THRESHOLDS;
  const thresholds = value.map(Number);
  return thresholds.every((threshold, index) => Number.isInteger(threshold) && threshold > 0 && (index === 0 || threshold > thresholds[index - 1]))
    ? thresholds
    : DEFAULT_GROWTH_THRESHOLDS;
}

export function growthStageFor(score, configuredThresholds = DEFAULT_GROWTH_THRESHOLDS) {
  const points = Math.max(0, Number(score || 0));
  const [phase2, phase3, phase4, maxStage] = normalizeGrowthThresholds(configuredThresholds);
  const stageWithin = (start, end, firstStage, stageCount) => {
    const span = Math.max(1, end - start);
    return Math.min(firstStage + stageCount - 1, firstStage + Math.floor(((points - start) * stageCount) / span));
  };
  if (points < phase2) return stageWithin(0, phase2, 0, 4);
  if (points < phase3) return stageWithin(phase2, phase3, 4, 4);
  if (points < phase4) return stageWithin(phase3, phase4, 8, 4);
  if (points < maxStage) return stageWithin(phase4, maxStage, 12, 5);
  return 17;
}
