import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, increment, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { commitScoreChunk, scoreBatchChunks, undoScoreChunk } from '../src/scoreBatches.ts';
import { classScoreRefs, createClassScoreStore } from '../src/classScoreStore.ts';
import { taiwanDateKey } from '../src/classScoreMath.ts';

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
