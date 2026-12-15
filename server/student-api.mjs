import { AccessError, invalidLogin, lookupDigest, newLookupCode, validLookupCode, verifyLookupCode } from './student-access.mjs';

const invalidInput = () => new AccessError(400, '請檢查輸入資料。');

export function studentApi({ store, lookup, verifyTeacherToken }) {
  const routes = {
    login: (body) => lookup.login(body),
    standing: (_body, token) => lookup.standing(token),
    records: async (_body, token) => store.records(await lookup.authenticatedStudent(token)),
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
