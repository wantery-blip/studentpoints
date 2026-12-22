import test from 'node:test';
import assert from 'node:assert/strict';
import {
  completedWeekWindowsSince,
  DEFAULT_WEEKLY_REWARD_CONFIG,
  evaluateWeeklyEligibility,
  nextConfigAfterSave,
  nextTaiwanWeekId,
  previousTaiwanWeekWindow,
  splitWeeklyEligibilityColumns,
  taiwanSemesterKey,
  taiwanWeekWindow,
  weekWindowFromId
} from '../src/weeklyRewardModel.ts';

test('台灣時間週期邊界（週一 00:00 至下週一 00:00 不含）與學期鍵', () => {
  // 2026-12-21 是週一
  const mondayStart = Date.parse('2026-12-21T00:00:00+08:00');
  const sundayEnd = Date.parse('2026-12-27T23:59:59+08:00');
  const nextMonday = Date.parse('2026-12-28T00:00:00+08:00');

  const w1 = taiwanWeekWindow(mondayStart);
  const w2 = taiwanWeekWindow(sundayEnd);
  const w3 = taiwanWeekWindow(nextMonday);

  assert.equal(w1.weekId, '2026-12-21');
  assert.equal(w2.weekId, '2026-12-21');
  assert.equal(w1.startAt, mondayStart);
  assert.equal(w1.endAt, nextMonday);
  assert.equal(w1.label, '2026/12/21 ～ 2026/12/27');
  assert.equal(w3.weekId, '2026-12-28');
  assert.equal(nextTaiwanWeekId(mondayStart), '2026-12-28');
  assert.equal(previousTaiwanWeekWindow(nextMonday).weekId, '2026-12-21');

  assert.equal(taiwanSemesterKey(Date.parse('2027-01-15T12:00:00+08:00')), '2026-S1');
  assert.equal(taiwanSemesterKey(Date.parse('2027-02-01T00:00:00+08:00')), '2026-S2');
  assert.equal(taiwanSemesterKey(Date.parse('2027-08-01T00:00:00+08:00')), '2027-S1');
});

test('資格判定：無扣分、有扣分（非淨額）、撤銷扣分、兌獎、跨模組異動、離班與班級隔離', () => {
  const week = weekWindowFromId('2026-12-14'); // 2026/12/14 ~ 2026/12/20
  const inWeek = Date.parse('2026-12-16T10:00:00+08:00');
  const nextWeekStart = week.endAt;

  const students = [
    { id: 's1', classId: 'c1', studentNumber: '1', name: '無扣分' },
    { id: 's2', classId: 'c1', studentNumber: '2', name: '淨增但有扣分' },
    { id: 's3', classId: 'c1', studentNumber: '3', name: '扣分已撤銷' },
    { id: 's4', classId: 'c1', studentNumber: '4', name: '只有兌獎抽卡' },
    { id: 's5', classId: 'c1', studentNumber: '5', name: '只有跨模組扣分' },
    { id: 's6', classId: 'c1', studentNumber: '6', name: '已轉出', status: 'transferred' },
    { id: 's7', classId: 'c1', studentNumber: '7', name: '停用', active: false },
    { id: 's8', classId: 'c1', studentNumber: '8', name: '下週才入班', joinedDate: '2026-12-21' },
    { id: 's9', classId: 'c2', studentNumber: '1', name: '他班學生' }
  ];

  const histories = [
    // s2 淨增 +9（+10 與 -1），仍屬有個人扣分，不符合資格
    { classId: 'c1', studentId: 's2', change: 10, type: '學生加扣分', createdAt: inWeek },
    { classId: 'c1', studentId: 's2', change: -1, type: '學生加扣分', createdAt: inWeek },
    // s3 扣分已撤銷（reverted: true）→ 符合資格
    { classId: 'c1', studentId: 's3', change: -2, type: '學生加扣分', reverted: true, createdAt: inWeek },
    // s4 僅有獎卡兌換 → 符合資格
    { classId: 'c1', studentId: 's4', change: -40, type: '兌點抽卡', createdAt: inWeek },
    { classId: 'c1', studentId: 's4', change: -10, type: '兌獎', createdAt: inWeek },
    // s5 小組／全班連動／閱讀不計入個人扣分 → 符合資格
    { classId: 'c1', studentId: 's5', change: -2, type: '全班連動', createdAt: inWeek },
    { classId: 'c1', studentId: 's5', change: -1, type: '小組加扣分', createdAt: inWeek },
    // 落在下週一 00:00（不含）的扣分不可影響上週資格
    { classId: 'c1', studentId: 's1', change: -3, type: '學生加扣分', createdAt: nextWeekStart },
    // 他班同座號扣分不影響 c1
    { classId: 'c2', studentId: 's1', change: -5, type: '學生加扣分', createdAt: inWeek }
  ];

  const result = evaluateWeeklyEligibility(students, histories, 'c1', week, 5);
  assert.deepEqual(result.rows.map(r => r.studentId), ['s1', 's2', 's3', 's4', 's5']);
  assert.deepEqual(result.eligibleRecipients.map(r => r.studentId), ['s1', 's3', 's4', 's5']);
  assert.equal(result.totalAwarded, 20);
  assert.equal(result.rows.find(r => r.studentId === 's2').deductionCount, 1);
  assert.equal(result.rows.find(r => r.studentId === 's2').deductionTotal, -1);
});

test('停用／重新啟用／修改分數與模式於下個完整統計週生效，且跨週期不遺失', () => {
  const dec16 = Date.parse('2026-12-16T10:00:00+08:00'); // 週三（2026-12-14 週）
  const enabled = nextConfigAfterSave(DEFAULT_WEEKLY_REWARD_CONFIG, { enabled: true, points: 5, mode: 'manual' }, dec16);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.effectiveFromWeek, '2026-12-21');

  // 本週內與 2026-12-21 尚未結束前，completedWeekWindowsSince 為空（不追溯）
  assert.deepEqual(completedWeekWindowsSince(enabled.effectiveFromWeek, dec16), []);
  assert.deepEqual(completedWeekWindowsSince(enabled.effectiveFromWeek, Date.parse('2026-12-27T23:59:59+08:00')), []);

  // 跨兩週後（2027-01-05），2026-12-21 與 2026-12-28 兩週都在待處理清單，不會因跨週遺失
  const jan5 = Date.parse('2027-01-05T09:00:00+08:00');
  assert.deepEqual(
    completedWeekWindowsSince(enabled.effectiveFromWeek, jan5).map(w => w.weekId),
    ['2026-12-21', '2026-12-28']
  );

  // 若於 2026-12-28 當週停用，停用週及之後不再產生新獎勵
  const disabled = nextConfigAfterSave(enabled, { enabled: false, points: 5, mode: 'manual' }, Date.parse('2026-12-29T10:00:00+08:00'));
  assert.equal(disabled.disabledAtWeek, '2026-12-28');
  assert.deepEqual(
    completedWeekWindowsSince(disabled.effectiveFromWeek, jan5, disabled.disabledAtWeek).map(w => w.weekId),
    ['2026-12-21']
  );

  // 修改分數會推遲至下個完整統計週生效
  const updatedPoints = nextConfigAfterSave(enabled, { enabled: true, points: 8, mode: 'manual' }, Date.parse('2026-12-22T12:00:00+08:00'));
  assert.equal(updatedPoints.effectiveFromWeek, '2026-12-28');
  assert.throws(() => nextConfigAfterSave(enabled, { enabled: true, points: 0, mode: 'manual' }, dec16));
  assert.throws(() => nextConfigAfterSave(enabled, { enabled: true, points: 2.5, mode: 'manual' }, dec16));
});

test('splitWeeklyEligibilityColumns 依性別左右分欄；無性別時對半切且左多右少', () => {
  const withGender = [
    { studentId: '1', seat: '1', name: '男甲', gender: 'male', eligible: true, deductionCount: 0, deductionTotal: 0 },
    { studentId: '2', seat: '2', name: '女乙', gender: 'female', eligible: true, deductionCount: 0, deductionTotal: 0 },
    { studentId: '3', seat: '3', name: '男丙', gender: 'male', eligible: false, deductionCount: 1, deductionTotal: -1 }
  ];
  const gSplit = splitWeeklyEligibilityColumns(withGender);
  assert.equal(gSplit.hasGender, true);
  assert.equal(gSplit.leftTitle, '男生');
  assert.equal(gSplit.rightTitle, '女生');
  assert.deepEqual(gSplit.left.map(r => r.studentId), ['1', '3']);
  assert.deepEqual(gSplit.right.map(r => r.studentId), ['2']);

  const noGender = [1, 2, 3, 4, 5].map(n => ({
    studentId: String(n), seat: String(n), name: `學生${n}`, gender: '', eligible: true, deductionCount: 0, deductionTotal: 0
  }));
  const nSplit = splitWeeklyEligibilityColumns(noGender);
  assert.equal(nSplit.hasGender, false);
  assert.deepEqual(nSplit.left.map(r => r.studentId), ['1', '2', '3']);
  assert.deepEqual(nSplit.right.map(r => r.studentId), ['4', '5']);
});
