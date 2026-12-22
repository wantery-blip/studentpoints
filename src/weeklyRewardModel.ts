export type WeeklyRewardMode = 'manual' | 'auto';

export type WeeklyRewardConfig = {
  enabled: boolean;
  points: number;
  mode: WeeklyRewardMode;
  effectiveFromWeek: string;
  disabledAtWeek?: string;
};

export type WeeklyRewardRecipient = {
  studentId: string;
  seat: string;
  name: string;
  amount: number;
  historyId: string;
};

export type WeeklyRewardRun = {
  classId: string;
  weekId: string;
  semesterKey: string;
  startAt: number;
  endAt: number;
  points: number;
  mode: WeeklyRewardMode;
  status: 'pending' | 'issued' | 'reversed';
  recipients: WeeklyRewardRecipient[];
  totalAwarded: number;
  issuedAt?: unknown;
  issuedBy?: string;
  reversedAt?: unknown;
  reversedBy?: string;
  backupSyncedAt?: unknown;
};

export type WeeklyWeekWindow = {
  weekId: string;
  semesterKey: string;
  startAt: number;
  endAt: number;
  label: string;
};

export type WeeklyEligibilityRow = {
  studentId: string;
  seat: string;
  name: string;
  gender?: string;
  eligible: boolean;
  deductionCount: number;
  deductionTotal: number;
};

export type WeeklyStudentLike = {
  id: string;
  classId?: string;
  studentNumber?: string | number;
  name?: string;
  gender?: string;
  active?: boolean;
  status?: string;
  joinedDate?: string;
};

export type WeeklyHistoryLike = {
  id?: string;
  classId?: string;
  studentId?: string;
  change?: number;
  type?: string;
  reason?: string;
  reverted?: boolean;
  createdAt?: unknown;
};

const TAIWAN_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * DAY_MS;

export const WEEKLY_REWARD_TYPE = '每週零扣分獎勵';
export const WEEKLY_REWARD_REASON = '每週零扣分獎勵';

export const DEFAULT_WEEKLY_REWARD_CONFIG: WeeklyRewardConfig = {
  enabled: false,
  points: 5,
  mode: 'manual',
  effectiveFromWeek: '',
  disabledAtWeek: ''
};

export const NON_PERSONAL_DEDUCTION_TYPES = new Set([
  '兌獎',
  '兌點抽卡',
  '小組加扣分',
  '小組結算',
  '全班連動',
  '閱讀共同集點獎勵',
  WEEKLY_REWARD_TYPE
]);

export function isValidDateKey(value: string): boolean {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [year, month, day] = trimmed.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
}

const pad2 = (value: number) => String(value).padStart(2, '0');

function formatTaiwanDateFromUtcMs(utcMs: number, separator = '-'): string {
  const d = new Date(utcMs + TAIWAN_OFFSET_MS);
  return `${d.getUTCFullYear()}${separator}${pad2(d.getUTCMonth() + 1)}${separator}${pad2(d.getUTCDate())}`;
}

export function taiwanDateStartMs(dateKey: string): number {
  const [year, month, day] = dateKey.split('-').map(Number);
  return Date.UTC(year, month - 1, day) - TAIWAN_OFFSET_MS;
}

export function taiwanSemesterKey(timestampMs: number): string {
  const d = new Date(timestampMs + TAIWAN_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0-based
  if (month === 0) return `${year - 1}-S1`;
  if (month >= 7) return `${year}-S1`;
  return `${year - 1}-S2`;
}

export function taiwanWeekWindow(nowMs = Date.now()): WeeklyWeekWindow {
  const tw = new Date(nowMs + TAIWAN_OFFSET_MS);
  const daysSinceMonday = (tw.getUTCDay() + 6) % 7;
  const startAt = Date.UTC(tw.getUTCFullYear(), tw.getUTCMonth(), tw.getUTCDate() - daysSinceMonday) - TAIWAN_OFFSET_MS;
  const endAt = startAt + WEEK_MS;
  const weekId = formatTaiwanDateFromUtcMs(startAt, '-');
  const startLabel = formatTaiwanDateFromUtcMs(startAt, '/');
  const endLabel = formatTaiwanDateFromUtcMs(endAt - DAY_MS, '/');
  return {
    weekId,
    semesterKey: taiwanSemesterKey(startAt),
    startAt,
    endAt,
    label: `${startLabel} ～ ${endLabel}`
  };
}

export function weekWindowFromId(weekId: string): WeeklyWeekWindow {
  return taiwanWeekWindow(taiwanDateStartMs(weekId) + 1000);
}

export function nextTaiwanWeekId(nowMs = Date.now()): string {
  return taiwanWeekWindow(taiwanWeekWindow(nowMs).endAt + 1000).weekId;
}

export function previousTaiwanWeekWindow(nowMs = Date.now()): WeeklyWeekWindow {
  return taiwanWeekWindow(taiwanWeekWindow(nowMs).startAt - 1000);
}

export function completedWeekWindowsSince(
  effectiveFromWeek: string,
  nowMs = Date.now(),
  disabledAtWeek?: string,
  maxWeeks = 52
): WeeklyWeekWindow[] {
  if (!effectiveFromWeek || !isValidDateKey(effectiveFromWeek)) return [];
  const current = taiwanWeekWindow(nowMs);
  const first = weekWindowFromId(effectiveFromWeek);
  const result: WeeklyWeekWindow[] = [];
  let cursor = first;
  let guard = 0;
  while (cursor.endAt <= current.startAt && guard < maxWeeks) {
    if (disabledAtWeek && isValidDateKey(disabledAtWeek) && cursor.weekId >= disabledAtWeek) {
      break;
    }
    result.push(cursor);
    cursor = taiwanWeekWindow(cursor.endAt + 1000);
    guard += 1;
  }
  return result;
}

export const weeklyRewardEventId = (weekId: string) => `weekly_zero_${weekId}`;
export const weeklyRewardHistoryId = (weekId: string, studentId: string) => `${weeklyRewardEventId(weekId)}-${studentId}`;

export function normalizeWeeklyRewardConfig(raw?: Partial<WeeklyRewardConfig> | null): WeeklyRewardConfig {
  const rawPoints = Number(raw?.points);
  const points = Number.isInteger(rawPoints) && rawPoints >= 1 && rawPoints <= 10000
    ? rawPoints
    : DEFAULT_WEEKLY_REWARD_CONFIG.points;
  const mode: WeeklyRewardMode = raw?.mode === 'auto' ? 'auto' : 'manual';
  const effectiveFromWeek = typeof raw?.effectiveFromWeek === 'string' && isValidDateKey(raw.effectiveFromWeek)
    ? raw.effectiveFromWeek.trim()
    : '';
  const disabledAtWeek = typeof raw?.disabledAtWeek === 'string' && isValidDateKey(raw.disabledAtWeek)
    ? raw.disabledAtWeek.trim()
    : '';
  return {
    enabled: Boolean(raw?.enabled),
    points,
    mode,
    effectiveFromWeek,
    disabledAtWeek
  };
}

export function nextConfigAfterSave(
  prevRaw: Partial<WeeklyRewardConfig> | null | undefined,
  draft: { enabled: boolean; points: number; mode: WeeklyRewardMode },
  nowMs = Date.now()
): WeeklyRewardConfig {
  const prev = normalizeWeeklyRewardConfig(prevRaw);
  const points = Number(draft.points);
  if (!Number.isInteger(points) || points < 1 || points > 10000) {
    throw new Error('獎勵分數須為 1～10000 的正整數。');
  }
  const mode: WeeklyRewardMode = draft.mode === 'auto' ? 'auto' : 'manual';
  const currentWeek = taiwanWeekWindow(nowMs).weekId;

  if (!draft.enabled) {
    return {
      enabled: false,
      points,
      mode,
      effectiveFromWeek: prev.effectiveFromWeek,
      disabledAtWeek: prev.enabled ? currentWeek : (prev.disabledAtWeek || currentWeek)
    };
  }

  const changed = !prev.enabled || prev.points !== points || prev.mode !== mode || !prev.effectiveFromWeek;
  return {
    enabled: true,
    points,
    mode,
    effectiveFromWeek: changed ? nextTaiwanWeekId(nowMs) : prev.effectiveFromWeek,
    disabledAtWeek: ''
  };
}

export function timestampToMillis(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'object') {
    const maybe = value as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof maybe.toMillis === 'function') {
      const ms = maybe.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof maybe.seconds === 'number' && Number.isFinite(maybe.seconds)) {
      const ns = typeof maybe.nanoseconds === 'number' && Number.isFinite(maybe.nanoseconds) ? maybe.nanoseconds : 0;
      return maybe.seconds * 1000 + Math.floor(ns / 1_000_000);
    }
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function isEffectivePersonalDeduction(
  entry: WeeklyHistoryLike,
  classId: string,
  weekWindow: WeeklyWeekWindow
): boolean {
  if (!entry || entry.classId !== classId) return false;
  if (entry.reverted === true) return false;
  if (typeof entry.studentId !== 'string' || !entry.studentId) return false;
  if (typeof entry.change !== 'number' || !Number.isFinite(entry.change) || entry.change >= 0) return false;
  if (NON_PERSONAL_DEDUCTION_TYPES.has(String(entry.type || ''))) return false;
  const createdAtMs = timestampToMillis(entry.createdAt);
  if (createdAtMs === null) return false;
  if (createdAtMs < weekWindow.startAt || createdAtMs >= weekWindow.endAt) return false;
  return true;
}

export function isActiveClassStudent(
  student: WeeklyStudentLike,
  classId: string,
  weekEndAt: number
): boolean {
  if (!student || !student.id || student.classId !== classId) return false;
  if (student.active === false) return false;
  if (['inactive', 'transferred'].includes(String(student.status || ''))) return false;
  if (typeof student.joinedDate === 'string' && isValidDateKey(student.joinedDate)) {
    const joinedAt = taiwanDateStartMs(student.joinedDate);
    if (joinedAt >= weekEndAt) return false;
  }
  return true;
}

export function evaluateWeeklyEligibility(
  students: WeeklyStudentLike[],
  histories: WeeklyHistoryLike[],
  classId: string,
  weekWindow: WeeklyWeekWindow,
  rewardPoints: number
): {
  rows: WeeklyEligibilityRow[];
  eligibleRecipients: WeeklyRewardRecipient[];
  totalAwarded: number;
} {
  const deductionsByStudent = new Map<string, { count: number; total: number }>();
  for (const entry of histories) {
    if (!isEffectivePersonalDeduction(entry, classId, weekWindow)) continue;
    const studentId = entry.studentId!;
    const current = deductionsByStudent.get(studentId) ?? { count: 0, total: 0 };
    current.count += 1;
    current.total = Math.round((current.total + Number(entry.change)) * 10) / 10;
    deductionsByStudent.set(studentId, current);
  }

  const activeStudents = students
    .filter(student => isActiveClassStudent(student, classId, weekWindow.endAt))
    .sort((a, b) =>
      String(a.studentNumber ?? '').localeCompare(String(b.studentNumber ?? ''), undefined, { numeric: true }) ||
      String(a.name ?? '').localeCompare(String(b.name ?? ''), 'zh-TW')
    );

  const rows: WeeklyEligibilityRow[] = activeStudents.map(student => {
    const summary = deductionsByStudent.get(student.id) ?? { count: 0, total: 0 };
    const rawGender = String(student.gender || '').trim().toLowerCase();
    const gender = rawGender === 'male' || rawGender === 'female' ? rawGender : '';
    return {
      studentId: student.id,
      seat: String(student.studentNumber ?? '').trim(),
      name: String(student.name ?? '').trim(),
      gender,
      eligible: summary.count === 0,
      deductionCount: summary.count,
      deductionTotal: summary.total
    };
  });

  const eligibleRecipients: WeeklyRewardRecipient[] = rows
    .filter(row => row.eligible)
    .map(row => ({
      studentId: row.studentId,
      seat: row.seat,
      name: row.name,
      amount: rewardPoints,
      historyId: weeklyRewardHistoryId(weekWindow.weekId, row.studentId)
    }));

  const totalAwarded = eligibleRecipients.length * rewardPoints;
  return { rows, eligibleRecipients, totalAwarded };
}

export function splitWeeklyEligibilityColumns(rows: WeeklyEligibilityRow[]): {
  hasGender: boolean;
  leftTitle: string;
  rightTitle: string;
  left: WeeklyEligibilityRow[];
  right: WeeklyEligibilityRow[];
} {
  const hasGender = rows.some(row => row.gender === 'male' || row.gender === 'female');
  if (hasGender) {
    const hasUnspecified = rows.some(row => row.gender !== 'male' && row.gender !== 'female');
    const left = rows.filter(row => row.gender !== 'female');
    const right = rows.filter(row => row.gender === 'female');
    return {
      hasGender: true,
      leftTitle: hasUnspecified ? '男生（含未填性別）' : '男生',
      rightTitle: '女生',
      left,
      right
    };
  }
  const splitIndex = Math.ceil(rows.length / 2);
  return {
    hasGender: false,
    leftTitle: '前半名單',
    rightTitle: '後半名單',
    left: rows.slice(0, splitIndex),
    right: rows.slice(splitIndex)
  };
}
