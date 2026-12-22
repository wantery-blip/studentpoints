import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newActivityConfig,
  newActivityRound,
  previewActivityWeights,
  rankActivityGroups,
  rankReadingLeaders
} from '../src/activityModel.ts';
import { readingSemesterStart } from '../src/activityStore.ts';

const taiwanIso = (iso) => new Date(readingSemesterStart(Date.parse(iso))).toISOString();

test('readingSemesterStart 正確計算台灣時間上下學期起點', () => {
  // 2027-01 仍屬於 2026-08 起之上學期
  assert.equal(taiwanIso('2027-01-15T12:00:00+08:00'), '2026-07-31T16:00:00.000Z');
  // 2027-02 與 2027-07 屬於 2027-02 起之下學期
  assert.equal(taiwanIso('2027-02-01T00:00:00+08:00'), '2027-01-31T16:00:00.000Z');
  assert.equal(taiwanIso('2027-07-31T23:59:59+08:00'), '2027-01-31T16:00:00.000Z');
  // 2027-08 與 2027-12 屬於 2027-08 起之上學期
  assert.equal(taiwanIso('2027-08-01T00:00:00+08:00'), '2027-07-31T16:00:00.000Z');
  assert.equal(taiwanIso('2027-12-22T09:00:00+08:00'), '2027-07-31T16:00:00.000Z');
});

test('rankReadingLeaders 過濾 0 分、支援同分並列名次並遵守上限', () => {
  const students = [
    { id: 's1', name: '甲', studentNumber: '10' },
    { id: 's2', name: '乙', studentNumber: '2' },
    { id: 's3', name: '丙', studentNumber: '3' },
    { id: 's4', name: '丁', studentNumber: '4' },
    { id: 's5', name: '戊', studentNumber: '5' }
  ];
  const scores = { s1: 20, s2: 20, s3: 15.04, s4: 0 };

  const leaders = rankReadingLeaders(students, scores, 9);
  assert.deepEqual(
    leaders.map(({ id, rank, score }) => ({ id, rank, score })),
    [
      { id: 's2', rank: 1, score: 20 },
      { id: 's1', rank: 1, score: 20 },
      { id: 's3', rank: 3, score: 15 }
    ]
  );

  // 超過 limit 時截斷
  const manyStudents = Array.from({ length: 12 }, (_, idx) => ({
    id: `m${idx + 1}`,
    name: `學生${idx + 1}`,
    studentNumber: String(idx + 1)
  }));
  const manyScores = Object.fromEntries(manyStudents.map((s, idx) => [s.id, 12 - idx]));
  assert.equal(rankReadingLeaders(manyStudents, manyScores, 9).length, 9);
  assert.deepEqual(rankReadingLeaders(students, null, 9), []);
});

test('rankActivityGroups 支援總分／平均排名與同分並列獎勵', () => {
  const config = newActivityConfig();
  config.groups = { g1: '第一組', g2: '第二組', g3: '第三組' };
  config.members = {
    a: { groupId: 'g1', weight: 1, name: 'A', seat: '1' },
    b: { groupId: 'g1', weight: 1, name: 'B', seat: '2' },
    c: { groupId: 'g2', weight: 1, name: 'C', seat: '3' },
    d: { groupId: 'g3', weight: 1, name: 'D', seat: '4' }
  };
  const round = newActivityRound(1, config);
  round.totals = { g1: 20, g2: 10, g3: 10 };

  const byTotal = rankActivityGroups(round);
  assert.deepEqual(
    byTotal.map(({ id, rank, reward }) => ({ id, rank, reward })),
    [
      { id: 'g1', rank: 1, reward: 10 },
      { id: 'g2', rank: 2, reward: 5 },
      { id: 'g3', rank: 2, reward: 5 }
    ]
  );

  round.config.ranking = 'average';
  const byAverage = rankActivityGroups(round);
  assert.deepEqual(
    byAverage.map(({ rank, reward }) => ({ rank, reward })),
    [
      { rank: 1, reward: 10 },
      { rank: 1, reward: 10 },
      { rank: 1, reward: 10 }
    ]
  );
});

test('previewActivityWeights 驗證 1～5 整數權重與座號存在性', () => {
  const config = newActivityConfig();
  config.members = { s1: { groupId: 'g1', weight: 2, name: '王小明', seat: '01' } };
  const students = [{ id: 's1', name: '王小明', studentNumber: '01' }];

  const preview = previewActivityWeights('座號,權重\n01,5', config, students);
  assert.deepEqual(preview, [{ id: 's1', name: '王小明', seat: '01', previous: 2, weight: 5 }]);

  assert.throws(() => previewActivityWeights('01,6', config, students));
  assert.throws(() => previewActivityWeights('01,1.5', config, students));
  assert.throws(() => previewActivityWeights('99,3', config, students));
});
