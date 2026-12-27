import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, increment, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { commitScoreChunk, scoreBatchChunks, undoScoreChunk } from '../src/scoreBatches.ts';
import { classScoreRefs, createClassScoreStore } from '../src/classScoreStore.ts';
import { taiwanDateKey } from '../src/classScoreMath.ts';
import { activityStore } from '../src/activityStore.ts';
import { finishReadingBackup, readingBackupJob } from '../src/readingBackup.ts';
import { newActivityConfig, parseActivityInput, previewActivityInput, rankActivityGroups } from '../src/activityModel.ts';
import { createWeeklyRewardStore, weeklyRewardRefs } from '../src/weeklyRewardStore.ts';
import { weekWindowFromId } from '../src/weeklyRewardModel.ts';

const projectId = 'class-points-rules-test';
const namespace = 'default-app-id';
const base = `artifacts/${namespace}/public/data`;
const rules = readFileSync(resolve('firestore.rules'), 'utf8');
let testEnv;

const teacherDb = (uid, teacherId) => testEnv.authenticatedContext(uid, {
  email: `${uid}@example.test`,
  firebase: { sign_in_provider: 'password' }
}).firestore();
const primaryAdminDb = () => testEnv.authenticatedContext('primary-admin', {
  email: 'wantery@gmail.com',
  firebase: { sign_in_provider: 'password' }
}).firestore();
const studentDb = uid => testEnv.authenticatedContext(uid, {
  firebase: { sign_in_provider: 'anonymous' }
}).firestore();
const path = (...parts) => `${base}/${parts.join('/')}`;

async function seed() {
  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, path('teachers', 'teacher-a')), { teacherId: 'legacy-a', email: 'teacher-a@example.test', backupUrl: '' });
    await setDoc(doc(db, path('teachers', 'teacher-b')), { teacherId: 'legacy-b', email: 'teacher-b@example.test', backupUrl: '' });
    await setDoc(doc(db, path('teachers', 'primary-admin')), { teacherId: 'primary-admin', email: 'wantery@gmail.com', backupUrl: '' });
    await setDoc(doc(db, path('classes', 'class-a')), { teacherId: 'legacy-a', name: '甲班', classCode: 'SAFE2026', totalGroups: 4 });
    await setDoc(doc(db, path('classes', 'class-b')), { teacherId: 'legacy-b', name: '乙班', classCode: 'OTHER2026', totalGroups: 4 });
    await setDoc(doc(db, path('class_codes', 'SAFE2026')), { classId: 'class-a', teacherId: 'legacy-a' });
    await setDoc(doc(db, path('class_codes', 'OTHER2026')), { classId: 'class-b', teacherId: 'legacy-b' });
    await setDoc(doc(db, path('student_points', 'student-a')), { name: '王小明', studentNumber: '01', points: 3, classId: 'class-a' });
    await setDoc(doc(db, path('student_points', 'student-b')), { name: '陳小華', studentNumber: '02', points: 8, classId: 'class-b' });
    await setDoc(doc(db, path('point_history', 'history-a')), { classId: 'class-a', studentId: 'student-a', teacherId: 'legacy-a', change: 1, reason: '既有紀錄', type: '學生加扣分', eventId: 'history-a', createdAt: new Date() });
    await setDoc(doc(db, path('class_access', 'student-a_class-a')), { uid: 'student-a', classId: 'class-a', code: 'SAFE2026' });
    await setDoc(doc(db, path('student_lookup_credentials', 'student-a')), { classId: 'class-a', digest: 'fixture' });
    await setDoc(doc(db, path('teacher_auth', 'legacy-a')), { password: 'never-exposed' });
  });
}

before(async () => {
  testEnv = await initializeTestEnvironment({ projectId, firestore: { rules } });
});
beforeEach(seed);

test('閱讀同名次獎勵順延，平均分以組員數換算', () => {
  const config = { ...newActivityConfig(), groups: { a: '甲', b: '乙', c: '丙' },
    members: Object.fromEntries(['a','a','b','c'].map((groupId, i) => [String(i), { groupId }])) };
  const totals = { a: 36, b: 36, c: 28 };
  const round = { config, totals };
  assert.deepEqual(rankActivityGroups(round).map(group => [group.rank, group.reward]), [[1,10],[1,10],[3,3]]);
  assert.deepEqual(rankActivityGroups({ ...round, config: { ...config, ranking: 'average' } }).map(group => group.id), ['b','c','a']);
});

test('閱讀批次與結算可重試，復原與設定快照保持一致', async () => {
  const db = teacherDb('teacher-a');
  const store = activityStore(db, namespace, 'class-a', 'reading');
  const config = {
    ...newActivityConfig(), threshold: 10, groups: { a: '第一組' },
    members: { 'student-a': { groupId: 'a', weight: 5, name: '甲', seat: '01' } }
  };
  await store.saveConfig(config);
  const { roundId } = (await getDoc(store.activity)).data();
  const roundRef = doc(store.rounds, roundId);
  const settingsJob = readingBackupJob(store.activity, { block: 'settings', roundId });
  assert.equal((await getDoc(settingsJob)).data().pending, true);
  const student = doc(db, path('student_points', 'student-a'));
  const input = parseActivityInput('座號,基礎分數\n01,2');
  const preview = previewActivityInput(input, config, [{ id: 'student-a', studentNumber: '01' }]);
  assert.equal(preview[0].amount, 10);
  await store.importBatch(roundId, 'batch-a', input, preview);
  const batchJob = readingBackupJob(store.activity, { block: 'events', roundId, batchId: 'batch-a' });
  const firstRequest = (await getDoc(batchJob)).data().requestedAt;
  await store.importBatch(roundId, 'batch-a', input, preview);
  assert.ok((await getDoc(batchJob)).data().requestedAt.isEqual(firstRequest));
  await finishReadingBackup(db, batchJob, firstRequest, 'network failure');
  assert.equal((await getDoc(batchJob)).data().pending, true);
  assert.equal((await getDoc(batchJob)).data().error, 'network failure');
  assert.equal((await getDoc(student)).data().points, 3);
  await store.saveConfig({ ...config, threshold: 50 });
  assert.equal((await getDoc(roundRef)).data().config.threshold, 10);
  await store.undoBatch(roundId, 'batch-a');
  await store.undoBatch(roundId, 'batch-a');
  assert.equal((await getDoc(roundRef)).data().originalPoints['student-a'], 0);
  await finishReadingBackup(db, batchJob, firstRequest, null);
  const undoJob = (await getDoc(batchJob)).data();
  assert.equal(undoJob.pending, true);
  assert.equal(undoJob.error, null);
  assert.ok(undoJob.requestedAt.valueOf() > firstRequest.valueOf());
  await finishReadingBackup(db, batchJob, undoJob.requestedAt, null);
  assert.equal((await getDoc(batchJob)).data().pending, false);
  assert.ok((await getDoc(batchJob)).data().syncedAt);
  assert.equal((await getDoc(roundRef)).data().total, 0);
  await store.importBatch(roundId, 'batch-b', input, preview);
  const ready = (await getDoc(roundRef)).data();
  assert.equal(ready.status, 'ready');
  assert.equal(rankActivityGroups(ready)[0].reward, 10);
  await store.settle(roundId, 'legacy-a', ready);
  await store.settle(roundId, 'legacy-a', ready);
  const settlementJob = readingBackupJob(store.activity, { block: 'settlements', roundId });
  const settlementRequest = (await getDoc(settlementJob)).data().requestedAt;
  assert.equal((await getDoc(student)).data().points, 13);
  await assertFails(deleteDoc(doc(db, path('point_history', `${roundId}-student-a`))));
  await updateDoc(student, { points: 12, lastUpdate: serverTimestamp() });
  await assert.rejects(store.reverseSettlement(roundId), /後續分數或兌換異動/);
  assert.equal((await getDoc(student)).data().points, 12);
  const settlement = await getDoc(doc(roundRef, 'settlements', roundId));
  await updateDoc(student, { points: 13, lastUpdate: settlement.data().createdAt });
  await store.reverseSettlement(roundId);
  await store.reverseSettlement(roundId);
  assert.ok((await getDoc(settlementJob)).data().requestedAt.valueOf() > settlementRequest.valueOf());
  assert.equal((await getDoc(student)).data().points, 3);
  const next = (await getDoc(store.activity)).data().roundId;
  assert.notEqual(next, roundId);
  assert.equal((await getDoc(roundRef)).data().originalPoints['student-a'], 2);
  assert.equal((await getDoc(doc(store.rounds, next))).data().config.threshold, 50);
  assert.equal((await getDoc(doc(store.rounds, next))).data().total, 0);
  const nextJob = readingBackupJob(store.activity, { block: 'settings', roundId: next });
  assert.equal((await getDoc(nextJob)).data().pending, true);
  await store.saveConfig({ ...config, members: {} });
  const newSettings = (await getDoc(nextJob)).data().settings;
  assert.deepEqual(newSettings.config.members, {});
  assert.deepEqual(newSettings.previousMembers, ['student-a']);
});

test('閱讀結算接受欄位順序不同的同一預覽，仍拒絕實際變更', async () => {
  const db = teacherDb('teacher-a');
  const store = activityStore(db, namespace, 'class-reorder', 'reading');
  const secondStudent = doc(db, path('student_points', 'reorder-student-2'));
  await testEnv.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, path('classes', 'class-reorder')), { teacherId: 'legacy-a', name: '回歸班' });
    await setDoc(doc(admin, path('student_points', 'reorder-student-1')), { name: '甲', studentNumber: '01', points: 3, performancePoints: 3, classId: 'class-reorder' });
    await setDoc(doc(admin, secondStudent.path), { name: '乙', studentNumber: '02', points: 4, performancePoints: 4, classId: 'class-reorder' });
  });
  const config = {
    ...newActivityConfig(), threshold: 4, groups: { a: '甲組', b: '乙組' },
    members: {
      'reorder-student-1': { groupId: 'a', weight: 1, name: '甲', seat: '01' },
      'reorder-student-2': { groupId: 'b', weight: 1, name: '乙', seat: '02' }
    }
  };
  await store.saveConfig(config);
  const { roundId } = (await getDoc(store.activity)).data();
  const roundRef = doc(store.rounds, roundId);
  const input = parseActivityInput('01,2\n02,2');
  const preview = previewActivityInput(input, config, [
    { id: 'reorder-student-1', studentNumber: '01' }, { id: 'reorder-student-2', studentNumber: '02' }
  ]);
  await store.importBatch(roundId, 'reordered-preview', input, preview);
  const round = (await getDoc(roundRef)).data();
  const reordered = {
    ...round,
    config: {
      ...round.config,
      groups: { b: '乙組', a: '甲組' },
      members: {
        'reorder-student-2': { seat: '02', name: '乙', weight: 1, groupId: 'b' },
        'reorder-student-1': { seat: '01', name: '甲', weight: 1, groupId: 'a' }
      }
    }
  };
  const changed = structuredClone(round);
  changed.config.members['reorder-student-1'].weight = 2;
  await assert.rejects(store.settle(roundId, 'legacy-a', changed), /排名或狀態已變更/);
  const changedRanking = structuredClone(round);
  changedRanking.totals.b = 1;
  await assert.rejects(store.settle(roundId, 'legacy-a', changedRanking), /排名或狀態已變更/);
  await store.settle(roundId, 'legacy-a', reordered);
  await store.settle(roundId, 'legacy-a', reordered);
  const settlement = (await getDoc(doc(roundRef, 'settlements', roundId))).data();
  assert.deepEqual(settlement.groups.map(group => [group.rank, group.reward]), [[1, 10], [1, 10]]);
  assert.equal((await getDoc(secondStudent)).data().points, 14);
  assert.equal((await getDoc(doc(db, path('student_points', 'reorder-student-1')))).data().points, 13);
  assert.deepEqual(await store.semesterPoints(), { 'reorder-student-1': 2, 'reorder-student-2': 2 });
  const next = (await getDoc(store.activity)).data().roundId;
  const nextInput = parseActivityInput('01,1');
  const nextPreview = previewActivityInput(nextInput, config, [{ id: 'reorder-student-1', studentNumber: '01' }]);
  await store.importBatch(next, 'new-round-entry', nextInput, nextPreview);
  await store.undoBatch(next, 'new-round-entry');
  await assert.rejects(store.reverseSettlement(roundId), /下一輪已登記閱讀/);
  assert.deepEqual(await store.semesterPoints(), { 'reorder-student-1': 2, 'reorder-student-2': 2 });
});

test('閱讀歷程只載入指定活動和輪次，每頁最多二十批', async () => {
  const id = 'pagination-round';
  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const batch = writeBatch(db);
    for (let i = 0; i < 23; i++) {
      batch.set(doc(db, path('classes', 'class-a', 'activities', 'reading', 'rounds', id, 'batches', String(i))), { createdAt: new Date(1000 + i) });
    }
    batch.set(doc(db, path('classes', 'class-a', 'activities', 'other', 'rounds', id, 'batches', 'other')), { createdAt: new Date() });
    await batch.commit();
  });
  const store = activityStore(teacherDb('teacher-a'), namespace, 'class-a', 'reading');
  const first = await store.history(id);
  const second = await store.history(id, first.docs[19]);
  assert.equal(first.size, 20);
  assert.deepEqual(second.docs.map(item => item.id), ['2', '1', '0']);
});

test('共同集點活動與輪次只開放班級所屬教師', async () => {
  const owner = teacherDb('teacher-a');
  for (const parts of [
    ['activities', 'reading'],
    ['activities', 'reading', 'backup_jobs', 'settings__round-a'],
    ['activities', 'reading', 'rounds', 'round-a'],
    ['activities', 'reading', 'rounds', 'round-a', 'batches', 'batch-a'],
    ['activities', 'reading', 'rounds', 'round-a', 'settlements', 'settlement-a']
  ]) {
    const location = path('classes', 'class-a', ...parts);
    await assertSucceeds(setDoc(doc(owner, location), { active: true }));
    await assertFails(getDoc(doc(studentDb('student-a'), location)));
    await assertFails(setDoc(doc(teacherDb('teacher-b'), location), { active: false }));
    await assertFails(getDoc(doc(owner, path('classes', 'class-b', ...parts))));
    await assertFails(deleteDoc(doc(owner, location)));
  }
});
after(async () => { await testEnv.cleanup(); });

test('全班原子入帳排除缺席，依實扣分復原並保留固定項目狀態', async () => {
  const db = teacherDb('teacher-a');
  const refs = classScoreRefs(db, namespace, 'class-a');
  const store = createClassScoreStore(db, namespace, 'class-a');
  const date = taiwanDateKey();
  const pupil = doc(refs.students, 'student-a');
  const absent = doc(refs.students, 'class-score-absent');
  await setDoc(absent, { name: '缺席', studentNumber: '07', gender: '', points: 4, performancePoints: 4, classId: 'class-a', joinedDate: date });
  await setDoc(refs.state, { classId: 'class-a', total: 0, multiplierTenths: 5 });
  await setDoc(doc(refs.attendance, date), { classId: 'class-a', date, absentStudentIds: [absent.id] });
  await assertFails(getDoc(doc(classScoreRefs(studentDb('student-a'), namespace, 'class-a').attendance, date)));
  await setDoc(doc(refs.templates, 'brush'), { title: '刷牙', enabled: true, scope: 'daily' });
  const operation = { date, studentIds: [pupil.id, absent.id], items: [{ itemId: 'brush', delta: 1 }] };
  await store.post({ ...operation, batchId: 'class-test-commit', kind: 'routine_commit' });
  await store.post({ ...operation, batchId: 'class-test-commit', kind: 'routine_commit' });
  await assert.rejects(store.post({ ...operation, batchId: 'class-test-duplicate', kind: 'routine_commit' }), /已入帳/);
  await store.post({ ...operation, items: [{ itemId: 'brush', delta: -10 }], batchId: 'class-test-adjust', kind: 'routine_adjust' });
  assert.equal((await getDoc(pupil)).data().points, 0);
  assert.equal((await getDoc(absent)).data().points, 4);
  await store.undo('class-test-adjust');
  await store.undo('class-test-adjust');
  assert.equal((await getDoc(pupil)).data().points, 3.5);
  assert.equal((await getDoc(doc(refs.days, date))).data().items[0].committed, true);
  await store.undo('class-test-commit');
  assert.equal((await getDoc(pupil)).data().points, 3);
  assert.equal((await getDoc(refs.state)).data().total, 0);
  assert.equal((await getDoc(doc(refs.days, date))).data().items[0].committed, false);
});

test('所屬教師可用 increment 更新自己班級學生積分', async () => {
  const db = teacherDb('teacher-a');
  await assertSucceeds(updateDoc(doc(db, path('student_points', 'student-a')), {
    points: increment(2), performancePoints: 5, lastReason: '測試', lastUpdate: new Date()
  }));
  await assertSucceeds(setDoc(doc(db, path('point_history', 'history-new')), {
    classId: 'class-a', studentId: 'student-a', teacherId: 'legacy-a',
    change: 2, reason: '測試', type: '學生加扣分', eventId: 'history-new', createdAt: serverTimestamp()
  }));
});

test('累積表現必須是數字，且新建學生須同時保存兩種分數', async () => {
  const db = teacherDb('teacher-a');
  await assertSucceeds(updateDoc(doc(db, path('student_points', 'student-a')), { performancePoints: 3 }));
  await assertFails(updateDoc(doc(db, path('student_points', 'student-a')), { performancePoints: '3' }));
  await assertFails(setDoc(doc(db, path('student_points', 'student-without-performance')), {
    name: '缺少累積表現', studentNumber: '04', gender: '', points: 0, classId: 'class-a'
  }));
  await assertSucceeds(setDoc(doc(db, path('student_points', 'student-with-performance')), {
    name: '兩種分數都有', studentNumber: '05', gender: '', points: 0, performancePoints: 0, classId: 'class-a'
  }));
});

test('異質加扣分逐筆記錄，同一學生多筆可完整復原，重試不會重複扣分', async () => {
  const db = teacherDb('teacher-a');
  const first = doc(db, path('student_points', 'student-a'));
  const second = doc(db, path('student_points', 'student-c'));
  await setDoc(second, { name: '林小新', studentNumber: '03', gender: '', points: 1, performancePoints: 10, classId: 'class-a' });
  const entries = [
    { studentId: 'student-a', change: 5, reason: '表現佳' },
    { studentId: 'student-c', change: -3, reason: '補登扣分' },
    { studentId: 'student-a', change: -2, reason: '更正' }
  ];
  const readScores = async ref => {
    const { points, performancePoints, lastReason } = (await getDoc(ref)).data();
    return [points, performancePoints, lastReason];
  };
  const eventId = 'import-test';
  const chunks = scoreBatchChunks(entries, 3);
  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks[0].map(row => row.studentId), ['student-a', 'student-a']);
  const committed = [];
  for (const chunk of chunks) committed.push(...await commitScoreChunk(db, namespace, 'class-a', 'legacy-a', eventId, '匯入加扣分', chunk));
  assert.deepEqual(await readScores(first), [6, 6, '更正']);
  assert.deepEqual(await readScores(second), [-2, 7, '補登扣分']);
  const histories = query(collection(db, path('point_history')), where('classId', '==', 'class-a'), where('eventId', '==', eventId));
  assert.deepEqual((await getDocs(histories)).docs.map(row => row.data().change).sort((a, b) => a - b), [-3, -2, 5]);
  assert.deepEqual(committed.map(({ log }) => log.change), [5, -2, -3]);
  const undo = scoreBatchChunks(committed.map(row => row.item), 3);
  await undoScoreChunk(db, namespace, 'class-a', eventId, undo[0]);
  for (const chunk of undo) await undoScoreChunk(db, namespace, 'class-a', eventId, chunk);
  assert.deepEqual(await readScores(first), [3, 3, '復原批次加扣分']);
  assert.deepEqual(await readScores(second), [1, 10, '復原批次加扣分']);
  assert.equal((await getDocs(histories)).size, 0);
  assert.ok((await getDoc(doc(db, path('point_history', 'history-a')))).exists());
});

test('同一學生超過單批上限時分批提交，跨批仍能完整復原', async () => {
  const db = teacherDb('teacher-a');
  const entries = Array.from({ length: 450 }, () => ({ studentId: 'student-a', change: 1, reason: '批次測試' }));
  const eventId = 'large-import-test';
  const chunks = scoreBatchChunks(entries, 450);
  assert.deepEqual(chunks.map(chunk => chunk.length), [449, 1]);
  const items = [];
  for (const chunk of chunks) {
    const records = await commitScoreChunk(db, namespace, 'class-a', 'legacy-a', eventId, '匯入加扣分', chunk);
    items.push(...records.map(record => record.item));
  }
  const student = doc(db, path('student_points', 'student-a'));
  assert.equal((await getDoc(student)).data().points, 453);
  for (const chunk of scoreBatchChunks(items, 450)) await undoScoreChunk(db, namespace, 'class-a', eventId, chunk);
  const result = (await getDoc(student)).data();
  assert.deepEqual([result.points, result.performancePoints], [3, 3]);
  const histories = query(collection(db, path('point_history')), where('classId', '==', 'class-a'), where('eventId', '==', eventId));
  assert.equal((await getDocs(histories)).size, 0);
});

test('教師可設定允許的自動登出時間，但不可寫入任意分鐘數', async () => {
  const db = teacherDb('teacher-a');
  await assertSucceeds(updateDoc(doc(db, path('teachers', 'teacher-a')), {
    autoLogoutMinutes: 5, updatedAt: new Date()
  }));
  await assertSucceeds(updateDoc(doc(db, path('teachers', 'teacher-a')), {
    autoLogoutMinutes: 20, updatedAt: new Date()
  }));
  await assertFails(updateDoc(doc(db, path('teachers', 'teacher-a')), {
    autoLogoutMinutes: 25
  }));
});

test('教師可設定學生性別，但不可寫入未允許的值', async () => {
  const db = teacherDb('teacher-a');
  await assertSucceeds(updateDoc(doc(db, path('student_points', 'student-a')), { gender: 'male' }));
  await assertFails(updateDoc(doc(db, path('student_points', 'student-a')), { gender: 'other' }));
  await assertFails(setDoc(doc(db, path('student_points', 'student-new')), {
    name: '新同學', studentNumber: '03', gender: 'other', points: 0, classId: 'class-a'
  }));
});

test('教師可設定班級自訂小組名稱 map，但不可寫入非 map 型別', async () => {
  const db = teacherDb('teacher-a');
  await assertSucceeds(updateDoc(doc(db, path('classes', 'class-a')), {
    groupNames: { '1': '太陽隊', '2': '月亮隊' }
  }));
  await assertFails(updateDoc(doc(db, path('classes', 'class-a')), {
    groupNames: ['太陽隊']
  }));
});

test('其他教師不可讀寫非自己班級，也不可偽造 teacherId', async () => {
  const db = teacherDb('teacher-b');
  await assertFails(getDoc(doc(db, path('student_points', 'student-a'))));
  await assertFails(updateDoc(doc(db, path('student_points', 'student-a')), { points: increment(1) }));
  await assertFails(getDoc(doc(db, path('point_history', 'history-a'))));
  await assertFails(setDoc(doc(db, path('teachers', 'teacher-b')), {
    teacherId: 'legacy-a', email: 'teacher-b@example.test', backupUrl: ''
  }));
});

test('教師兌點抽卡必須同時扣可用點數、登記歷程與保存獎卡', async () => {
  const owner = teacherDb('teacher-a');
  const student = doc(owner, path('student_points', 'student-a'));
  const draws = collection(owner, path('classes', 'class-a', 'student_draws'));
  const draw = doc(draws, 'draw-a');
  const history = doc(owner, path('point_history', 'draw-a'));
  const preset = doc(owner, path('reward_presets', 'preset-a'));
  const classRef = doc(owner, path('classes', 'class-a'));
  const group = doc(owner, path('group_points', 'class-a_1'));
  const makeCard = () => ({
    classId: 'class-a', studentId: 'student-a', presetId: 'preset-a', cost: 4,
    card: { id: 'warm_card', name: '溫馨卡片卡', desc: '老師寫的卡片', imageFile: 'warm_card.jpg', borderColor: '#F7C6CC' },
    createdAt: serverTimestamp()
  });
  const makeHistory = () => ({
    classId: 'class-a', studentId: 'student-a', teacherId: 'legacy-a', change: -4,
    reason: '兌點抽卡：溫馨卡片卡', type: '兌點抽卡', eventId: draw.id, createdAt: serverTimestamp()
  });
  const recordDraw = (write, performancePoints = 3, lastDrawId = draw.id) => {
    write.update(student, { points: -1, performancePoints, lastUpdate: serverTimestamp(), lastDrawId });
    write.set(history, makeHistory());
    write.set(draw, makeCard());
  };
  const drawBatch = (performancePoints, lastDrawId) => {
    const batch = writeBatch(owner);
    recordDraw(batch, performancePoints, lastDrawId);
    return batch.commit();
  };

  await assertFails(setDoc(preset, { label: '抽卡', value: -4, classId: 'legacy-a', drawCard: true }));
  await assertSucceeds(setDoc(preset, { label: '抽卡', value: -4, classId: 'legacy-a', isRedemption: true, drawCard: true }));
  await assertFails(setDoc(draw, makeCard()));
  await assertFails(setDoc(history, makeHistory()));
  await assertFails(drawBatch());
  await assertSucceeds(updateDoc(student, { groupId: 1 }));
  await assertSucceeds(getDoc(group));
  await assertFails(getDoc(doc(owner, path('group_points', 'class-b_1'))));
  await assertSucceeds(updateDoc(classRef, { groupPointDivisor: 2 }));
  await assertSucceeds(setDoc(group, { classId: 'class-a', groupId: 1, points: 2 }));
  await assertFails(drawBatch(2));
  await assertFails(drawBatch(3, 'other-draw'));
  const completeDraw = () => runTransaction(owner, async transaction => {
    const saved = await transaction.get(draw);
    if (saved.exists()) return saved.data().card;
    const cards = doc(owner, path('reward_cards', 'class-a'));
    await Promise.all([student, classRef, group, preset, cards].map(ref => transaction.get(ref)));
    recordDraw(transaction);
    return makeCard().card;
  });
  assert.deepEqual(await assertSucceeds(completeDraw()), makeCard().card);
  assert.deepEqual(await assertSucceeds(completeDraw()), makeCard().card);
  await assertFails(drawBatch());
  assert.equal((await getDoc(student)).data().points, -1);
  await assertSucceeds(getDocs(query(draws, where('studentId', '==', 'student-a'))));
  await assertFails(deleteDoc(history));
  await assertFails(deleteDoc(draw));
  await assertFails(getDoc(doc(teacherDb('teacher-b'), draw.path)));
  const anonymous = studentDb('student-a');
  await assertFails(getDoc(doc(anonymous, draw.path)));
  await assertFails(getDocs(collection(anonymous, draws.path)));
  await assertFails(setDoc(doc(anonymous, draw.path), makeCard()));
});

test('持有舊授權的匿名學生不可讀全班或個人私密紀錄', async () => {
  const db = studentDb('student-a');
  await assertFails(getDoc(doc(db, path('classes', 'class-a'))));
  await assertFails(getDoc(doc(db, path('student_points', 'student-a'))));
  await assertFails(getDocs(query(collection(db, path('student_points')), where('classId', '==', 'class-a'))));
  await assertFails(getDocs(query(collection(db, path('group_points')), where('classId', '==', 'class-a'))));
  await assertFails(getDoc(doc(db, path('point_history', 'history-a'))));
  await assertFails(getDoc(doc(db, path('student_lookup_credentials', 'student-a'))));
  await assertFails(getDoc(doc(teacherDb('teacher-a'), path('student_lookup_credentials', 'student-a'))));
  await assertSucceeds(getDoc(doc(teacherDb('teacher-a'), path('student_points', 'student-a'))));
  await assertFails(updateDoc(doc(db, path('student_points', 'student-a')), { points: increment(1) }));
  await assertFails(getDoc(doc(db, path('teacher_auth', 'legacy-a'))));
  await assertFails(deleteDoc(doc(db, path('student_points', 'student-a'))));
});

test('學生即使知道正確班級代碼也無法建立全班授權', async () => {
  const db = studentDb('student-new');
  await assertFails(getDocs(collection(db, path('class_codes'))));
  await assertFails(getDoc(doc(db, path('class_codes', 'SAFE2026'))));
  await assertFails(setDoc(doc(db, path('class_access', 'student-new_class-a')), {
    uid: 'student-new', classId: 'class-a', code: 'SAFE2026', createdAt: serverTimestamp()
  }));
});

test('一般帳號只能送出申請，主要管理者核准後才會成為教師', async () => {
  const applicant = teacherDb('applicant');
  await assertSucceeds(setDoc(doc(applicant, path('teacher_requests', 'applicant')), {
    uid: 'applicant', email: 'applicant@example.test', name: '申請老師', organization: '測試學校',
    status: 'pending', createdAt: serverTimestamp()
  }));
  await assertFails(setDoc(doc(applicant, path('teachers', 'applicant')), {
    teacherId: 'applicant', email: 'applicant@example.test', backupUrl: '', createdAt: serverTimestamp()
  }));

  const admin = primaryAdminDb();
  await assertSucceeds(getDocs(collection(admin, path('teacher_requests'))));
  await assertSucceeds(setDoc(doc(admin, path('teachers', 'applicant')), {
    teacherId: 'applicant', email: 'applicant@example.test', backupUrl: '', createdAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(doc(admin, path('teacher_requests', 'applicant')), {
    status: 'approved', reviewedAt: serverTimestamp(), reviewedBy: 'primary-admin'
  }));
});

test('每週零扣分獎勵：班級隔離、防重複發放、撤銷保留歷程與阻擋偽造歷程', async () => {
  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, path('student_points', 'student-c')), {
      classId: 'class-a', studentNumber: '3', name: '無扣分同學', points: 10, performancePoints: 10
    });
    await setDoc(doc(db, path('student_points', 'student-d')), {
      classId: 'class-a', studentNumber: '4', name: '有扣分同學', points: 20, performancePoints: 20
    });
  });

  const owner = teacherDb('teacher-a');
  const other = teacherDb('teacher-b');
  const anon = studentDb('student-a');
  const store = createWeeklyRewardStore(owner, namespace, 'class-a');
  const otherRefs = weeklyRewardRefs(other, namespace, 'class-a');
  const studentRefs = weeklyRewardRefs(anon, namespace, 'class-a');
  const week = weekWindowFromId('2026-12-14');
  const inWeek = Date.parse('2026-12-16T10:00:00+08:00');

  // 班級隔離：他班教師與學生皆不可讀寫
  await assertSucceeds(store.saveConfig({
    enabled: true, points: 5, mode: 'manual', effectiveFromWeek: '2026-12-14'
  }));
  await assertFails(getDoc(otherRefs.config));
  await assertFails(getDoc(studentRefs.config));
  await assertFails(setDoc(otherRefs.config, { enabled: true, points: 99 }));

  // 禁止單獨偽造每週零扣分獎勵歷程
  await assertFails(setDoc(doc(owner, path('point_history', 'weekly_zero_2026-12-14-student-c')), {
    classId: 'class-a', studentId: 'student-c', teacherId: 'legacy-a',
    change: 5, reason: '每週零扣分獎勵', groupId: null,
    type: '每週零扣分獎勵', eventId: 'weekly_zero_2026-12-14', createdAt: serverTimestamp()
  }));

  const students = [
    { id: 'student-c', classId: 'class-a', studentNumber: '3', name: '無扣分同學' },
    { id: 'student-d', classId: 'class-a', studentNumber: '4', name: '有扣分同學' }
  ];
  const histories = [
    { classId: 'class-a', studentId: 'student-d', change: -2, type: '學生加扣分', createdAt: inWeek }
  ];

  // 手動發放原子入帳
  const first = await store.issueWeekReward({
    weekWindow: week, points: 5, mode: 'manual', teacherId: 'legacy-a', students, histories
  });
  assert.equal(first.issued, true);
  assert.deepEqual(first.run.recipients.map(r => r.studentId), ['student-c']);
  assert.equal((await getDoc(doc(owner, path('student_points', 'student-c')))).data().points, 15);
  assert.equal((await getDoc(doc(owner, path('student_points', 'student-c')))).data().performancePoints, 15);
  assert.equal((await getDoc(doc(owner, path('student_points', 'student-d')))).data().points, 20);

  // 重複發放防呆（不可重覆加分）
  const second = await store.issueWeekReward({
    weekWindow: week, points: 5, mode: 'auto', teacherId: 'legacy-a', students, histories
  });
  assert.equal(second.issued, false);
  assert.equal((await getDoc(doc(owner, path('student_points', 'student-c')))).data().points, 15);

  // 禁止單獨刪除獎勵歷程（未更新為 reversed）
  await assertFails(deleteDoc(doc(owner, path('point_history', 'weekly_zero_2026-12-14-student-c'))));

  // 撤銷誤發獎勵並保留撤銷歷程
  const undone = await store.reverseWeekReward({ weekId: '2026-12-14', teacherId: 'legacy-a' });
  assert.equal(undone.reversed, true);
  assert.equal((await getDoc(doc(owner, path('student_points', 'student-c')))).data().points, 10);
  assert.equal((await getDoc(doc(owner, path('student_points', 'student-c')))).data().performancePoints, 10);
  const runAfter = (await getDoc(doc(store.refs.runs, '2026-12-14'))).data();
  assert.equal(runAfter.status, 'reversed');
  assert.equal(runAfter.recipients.length, 1);

  // 撤銷後不可再次發放同一週
  const third = await store.issueWeekReward({
    weekWindow: week, points: 5, mode: 'manual', teacherId: 'legacy-a', students, histories
  });
  assert.equal(third.issued, false);
  assert.equal((await getDoc(doc(owner, path('student_points', 'student-c')))).data().points, 10);
});

test('所屬教師可更換班級代碼與刪除班級代碼，其他教師不可', async () => {
  const owner = teacherDb('teacher-a');
  const changeBatch = writeBatch(owner);
  changeBatch.set(doc(owner, path('class_codes', 'NEWCODE1')), {
    classId: 'class-a', teacherId: 'legacy-a', createdAt: serverTimestamp()
  });
  changeBatch.update(doc(owner, path('classes', 'class-a')), { classCode: 'NEWCODE1' });
  changeBatch.delete(doc(owner, path('class_codes', 'SAFE2026')));
  await assertSucceeds(changeBatch.commit());

  const other = teacherDb('teacher-b');
  await assertFails(deleteDoc(doc(other, path('class_codes', 'NEWCODE1'))));

  const deleteBatch = writeBatch(owner);
  deleteBatch.delete(doc(owner, path('classes', 'class-a')));
  deleteBatch.delete(doc(owner, path('class_codes', 'NEWCODE1')));
  await assertSucceeds(deleteBatch.commit());
});

test('班級設定驗證 growthThresholds、groupPointDivisor 與 includeGroupPointsInIndividualTotal', async () => {
  const owner = teacherDb('teacher-a');
  await assertSucceeds(updateDoc(doc(owner, path('classes', 'class-a')), {
    growthThresholds: [120, 280, 480, 780],
    groupPointDivisor: 5,
    includeGroupPointsInIndividualTotal: false,
  }));
  await assertFails(updateDoc(doc(owner, path('classes', 'class-a')), {
    growthThresholds: [120, 280, 480],
  }));
  await assertFails(updateDoc(doc(owner, path('classes', 'class-a')), {
    groupPointDivisor: 0,
  }));
  await assertFails(updateDoc(doc(owner, path('classes', 'class-a')), {
    groupPointDivisor: 101,
  }));
  await assertFails(updateDoc(doc(owner, path('classes', 'class-a')), {
    includeGroupPointsInIndividualTotal: 'yes',
  }));
});

test('匿名學生不可讀取加扣分歷程，教師亦不可修改既有歷程', async () => {
  const student = studentDb('student-a');
  await assertFails(getDoc(doc(student, path('point_history', 'history-a'))));
  await assertFails(getDocs(collection(student, path('point_history'))));

  const owner = teacherDb('teacher-a');
  await assertFails(updateDoc(doc(owner, path('point_history', 'history-a')), { reason: '竄改紀錄' }));
});

test('group_points 權限：教師可管理，匿名學生不可讀寫', async () => {
  const owner = teacherDb('teacher-a');
  const groupRef = doc(owner, path('group_points', 'class-a_1'));
  await assertSucceeds(setDoc(groupRef, { classId: 'class-a', groupId: 1, points: 10, updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(groupRef, { points: 15, updatedAt: serverTimestamp() }));

  const student = studentDb('student-a');
  await assertFails(getDoc(doc(student, path('group_points', 'class-a_1'))));
  await assertFails(updateDoc(doc(student, path('group_points', 'class-a_1')), { points: 99 }));

  await assertSucceeds(deleteDoc(groupRef));
});

test('reward_presets 僅允許整數 value', async () => {
  const owner = teacherDb('teacher-a');
  await assertSucceeds(setDoc(doc(owner, path('reward_presets', 'preset-int')), {
    label: '熱心助人', value: 2, classId: 'legacy-a', isRedemption: false
  }));
  await assertFails(setDoc(doc(owner, path('reward_presets', 'preset-float')), {
    label: '小數測試', value: 1.5, classId: 'legacy-a', isRedemption: false
  }));
});

test('reward_cards 與 card_image_library 權限正確', async () => {
  const owner = teacherDb('teacher-a');
  await assertSucceeds(setDoc(doc(owner, path('reward_cards', 'class-a')), {
    classId: 'class-a',
    cards: [{ id: 'class_applause', name: '全班讚賞卡', weight: 1 }],
  }));
  await assertSucceeds(getDoc(doc(owner, path('reward_cards', 'class-a'))));

  const student = studentDb('student-a');
  await assertFails(getDoc(doc(student, path('reward_cards', 'class-a'))));
  await assertFails(getDocs(collection(student, path('reward_cards'))));
  await assertFails(setDoc(doc(student, path('reward_cards', 'class-a')), {
    classId: 'class-a',
    cards: [{ id: 'hack', name: '偽造卡', weight: 1 }],
  }));

  const admin = primaryAdminDb();
  await assertSucceeds(setDoc(doc(admin, path('card_image_library', 'github')), {
    images: [{ id: 'custom.png', file: 'custom.png', name: '自訂圖' }],
    updatedAt: serverTimestamp(),
  }));
  await assertSucceeds(getDoc(doc(owner, path('card_image_library', 'github'))));
  await assertFails(setDoc(doc(owner, path('card_image_library', 'github')), {
    images: [],
    updatedAt: serverTimestamp(),
  }));
});

test('主要管理者可駁回申請，但不可重複更新已審核申請', async () => {
  const applicant = teacherDb('applicant-2');
  const reqRef = doc(applicant, path('teacher_requests', 'applicant-2'));
  await assertSucceeds(setDoc(reqRef, {
    uid: 'applicant-2', email: 'applicant-2@example.test', name: '申請老師2', organization: '測試學校',
    status: 'pending', createdAt: serverTimestamp()
  }));

  const admin = primaryAdminDb();
  const adminReqRef = doc(admin, path('teacher_requests', 'applicant-2'));
  await assertSucceeds(updateDoc(adminReqRef, {
    status: 'rejected', reviewedAt: serverTimestamp(), reviewedBy: 'primary-admin'
  }));
  await assertFails(updateDoc(adminReqRef, {
    status: 'approved', reviewedAt: serverTimestamp(), reviewedBy: 'primary-admin'
  }));
});
