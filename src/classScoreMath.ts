export const MULTIPLIER_HINT = '目前個人分數最多支援 1 位小數，僅開放除得盡的倍率（0.1 的倍數，如 0、0.1、0.2、0.5、1、1.5、2）';

/** Returns the multiplier in tenths, or null if it cannot be represented exactly. */
export function parseMultiplier(input: string): number | null {
  const value = input.trim();
  if (/^\d+(\.\d)?$/.test(value)) {
    const [whole, fraction = '0'] = value.split('.');
    const tenths = Number(whole) * 10 + Number(fraction);
    return Number.isSafeInteger(tenths) ? tenths : null;
  }
  const fraction = /^(\d+)\/(\d+)$/.exec(value);
  if (!fraction) return null;
  const numerator = Number(fraction[1]);
  const denominator = Number(fraction[2]);
  const scaled = numerator * 10;
  if (!Number.isSafeInteger(scaled) || !Number.isSafeInteger(denominator) || denominator <= 0 || scaled % denominator !== 0) return null;
  return scaled / denominator;
}

export const toTenths = (value: number) => Math.round(value * 10);
export const fromTenths = (value: number) => value / 10;
export const addScore = (base: number, delta: number) => fromTenths(toTenths(base) + toTenths(delta));
export function studentDeltaTenths(classDelta: number, multiplierTenths: number): number {
  if (!Number.isSafeInteger(classDelta) || !Number.isSafeInteger(multiplierTenths) || multiplierTenths < 0) {
    throw new Error('全班差額或倍率不正確');
  }
  const result = classDelta * multiplierTenths;
  if (!Number.isSafeInteger(result)) throw new Error('連動分數超出安全範圍');
  return result;
}
export const formatClassScore = (value: number) => {
  const tenths = toTenths(value);
  return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1);
};
export const taiwanDateKey = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(date);

export type ClassScoreWeekSummary = {
  weekId: string;
  shortRange: string;
  semesterKey: string;
  total: number;
};

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const formatUtcDateKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

const formatUtcShortDate = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
};

function parseDateKeyUtc(key: string | undefined): number | null {
  if (!key) return null;
  const match = DATE_KEY_PATTERN.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  return formatUtcDateKey(ms) === key ? ms : null;
}

function getWeekMeta(dateMs: number) {
  const weekday = new Date(dateMs).getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const offsetToMonday = weekday === 0 ? -6 : 1 - weekday;
  const mondayMs = dateMs + offsetToMonday * DAY_MS;
  const sundayMs = mondayMs + 6 * DAY_MS;
  const monday = new Date(mondayMs);
  const year = monday.getUTCFullYear();
  const month = monday.getUTCMonth() + 1;
  const semesterKey = month >= 8 ? `${year}-S1` : month === 1 ? `${year - 1}-S1` : `${year - 1}-S2`;
  return {
    weekId: formatUtcDateKey(mondayMs),
    mondayMs,
    shortRange: `${formatUtcShortDate(mondayMs)}–${formatUtcShortDate(sundayMs)}`,
    semesterKey
  };
}

export function summarizeClassScoreWeeks(
  batches: Array<{ date?: string; classDelta?: number; reverted?: boolean }>,
  nowDateKey = taiwanDateKey()
) {
  const nowMs = parseDateKeyUtc(nowDateKey) ?? parseDateKeyUtc(taiwanDateKey())!;
  const thisMeta = getWeekMeta(nowMs);
  const lastMeta = getWeekMeta(thisMeta.mondayMs - 7 * DAY_MS);

  const buckets = new Map<string, { meta: Omit<ClassScoreWeekSummary, 'total'>; tenths: number }>();
  const ensureBucket = (meta: Omit<ClassScoreWeekSummary, 'total'>) => {
    let entry = buckets.get(meta.weekId);
    if (!entry) {
      entry = { meta, tenths: 0 };
      buckets.set(meta.weekId, entry);
    }
    return entry;
  };

  ensureBucket({ weekId: thisMeta.weekId, shortRange: thisMeta.shortRange, semesterKey: thisMeta.semesterKey });
  ensureBucket({ weekId: lastMeta.weekId, shortRange: lastMeta.shortRange, semesterKey: lastMeta.semesterKey });

  for (const batch of batches) {
    if (batch.reverted) continue;
    if (typeof batch.classDelta !== 'number' || !Number.isFinite(batch.classDelta)) continue;
    const batchMs = parseDateKeyUtc(batch.date);
    if (batchMs === null) continue;
    const meta = getWeekMeta(batchMs);
    if (meta.weekId > thisMeta.weekId) continue;
    const entry = ensureBucket({ weekId: meta.weekId, shortRange: meta.shortRange, semesterKey: meta.semesterKey });
    entry.tenths += toTenths(batch.classDelta);
  }

  const allWeeks: ClassScoreWeekSummary[] = [...buckets.values()]
    .sort((a, b) => b.meta.weekId.localeCompare(a.meta.weekId))
    .map(entry => ({ ...entry.meta, total: fromTenths(entry.tenths) }));

  const thisWeek = allWeeks.find(week => week.weekId === thisMeta.weekId)!;
  const lastWeek = allWeeks.find(week => week.weekId === lastMeta.weekId)!;
  const recentWeeks = allWeeks.slice(0, 4);
  const olderWeeks = allWeeks.slice(4);

  const semesterMap = new Map<string, ClassScoreWeekSummary[]>();
  for (const week of olderWeeks) {
    const group = semesterMap.get(week.semesterKey);
    if (group) group.push(week);
    else semesterMap.set(week.semesterKey, [week]);
  }
  const olderWeeksBySemester = [...semesterMap.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([semesterKey, weeks]) => ({ semesterKey, weeks }));

  return {
    thisWeek,
    lastWeek,
    recentWeeks,
    olderWeeksBySemester,
    olderWeekCount: olderWeeks.length
  };
}

export function parseAbsentSeats(input: string, students: Array<{ id: string; studentNumber?: string | number }>, normalize: (value: unknown) => string) {
  const bySeat = new Map<string, typeof students>();
  for (const student of students) {
    const seat = normalize(student.studentNumber);
    if (seat) bySeat.set(seat, [...(bySeat.get(seat) || []), student]);
  }
  const seats = [...new Set(input.split(/[,，、\s]+/).filter(Boolean).map(normalize).filter(Boolean))];
  const invalid = seats.filter(seat => (bySeat.get(seat)?.length || 0) !== 1);
  return { seats, invalid, ids: seats.filter(seat => !invalid.includes(seat)).map(seat => bySeat.get(seat)![0].id) };
}
