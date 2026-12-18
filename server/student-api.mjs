import { AccessError, invalidLogin, lookupDigest, newLookupCode, validLookupCode, verifyLookupCode } from './student-access.mjs';

const invalidInput = () => new AccessError(400, '請檢查輸入資料。');

export function studentApi({ store, lookup, verifyTeacherToken, classroomLookup }) {
  const routes = {
    login: (body) => lookup.login(body),
    standing: (_body, token) => lookup.standing(token),
    records: async (_body, token) => store.records(await lookup.authenticatedStudent(token)),
    rewards: async (_body, token) => store.rewardGuide((await lookup.authenticatedStudent(token)).classId),
    classroom: (_body, token) => {
      if (!classroomLookup) throw new AccessError(503, '教室查分尚未啟用。');
      return classroomLookup(token);
    },
    async bulk({ classId, students, mode }, token) {
      if (typeof classId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(classId) ||
        !['generate', 'reset'].includes(mode) || !Array.isArray(students) || !students.length || students.length > 100) throw invalidInput();
      const seen = new Set();
      for (const row of students) {
        if (!row || typeof row.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(row.id) ||
          seen.has(row.id) || (row.code !== undefined && !validLookupCode(row.code))) throw invalidInput();
        seen.add(row.id);
      }
      let uid;
      try { uid = await verifyTeacherToken(token); }
      catch { throw new AccessError(401, '請重新登入教師帳號。'); }
      await store.authorizeClass(uid, classId);
      const prepared = [];
      for (const row of students) {
        const code = row.code ?? newLookupCode();
        prepared.push({ ...row, code, credential: await lookupDigest(code) });
      }
      return store.issueBatch(uid, classId, prepared, mode);
    },
    async issue({ classId, studentId }, token) {
      if (![classId, studentId].every(value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value))) throw invalidInput();
      let uid;
      try {
        uid = await verifyTeacherToken(token);
      } catch {
        throw new AccessError(401, '請重新登入教師帳號。');
      }
      const code = newLookupCode();
      await store.issueCredential(uid, classId, studentId, await lookupDigest(code));
      return { code };
    },
    async change({ currentCode, newCode }, token) {
      const session = await lookup.authenticatedStudent(token);
      if (!validLookupCode(newCode) || newCode === currentCode) throw invalidInput();
      const current = await store.credential(session.studentId);
      if (current?.version !== session.version || !await verifyLookupCode(currentCode, current)) throw invalidLogin();
      await store.changeCredential(session, await lookupDigest(newCode));
      return {};
    }
  };
  return async (action, body, token) => {
    if (!Object.hasOwn(routes, action)) throw new AccessError(404, '找不到查詢功能。');
    return routes[action](body, token);
  };
}
