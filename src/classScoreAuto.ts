import type { ClassScoreAutoSchedule, ClassScoreDay, RoutineItem } from './classScoreTypes.ts';

export const DEFAULT_AUTO_SCHEDULE: ClassScoreAutoSchedule = {
  enabled: false,
  paused: false,
  time: '08:00',
  weekdaysOnly: true,
  pauseStart: '',
  pauseEnd: '',
  excludedDates: []
};

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

export function isValidDateKey(value: string): boolean {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [year, month, day] = trimmed.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
}

export function isValidTimeKey(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim());
}

export function parseExcludedDates(input: string): { dates: string[]; invalid: string[] } {
  const tokens = [...new Set(input.split(/[,，、\s]+/).map(item => item.trim()).filter(Boolean))];
  const dates: string[] = [];
  const invalid: string[] = [];
  for (const token of tokens) {
    if (isValidDateKey(token)) dates.push(token);
    else invalid.push(token);
  }
  dates.sort();
  return { dates, invalid };
}

export function normalizeAutoSchedule(raw?: Partial<ClassScoreAutoSchedule> | null): ClassScoreAutoSchedule {
  const time = typeof raw?.time === 'string' && isValidTimeKey(raw.time) ? raw.time.trim() : DEFAULT_AUTO_SCHEDULE.time;
  const pauseStart = typeof raw?.pauseStart === 'string' && isValidDateKey(raw.pauseStart) ? raw.pauseStart.trim() : '';
  const pauseEnd = typeof raw?.pauseEnd === 'string' && isValidDateKey(raw.pauseEnd) ? raw.pauseEnd.trim() : '';
  const excludedDates = Array.isArray(raw?.excludedDates)
    ? [...new Set(raw.excludedDates.map(item => String(item || '').trim()).filter(isValidDateKey))].sort()
    : [];
  return {
    enabled: Boolean(raw?.enabled),
    paused: Boolean(raw?.paused),
    time,
    weekdaysOnly: raw?.weekdaysOnly !== false,
    pauseStart,
    pauseEnd,
    excludedDates
  };
}

export function taiwanClockParts(now = new Date()): { date: string; time: string; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23'
  }).formatToParts(now);

  const lookup = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const hour = lookup.hour === '24' ? '00' : (lookup.hour || '00');
  const minute = lookup.minute || '00';
  return {
    date: `${lookup.year}-${lookup.month}-${lookup.day}`,
    time: `${hour}:${minute}`,
    weekday: WEEKDAY_INDEX[lookup.weekday || ''] ?? 0
  };
}

export const autoBatchIdForDate = (date: string) => `auto_${date}`;

export function evaluateAutoSchedule(
  rawSchedule: Partial<ClassScoreAutoSchedule> | ClassScoreAutoSchedule | undefined,
  now = new Date()
): { shouldRun: boolean; reason: string; date: string; time: string; weekday: number } {
  const schedule = normalizeAutoSchedule(rawSchedule);
  const { date, time, weekday } = taiwanClockParts(now);

  if (!schedule.enabled) {
    return { shouldRun: false, reason: '未啟用自動加分', date, time, weekday };
  }
  if (schedule.paused) {
    return { shouldRun: false, reason: '已暫停自動加分', date, time, weekday };
  }

  const start = schedule.pauseStart || '';
  const end = schedule.pauseEnd || '';
  const inPauseRange = (start && end && start <= end && date >= start && date <= end) ||
    (start && !end && date >= start) ||
    (!start && end && date <= end);
  if (inPauseRange) {
    return { shouldRun: false, reason: '目前位於暫停日期區間內', date, time, weekday };
  }

  if (schedule.excludedDates.includes(date)) {
    return { shouldRun: false, reason: `今日（${date}）為排除日期`, date, time, weekday };
  }
  if (schedule.weekdaysOnly && (weekday === 0 || weekday === 6)) {
    return { shouldRun: false, reason: '週末（週六、日）略過', date, time, weekday };
  }
  if (time < schedule.time) {
    return { shouldRun: false, reason: `尚未到達設定時間 ${schedule.time}`, date, time, weekday };
  }
  return { shouldRun: true, reason: '符合自動加分條件', date, time, weekday };
}

export function selectAutoCommitItems(
  templates: RoutineItem[],
  day: Pick<ClassScoreDay, 'date' | 'items'> | undefined,
  date: string
): RoutineItem[] {
  const committedIds = new Set(
    (day?.date === date ? day.items : [])
      .filter(row => row.committed)
      .map(row => row.itemId)
  );
  return [...templates]
    .filter(item =>
      item.enabled &&
      item.scope === 'daily' &&
      item.autoCommit !== false &&
      Number.isSafeInteger(item.defaultDelta) &&
      item.defaultDelta !== 0 &&
      !committedIds.has(item.id)
    )
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}
