import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMultiplier, toTenths, fromTenths, studentDeltaTenths, formatClassScore, taiwanDateKey, parseAbsentSeats, summarizeClassScoreWeeks } from '../src/classScoreMath.ts';

test('倍率只接受可精確表示到十分位的非負值', () => {
  for (const [input, expected] of [['0', 0], ['0.1', 1], ['0.5', 5], ['1/2', 5], ['3/2', 15]]) {
    assert.equal(parseMultiplier(input), expected);
  }
  for (const input of ['1/3', '2/3', '0.25', '1/4', '-1', '1/0']) assert.equal(parseMultiplier(input), null);
  assert.equal(fromTenths(toTenths(0.1) + toTenths(0.2)), 0.3);
  assert.equal(studentDeltaTenths(-3, parseMultiplier('1/2')), -15);
  assert.equal(formatClassScore(3), '3');
  assert.equal(formatClassScore(3.5), '3.5');
  assert.throws(() => studentDeltaTenths(1.5, 5));
  assert.throws(() => studentDeltaTenths(Number.MAX_SAFE_INTEGER, 20));
});

test('台灣日期與缺席座號解析', () => {
  assert.equal(taiwanDateKey(new Date('2026-12-17T16:00:00Z')), '2026-12-18');
  const result = parseAbsentSeats('5, 12，05、99', [{ id: 'a', studentNumber: '05' }, { id: 'b', studentNumber: '12' }], value => String(Number(value)));
  assert.deepEqual(result.ids, ['a', 'b']);
  assert.deepEqual(result.invalid, ['99']);
  assert.deepEqual(parseAbsentSeats('', [], value => String(Number(value))), { seats: [], invalid: [], ids: [] });
  const duplicates = parseAbsentSeats('5', [{ id: 'a', studentNumber: '5' }, { id: 'b', studentNumber: '05' }], value => String(Number(value)));
  assert.deepEqual(duplicates.invalid, ['5']);
  assert.deepEqual(duplicates.ids, []);
});

test('全班各週累積統計：跨年、小數加減、復原排除、未來週排除與學期分組', () => {
  const batches = [
    // 本週 (2026-12-28 ~ 2027-01-03，含跨年週日)
    { date: '2026-12-28', classDelta: 10 },
    { date: '2026-12-31', classDelta: 2.3 },
    { date: '2026-12-31', classDelta: -0.1 },
    { date: '2027-01-03', classDelta: 0.8 },
    { date: '2026-12-30', classDelta: 99, reverted: true }, // 已復原
    // 未來週 (排除)
    { date: '2027-01-04', classDelta: 50 },
    // 上週 (2026-12-21 ~ 2026-12-27)
    { date: '2026-12-21', classDelta: 5.5 },
    { date: '2026-12-27', classDelta: -1.5 }, // 週日仍屬上週
    // 第 3 週 (2026-12-14 ~ 2026-12-20)
    { date: '2026-12-15', classDelta: 7 },
    // 第 4 週 (2026-12-07 ~ 2026-12-13)
    { date: '2026-12-08', classDelta: 4 },
    // 更早週次（2026-S1）
    { date: '2026-08-03', classDelta: 12 },
    // 更早週次（2025-S2）
    { date: '2026-07-27', classDelta: 8 },
    // 更早週次（2025-S1，同一學期多週依 weekId 由新到舊，含 1 月底跨 2 月）
    { date: '2026-01-12', classDelta: 6 },
    { date: '2026-01-26', classDelta: 3 },
    // 無效資料（略過）
    { date: '2026-02-30', classDelta: 100 },
    { date: 'invalid', classDelta: 100 },
    { date: '2026-12-29', classDelta: Number.NaN },
    { date: '2026-12-29', classDelta: Number.POSITIVE_INFINITY },
    { date: '2026-12-29', classDelta: Number.NEGATIVE_INFINITY }
  ];

  const summary = summarizeClassScoreWeeks(batches, '2026-12-31');

  assert.deepEqual(summary.thisWeek, {
    weekId: '2026-12-28',
    shortRange: '12/28–01/03',
    semesterKey: '2026-S1',
    total: 13
  });
  assert.deepEqual(summary.lastWeek, {
    weekId: '2026-12-21',
    shortRange: '12/21–12/27',
    semesterKey: '2026-S1',
    total: 4
  });
  assert.equal(summary.recentWeeks.length, 4);
  assert.deepEqual(summary.recentWeeks.map(w => w.weekId), [
    '2026-12-28',
    '2026-12-21',
    '2026-12-14',
    '2026-12-07'
  ]);
  assert.equal(summary.olderWeekCount, 4);
  assert.deepEqual(summary.olderWeeksBySemester, [
    {
      semesterKey: '2026-S1',
      weeks: [{ weekId: '2026-08-03', shortRange: '08/03–08/09', semesterKey: '2026-S1', total: 12 }]
    },
    {
      semesterKey: '2025-S2',
      weeks: [{ weekId: '2026-07-27', shortRange: '07/27–08/02', semesterKey: '2025-S2', total: 8 }]
    },
    {
      semesterKey: '2025-S1',
      weeks: [
        { weekId: '2026-01-26', shortRange: '01/26–02/01', semesterKey: '2025-S1', total: 3 },
        { weekId: '2026-01-12', shortRange: '01/12–01/18', semesterKey: '2025-S1', total: 6 }
      ]
    }
  ]);

  // 無資料時仍補齊本週與上週為 0
  const empty = summarizeClassScoreWeeks([], '2026-12-31');
  assert.equal(empty.thisWeek.total, 0);
  assert.equal(empty.lastWeek.total, 0);
  assert.equal(empty.recentWeeks.length, 2);
  assert.equal(empty.olderWeekCount, 0);
  assert.deepEqual(empty.olderWeeksBySemester, []);
});
