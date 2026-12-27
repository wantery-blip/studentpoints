export const DRAW_CARD_DEFAULTS: Array<{
  id: string;
  name: string;
  desc: string;
  weight: number;
  borderColor: string;
  enabled: boolean;
}>;

export const CARD_IMAGE_FILE_PATTERN: RegExp;
export const CARD_IMAGE_KEY_PATTERN: RegExp;
export function resolveCardImageFile(cardOrImageKey: any): string;
export function withCardImages(cards: any[]): any[];

export const DEFAULT_GROWTH_STAGE_STEPS: number[];
export const GROWTH_STAGE_SEGMENTS: Array<{ firstStage: number; stageCount: number }>;
export function growthThresholdsFromSteps(steps: Array<number | string>): number[];
export const DEFAULT_GROWTH_THRESHOLDS: number[];
export function normalizeGrowthThresholds(value: any): number[];
export function growthStepsFromThresholds(configuredThresholds?: any): number[];
export function growthStageMilestonesFor(configuredThresholds?: any): number[];
export function growthStageFor(score: any, configuredThresholds?: any): number;

export function formatPoints(value: any): string;
export function formatStudentCardPoints(value: any): string;
export function isThreeCharacterName(name: any): boolean;
export function normalizeSeatNumber(value: any): string;
export function normalizeGender(value: any): string;
export function parseBatchStudents(input: string): Array<{
  studentNumber: string;
  name: string;
  gender: string;
  line: number;
}>;
