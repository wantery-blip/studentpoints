import test from 'node:test';
import assert from 'node:assert/strict';
import {
  autoBatchIdForDate,
  DEFAULT_AUTO_SCHEDULE,
  evaluateAutoSchedule,
  isValidDateKey,
  isValidTimeKey,
  normalizeAutoSchedule,
  parseExcludedDates,
  selectAutoCommitItems,
  taiwanClockParts
} from '../src/classScoreAuto.ts';

test('台灣時鐘、日期與排除日期解析驗證', () => {
  const parts = taiwanClockParts(new Date('2026-12-17T16:05:00Z'));
  assert.deepEqual(parts, { date: '2026-12-18', time: '00:05', weekday: 5 });

  assert.equal(isValidDateKey('2026-12-18'), true);
  assert.equal(isValidDateKey('2026-02-30'), false);
  assert.equal(isValidDateKey('2026/12/18'), false);
  assert.equal(isValidTimeKey('08:00'), true);
  assert.equal(isValidTimeKey('23:59'), true);
  assert.equal(isValidTimeKey('24:00'), false);

  const parsed = parseExcludedDates('2027-02-28, 2027-01-01，2027-01-01\n2026-02-30 abc');
  assert.deepEqual(parsed.dates, ['2027-01-01', '2027-02-28']);
  assert.deepEqual(parsed.invalid, ['2026-02-30', 'abc']);
  assert.equal(autoBatchIdForDate('2026-12-18'), 'auto_2026-12-18');
});

test('evaluateAutoSchedule 正確判斷啟用、暫停、假日、週末與 08:00 後補入帳', () => {
  const fridayBefore8 = new Date('2026-12-18T07:59:00+08:00');
  const fridayAt8 = new Date('2026-12-18T08:00:00+08:00');
  const fridayAfternoon = new Date('2026-12-18T14:30:00+08:00');
  const saturdayMorning = new Date('2026-12-19T09:00:00+08:00');
  const sundayMorning = new Date('2026-12-20T09:00:00+08:00');

  assert.equal(evaluateAutoSchedule(DEFAULT_AUTO_SCHEDULE, fridayAt8).shouldRun, false);

  const enabled = normalizeAutoSchedule({ enabled: true, time: '08:00', weekdaysOnly: true });
  assert.equal(evaluateAutoSchedule(enabled, fridayBefore8).shouldRun, false);
  assert.equal(evaluateAutoSchedule(enabled, fridayAt8).shouldRun, true);
  assert.equal(evaluateAutoSchedule(enabled, fridayAfternoon).shouldRun, true);
  assert.equal(evaluateAutoSchedule(enabled, saturdayMorning).shouldRun, false);
  assert.equal(evaluateAutoSchedule(enabled, sundayMorning).shouldRun, false);

  // 停用週一～五限制時，週末達時間亦可執行
  assert.equal(evaluateAutoSchedule({ ...enabled, weekdaysOnly: false }, saturdayMorning).shouldRun, true);

  // 一鍵暫停開關
  assert.equal(evaluateAutoSchedule({ ...enabled, paused: true }, fridayAfternoon).shouldRun, false);

  // 暫停日期區間（如寒暑假）
  assert.equal(
    evaluateAutoSchedule({ ...enabled, pauseStart: '2026-12-15', pauseEnd: '2026-12-22' }, fridayAfternoon).shouldRun,
    false
  );
  assert.equal(
    evaluateAutoSchedule({ ...enabled, pauseStart: '2026-12-19', pauseEnd: '2026-12-25' }, fridayAfternoon).shouldRun,
    true
  );

  // 排除日期（國定假日／補假）
  assert.equal(
    evaluateAutoSchedule({ ...enabled, excludedDates: ['2026-12-18'] }, fridayAfternoon).shouldRun,
    false
  );
});

test('selectAutoCommitItems 僅挑選啟用中、今日未入帳且參與自動的每日項目並依 order 排序', () => {
  const templates = [
    { id: 't3', title: '放學整潔', defaultDelta: 2, defaultSelected: true, enabled: true, order: 3, scope: 'daily' },
    { id: 't1', title: '早自習', defaultDelta: 1, defaultSelected: true, enabled: true, order: 1, scope: 'daily' },
    { id: 't2', title: '手動專用', defaultDelta: 1, defaultSelected: false, enabled: true, order: 2, scope: 'daily', autoCommit: false },
    { id: 't4', title: '僅今日', defaultDelta: 3, defaultSelected: true, enabled: true, order: 0, scope: 'today', effectiveDate: '2026-12-18' },
    { id: 't5', title: '已停用', defaultDelta: 1, defaultSelected: true, enabled: false, order: 4, scope: 'daily' }
  ];

  const day = {
    date: '2026-12-18',
    items: [
      { itemId: 't1', title: '早自習', committed: true, committedDelta: 1, adjustmentDelta: 0 }
    ]
  };

  assert.deepEqual(selectAutoCommitItems(templates, undefined, '2026-12-18').map(i => i.id), ['t1', 't3']);
  assert.deepEqual(selectAutoCommitItems(templates, day, '2026-12-18').map(i => i.id), ['t3']);
  // 跨日後昨天的已打卡紀錄不可擋到今天
  assert.deepEqual(selectAutoCommitItems(templates, day, '2026-12-21').map(i => i.id), ['t1', 't3']);
});
