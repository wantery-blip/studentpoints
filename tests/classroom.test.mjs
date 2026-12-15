import assert from 'node:assert/strict';
import test from 'node:test';
import { createClassroomServer } from '../server/classroom.mjs';

test('classroom serves only ranks and points and refreshes them from the store', async t => {
  let performanceTotal = 42;
  const server = createClassroomServer(async () => [{ rank: 1, performanceTotal, studentId: 'one', name: '私密姓名' }]);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.match(await (await fetch(base)).text(), /班級排行榜/);
  const first = await fetch(base + '/rankings');
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await first.json(), [{ rank: 1, points: 42 }]);
  performanceTotal = 45;
  assert.deepEqual(await (await fetch(base + '/rankings')).json(), [{ rank: 1, points: 45 }]);
  assert.equal((await fetch(base + '/rankings', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(base + '/student/standing')).status, 404);
});
