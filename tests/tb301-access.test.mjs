import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { createTb301Lookup } from '../server/tb301-access.mjs';
import { studentApi } from '../server/student-api.mjs';

test('classroom authorization restricts the data and class regardless of the request body', async () => {
  const token = randomBytes(32).toString('hex');
  const tokenDigest = createHash('sha256').update(token).digest('hex');
  let reads = 0;
  const store = {
    async classroomStandings(id, code) {
      reads++;
      assert.equal(id, 'room-tb301');
      assert.equal(code, 'TB301');
      return {
        growthThresholds: [40, 120, 240, 440],
        rows: [{
          studentId: 'private-id', studentNumber: 2, name: '林小安',
          availablePoints: 20, performanceTotal: 40, rank: 1
        }]
      };
    }
  };
  const classroomLookup = createTb301Lookup({ classId: 'room-tb301', tokenDigest, store });
  const api = studentApi({ store, lookup: {}, classroomLookup });
  await assert.rejects(api('classroom', {}, undefined), { status: 401 });
  await assert.rejects(api('classroom', {}, 'a'.repeat(64)), { status: 401 });
  assert.equal(reads, 0);
  assert.deepEqual(await api('classroom', { classId: 'other-class' }, token), {
    students: [{ seat: '2', name: '林○安', availablePoints: 20, performanceTotal: 40, rank: 1, stage: 5 }]
  });
  const disabled = createTb301Lookup({ classId: 'room-tb301', store });
  await assert.rejects(disabled(token), { status: 503 });
  assert.equal(reads, 1);
});
