import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { firebaseStore } from '../server/firebase-store.mjs';
import { createStudentLookup, lookupDigest, newLookupCode, studentSessions } from '../server/student-access.mjs';

test('Firestore-backed lookup isolates standings, history and draw records', {
  skip: !process.env.FIRESTORE_EMULATOR_HOST
}, async t => {
  const projectId = process.env.GCLOUD_PROJECT || 'class-points-rules-test';
  const app = initializeApp({ projectId }, randomUUID());
  const db = getFirestore(app);
  t.after(async () => { await db.terminate(); await deleteApp(app); });
  const store = firebaseStore(db, randomUUID());
  const create = (path, value) => store.data.collection(path[0]).doc(path[1]).set(value);
  const timestamp = Timestamp.fromMillis(1000);
  await Promise.all([
    create(['teachers', 'teacher'], { teacherId: 'owner' }),
    create(['classes', 'room'], { teacherId: 'owner', classCode: 'ROOM' }),
    create(['class_codes', 'ROOM'], { classId: 'room' }),
    create(['reward_cards', 'room'], { cards: [
      { id: 'dj_song', name: '點歌 DJ 卡', desc: '選歌', weight: 7 },
      { id: 'hidden', name: '停用卡', enabled: false }
    ] }),
    create(['student_points', 'one'], { classId: 'room', studentNumber: '1', name: '甲', points: 25 }),
    create(['student_points', 'two'], { classId: 'room', studentNumber: '2', name: '乙', points: 30 }),
    create(['point_history', 'history-one'], { classId: 'room', studentId: 'one', change: 2, createdAt: timestamp }),
    create(['point_history', 'history-two'], { classId: 'room', studentId: 'two', change: 99, createdAt: timestamp }),
    store.data.collection('classes').doc('room').collection('student_draws').doc('draw-one').set({
      classId: 'room', studentId: 'one', card: { id: 'dj_song', name: '點歌 DJ 卡' }, cost: 3, createdAt: timestamp
    }),
    store.data.collection('classes').doc('room').collection('student_draws').doc('draw-two').set({
      classId: 'room', studentId: 'two', card: { id: 'snack_1' }, cost: 3, createdAt: timestamp
    })
  ]);
  const code = newLookupCode();
  const digest = await lookupDigest(code);
  await assert.rejects(store.issueCredential('another-teacher', 'room', 'one', digest), { status: 403 });
  await store.issueCredential('teacher', 'room', 'one', digest);
  const lookup = createStudentLookup({ store, sessions: studentSessions('s'.repeat(32)) });
  const login = { classCode: 'ROOM', seat: '1', code };
  const { token, standing } = await lookup.login(login);
  assert.deepEqual(standing, {
    name: '甲', studentNumber: '1', availablePoints: 25, performanceTotal: 25, rank: 2,
    topFive: [{ rank: 1, points: 30 }, { rank: 2, points: 25 }], growthThresholds: [], showRewardGuide: true
  });
  const session = await lookup.authenticatedStudent(token);
  const reading = store.data.collection('classes').doc('room').collection('activities').doc('reading');
  await reading.set({ roundId: 'one' });
  await reading.collection('rounds').doc('one').set({
    number: 1, total: 22, totals: { a: 7, b: 15 }, originalPoints: { one: 3, two: 15 },
    config: { threshold: 100, groups: { a: '甲組', b: '乙組' }, members: {
      one: { groupId: 'a', seat: '1', weight: 2 }, two: { groupId: 'b', seat: '2', weight: 1 },
      ghost: { groupId: 'a', seat: '3', weight: 4 }
    } }
  });
  const readingTotals = { round: 1, points: 3, classTotal: 22, threshold: 100, groupName: '甲組', groupTotal: 7,
    groups: [{ name: '甲組', total: 7, own: true }, { name: '乙組', total: 15, own: false }] };
  assert.deepEqual((await lookup.standing(token)).reading, { ...readingTotals, members: [{ seat: '1', points: 3, self: true }] });
  await reading.update({ studentDetails: 'hidden' });
  assert.deepEqual((await lookup.standing(token)).reading, readingTotals);
  await reading.update({ studentDetails: 'weights' });
  assert.deepEqual((await lookup.standing(token)).reading, { ...readingTotals, members: [{ seat: '1', points: 3, self: true, weight: 2 }] });
  const firstRound = (await reading.collection('rounds').doc('one').get()).data();
  await reading.collection('rounds').doc('two').set({ ...firstRound, number: 2, total: 0, totals: {}, originalPoints: {} });
  await reading.update({ roundId: 'two' });
  assert.deepEqual((await lookup.standing(token)).reading, {
    ...readingTotals, round: 2, points: 0, classTotal: 0, groupTotal: 0,
    groups: readingTotals.groups.map(group => ({ ...group, total: 0 })),
    members: [{ seat: '1', points: 0, self: true, weight: 2 }]
  });
  assert.deepEqual(await store.rewardGuide(session.classId), {
    cards: [{ name: '點歌 DJ 卡', desc: '選歌', imageKey: 'dj_song', imageFile: '' }]
  });
  await store.data.collection('reward_cards').doc('room').update({ showRewardGuide: false });
  assert.equal((await lookup.standing(token)).showRewardGuide, false);
  assert.equal((await store.rewardGuide(session.classId)).cards.length, 1);
  const records = await store.records(session);
  assert.deepEqual(records.points.map(row => [row.id, row.change, row.time]), [['history-one', 2, 1000]]);
  assert.deepEqual(records.draws.map(row => [row.id, row.card.id, row.time]), [['draw-one', 'dj_song', 1000]]);
  const newCode = newLookupCode();
  await store.changeCredential(session, await lookupDigest(newCode));
  await assert.rejects(store.records(session), { status: 401 });
  await assert.rejects(lookup.login(login), { status: 401 });
  assert.equal((await lookup.login({ ...login, code: newCode })).standing.rank, 2);
  const rows = [
    { id: 'one', name: '甲', studentNumber: '1', code: 'abc_1', credential: await lookupDigest('abc_1') },
    { id: 'two', name: '乙', studentNumber: '2', code: 'abc-2', credential: await lookupDigest('abc-2') }
  ];
  await assert.rejects(store.issueBatch('another-teacher', 'room', rows, 'reset'), { status: 403 });
  const generated = await store.issueBatch('teacher', 'room', rows, 'generate');
  assert.deepEqual(generated.skipped, ['one']);
  assert.deepEqual(generated.issued.map(row => row.id), ['two']);
  assert.equal((await lookup.login({ ...login, code: newCode })).standing.name, '甲');
  await assert.rejects(store.issueBatch('teacher', 'room', [rows[0], { ...rows[1], name: '不符' }], 'reset'), { status: 409 });
  assert.equal((await lookup.login({ ...login, code: newCode })).standing.name, '甲');
  const reset = await store.issueBatch('teacher', 'room', rows, 'reset');
  assert.equal(reset.issued.length, 2);
  await assert.rejects(lookup.login({ ...login, code: newCode }), { status: 401 });
  assert.equal((await lookup.login({ ...login, code: 'abc_1' })).standing.name, '甲');
});
