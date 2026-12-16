import assert from 'node:assert/strict';
import test from 'node:test';
import { classStandings, createStudentLookup, lookupDigest, newLookupCode, studentSessions, validLookupCode } from '../server/student-access.mjs';

test('lookup codes support five characters and retain existing long codes', () => {
  assert.equal(validLookupCode('abc_1'), true);
  assert.equal(validLookupCode('a-123'), true);
  assert.equal(validLookupCode('1234'), false);
  assert.equal(validLookupCode('abc 空'), false);
  assert.equal(validLookupCode('a'.repeat(64)), true);
  assert.match(newLookupCode(), /^[A-HJ-NP-Z2-9]{6}$/);
});

test('student login returns only that student, including rank and group contribution', async () => {
  const code = newLookupCode();
  let credential = { ...await lookupDigest(code), classId: 'class-a' };
  let attempts = 0;
  let now = 100;
  const students = [
    { id: 'one', classId: 'class-a', studentNumber: '1', name: '甲', points: 5, performancePoints: 20, groupId: 1 },
    { id: 'two', classId: 'class-a', studentNumber: '2', name: '乙', points: 8 }
  ];
  const store = {
    async limitLogin() { attempts++; },
    async findStudent(classCode, number) { return classCode === 'ROOM-A' && students.find(s => s.studentNumber === number); },
    async credential(id) { return id === 'one' ? credential : undefined; },
    async standings() { return classStandings({ groupPointDivisor: 2 }, students, [{ groupId: 1, points: 10 }]); },
    async growthSettings() { return { growthThresholds: [120, 280, 480, 780] }; },
    async showRewardGuide() { return false; }
  };
  const lookup = createStudentLookup({ store, sessions: studentSessions('s'.repeat(32), () => now) });
  const { token, standing } = await lookup.login({ classCode: ' room-a ', seat: '1', code });
  assert.deepEqual(standing, {
    name: '甲', studentNumber: '1', availablePoints: 10, performanceTotal: 25, rank: 1,
    topFive: [{ rank: 1, points: 25 }, { rank: 2, points: 8 }], growthThresholds: [120, 280, 480, 780], showRewardGuide: false
  });
  assert.deepEqual(await lookup.standing(token), standing);
  await assert.rejects(lookup.login({ classCode: 'ROOM-A', seat: '2', code }), { status: 401 });
  await assert.rejects(lookup.login({ classCode: 'ROOM-A', seat: '1', code: newLookupCode() }), { status: 401 });
  await assert.rejects(lookup.standing(token + '.invalid'), { status: 401 });
  assert.equal(attempts, 3); // Includes trying the first student's code with the second student's seat.
  now += 31 * 60_000;
  await assert.rejects(lookup.standing(token), { status: 401 });
  now = 100;
  credential = { ...await lookupDigest(newLookupCode()), classId: 'class-a' };
  await assert.rejects(lookup.standing(token), { status: 401 });
});
