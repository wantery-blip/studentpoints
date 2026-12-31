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

  assert.equal(summary.thisWeek.weekId, '2026-12-28');
  assert.equal(summary.thisWeek.shortRange, '12/28–01/03');
  assert.equal(summary.thisWeek.semesterKey, '2026-S1');
  assert.equal(summary.thisWeek.total, 13);
  assert.equal(summary.thisWeek.revertedCount, 1);
  assert.deepEqual(summary.thisWeek.batches.map(b => [b.date, b.classDelta]), [
    ['2027-01-03', 0.8],
    ['2026-12-31', 2.3],
    ['2026-12-31', -0.1],
    ['2026-12-28', 10]
  ]);

  assert.equal(summary.lastWeek.weekId, '2026-12-21');
  assert.equal(summary.lastWeek.shortRange, '12/21–12/27');
  assert.equal(summary.lastWeek.semesterKey, '2026-S1');
  assert.equal(summary.lastWeek.total, 4);
  assert.equal(summary.lastWeek.revertedCount, 0);
  assert.deepEqual(summary.lastWeek.batches.map(b => [b.date, b.classDelta]), [
    ['2026-12-27', -1.5],
    ['2026-12-21', 5.5]
  ]);

  assert.equal(summary.recentWeeks.length, 4);
  assert.deepEqual(summary.recentWeeks.map(w => w.weekId), [
    '2026-12-28',
    '2026-12-21',
    '2026-12-14',
    '2026-12-07'
  ]);
  assert.equal(summary.olderWeekCount, 4);
  assert.deepEqual(summary.olderWeeksBySemester.map(g => ({
    semesterKey: g.semesterKey,
    weeks: g.weeks.map(w => ({ weekId: w.weekId, shortRange: w.shortRange, semesterKey: w.semesterKey, total: w.total, count: w.batches.length }))
  })), [
    {
      semesterKey: '2026-S1',
      weeks: [{ weekId: '2026-08-03', shortRange: '08/03–08/09', semesterKey: '2026-S1', total: 12, count: 1 }]
    },
    {
      semesterKey: '2025-S2',
      weeks: [{ weekId: '2026-07-27', shortRange: '07/27–08/02', semesterKey: '2025-S2', total: 8, count: 1 }]
    },
    {
      semesterKey: '2025-S1',
      weeks: [
        { weekId: '2026-01-26', shortRange: '01/26–02/01', semesterKey: '2025-S1', total: 3, count: 1 },
        { weekId: '2026-01-12', shortRange: '01/12–01/18', semesterKey: '2025-S1', total: 6, count: 1 }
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

test('週次明細確定性：純復原舊週不佔名額且亂序輸入排序一致', () => {
  const unordered = [
    { date: '2026-12-28', classDelta: 1, time: 100 },
    { date: '2026-12-31', classDelta: 2, time: 200 },
    { date: '2026-12-31', classDelta: 3, time: 500 },
    // 只有已復原紀錄的舊歷史週（不應生出 0 分週）
    { date: '2026-11-30', classDelta: 50, reverted: true }
  ];
  const reversed = [...unordered].reverse();
  const s1 = summarizeClassScoreWeeks(unordered, '2026-12-31');
  const s2 = summarizeClassScoreWeeks(reversed, '2026-12-31');

  assert.equal(s1.recentWeeks.length, 2); // 僅有本週與上週
  assert.equal(s1.olderWeekCount, 0);
  assert.deepEqual(
    s1.thisWeek.batches.map(b => [b.date, b.time, b.classDelta]),
    [
      ['2026-12-31', 500, 3],
      ['2026-12-31', 200, 2],
      ['2026-12-28', 100, 1]
    ]
  );
  assert.deepEqual(s1.thisWeek.batches, s2.thisWeek.batches);
});
