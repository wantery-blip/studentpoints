import { createHash, timingSafeEqual } from 'node:crypto';
import { AccessError } from './student-access.mjs';
import { growthStageFor } from './growth-stages.mjs';

const tokenPattern = /^[a-f0-9]{64}$/;

function maskedName(name) {
  const [first, ...rest] = Array.from(String(name ?? '').trim());
  if (!first) return '同學';
  return first + (rest.length > 1 ? '○'.repeat(rest.length - 1) + rest.at(-1) : '○');
}

export function createTb301Lookup({ classId, tokenDigest, store }) {
  const configured = /^[\w-]{1,128}$/.test(classId ?? '') && tokenPattern.test(tokenDigest ?? '');
  const expected = configured ? Buffer.from(tokenDigest, 'hex') : null;

  return async token => {
    if (!expected) throw new AccessError(503, '教室查分尚未啟用。');
    if (!tokenPattern.test(token ?? '') ||
        !timingSafeEqual(createHash('sha256').update(token).digest(), expected)) {
      throw new AccessError(401, '教室查分授權無效。');
    }

    const classroom = await store.classroomStandings(classId, 'TB301');
    if (!classroom) throw new AccessError(404, '找不到指定的教室班級。');
    const { rows, growthThresholds } = classroom;
    const students = rows.map(({ studentNumber, name, availablePoints, performanceTotal, rank }) => ({
      seat: String(studentNumber ?? ''),
      name: maskedName(name),
      availablePoints,
      performanceTotal,
      rank,
      stage: growthStageFor(performanceTotal, growthThresholds) + 1
    })).sort((left, right) => left.seat.localeCompare(right.seat, 'zh-TW', { numeric: true }));
    return { students };
  };
}
