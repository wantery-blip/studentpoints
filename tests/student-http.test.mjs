import assert from 'node:assert/strict';
import test from 'node:test';
import { createLookupServer } from '../server/http.mjs';
import { studentApi } from '../server/student-api.mjs';
import { createStudentLookup, newLookupCode, studentSessions } from '../server/student-access.mjs';

test('HTTP issue, login and change invalidate the old code and session', async t => {
  let credential;
  const store = {
    async issueCredential(uid, classId, id, data) {
      assert.deepEqual([uid, classId, id], ['teacher', 'room', 'one']);
      credential = { ...data, classId };
    },
    async changeCredential(session, data) { credential = { ...data, classId: session.classId }; },
    async limitLogin() {},
    async findStudent(classCode, seat) { return classCode === 'ROOM' && seat === '1' ? { classId: 'room', id: 'one' } : null; },
    async credential() { return credential; },
    async standings() { return [{ studentId: 'one', rank: 1, name: '甲', performanceTotal: 25 }]; },
    async growthSettings() { return { growthThresholds: [] }; },
    async showRewardGuide() { return true; },
    async rewardGuide(classId) { return { cards: [{ name: classId }] }; },
    async records({ classId, studentId }) { return { classId, studentId, points: [], draws: [] }; }
  };
  const lookup = createStudentLookup({ store, sessions: studentSessions('s'.repeat(32)) });
  const api = studentApi({ store, lookup, verifyTeacherToken: token => {
    if (token !== 'teacher-token') throw new Error();
    return 'teacher';
  } });
  const origin = 'http://localhost:5173';
  const server = createLookupServer({ api, allowedOrigins: new Set([origin]) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const call = (action, body, token, requestOrigin = origin) => fetch(`http://127.0.0.1:${server.address().port}/student/${action}`, {
    method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  });
  const target = { classId: 'room', studentId: 'one' };
  assert.equal((await call('issue', target)).status, 401);
  assert.equal((await call('issue', target, 'teacher-token', 'https://elsewhere.invalid')).status, 403);
  const { code } = await (await call('issue', target, 'teacher-token')).json();
  const login = { classCode: 'ROOM', seat: '1', code };
  const { token } = await (await call('login', login)).json();
  assert.equal((await call('rewards', target)).status, 401);
  assert.deepEqual(await (await call('rewards', { classId: 'other' }, token)).json(), { cards: [{ name: 'room' }] });
  assert.equal((await call('records', target)).status, 401);
  assert.deepEqual(await (await call('records', { classId: 'other', studentId: 'two' }, token)).json(),
    { classId: 'room', studentId: 'one', points: [], draws: [] });
  const newCode = newLookupCode();
  assert.equal((await call('change', { currentCode: code, newCode }, token)).status, 200);
  assert.equal((await call('standing', {}, token)).status, 401);
  assert.equal((await call('records', {}, token)).status, 401);
  assert.equal((await call('rewards', {}, token)).status, 401);
  assert.equal((await call('login', login)).status, 401);
  assert.equal((await call('login', { ...login, code: newCode })).status, 200);
});
