import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const sessionLifetime = 30 * 60 * 1000;

export class AccessError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const invalidLogin = () => new AccessError(401, '班級、座號或專屬查詢碼有誤。');

export function normalizeLogin(classCode, seat) {
  const code = typeof classCode === 'string' ? classCode.trim().toUpperCase() : '';
  const number = typeof seat === 'string' ? seat.trim() : '';
  if (!/^[A-Z0-9_-]{4,32}$/.test(code) || !number || number.length > 32) throw invalidLogin();
  return { code, number };
}

export function newLookupCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export function validLookupCode(code) {
  return typeof code === 'string' && /^[A-Za-z0-9_-]{5,64}$/.test(code);
}

export async function lookupDigest(code, salt = randomBytes(16).toString('hex')) {
  const digest = await derive(code, salt, 32);
  return { salt, digest: digest.toString('hex'), version: randomBytes(16).toString('hex') };
}

export async function verifyLookupCode(code, credential) {
  if (!validLookupCode(code) || !credential || !/^[0-9a-f]{64}$/.test(credential.digest)) return false;
  const digest = await derive(code, credential.salt, 32);
  return timingSafeEqual(digest, Buffer.from(credential.digest, 'hex'));
}

export function studentSessions(secret, now = Date.now) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
    throw new Error('STUDENT_SESSION_SECRET must contain at least 32 bytes.');
  }
  const mac = value => createHmac('sha256', secret).update(value).digest();
  return {
    issue(classId, studentId, version) {
      const data = Buffer.from(JSON.stringify({ classId, studentId, version, expires: now() + sessionLifetime })).toString('base64url');
      return `${data}.${mac(data).toString('base64url')}`;
    },
    read(token) {
      const [data, signature] = typeof token === 'string' && token.length <= 2048 ? token.split('.') : [];
      if (!data || !signature || token !== `${data}.${signature}`) throw invalidLogin();
      const actual = Buffer.from(signature, 'base64url');
      const expected = mac(data);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalidLogin();
      let session;
      try {
        session = JSON.parse(Buffer.from(data, 'base64url').toString());
      } catch {
        throw invalidLogin();
      }
      if (!session?.classId || !session.studentId || !session.version || !(session.expires > now())) throw invalidLogin();
      return session;
    }
  };
}

export function classStandings(classData, students, groups) {
  const groupPoints = new Map(groups.map(group => [String(group.groupId), Number(group.points) || 0]));
  const ranked = students.map(student => {
    const contribution = classData.includeGroupPointsInIndividualTotal === false || student.groupId == null
      ? 0 : (groupPoints.get(String(student.groupId)) ?? 0) / (Number(classData.groupPointDivisor) || 1);
    const base = Number(student.points);
    const points = Number.isFinite(base) ? base : 0;
    const performance = typeof student.performancePoints === 'number' ? student.performancePoints : points;
    return {
      studentId: student.id,
      studentNumber: student.studentNumber,
      name: student.name,
      availablePoints: points + contribution,
      performanceTotal: performance + contribution
    };
  }).sort((a, b) => b.performanceTotal - a.performanceTotal);
  let rank = 0;
  return ranked.map((row, index) => {
    if (index === 0 || ranked[index - 1].performanceTotal !== row.performanceTotal) rank = index + 1;
    return { ...row, rank };
  });
}

export function createStudentLookup({ store, sessions }) {
  async function authenticatedStudent(token) {
    const session = sessions.read(token);
    const current = await store.credential(session.studentId);
    if (current?.classId !== session.classId || current.version !== session.version) throw invalidLogin();
    return session;
  }

  async function personalStanding(session) {
    const standings = await store.standings(session.classId);
    const row = standings.find(student => student.studentId === session.studentId);
    if (!row) throw invalidLogin();
    const { name, studentNumber, availablePoints, performanceTotal, rank } = row;
    const topFive = standings.slice(0, 5).map(({ rank, performanceTotal }) => ({ rank, points: performanceTotal }));
    const [{ growthThresholds }, showRewardGuide, reading] = await Promise.all([
      store.growthSettings(session.classId),
      store.showRewardGuide(session.classId),
      store.readingStanding?.(session.classId, session.studentId)
    ]);
    return { name, studentNumber, availablePoints, performanceTotal, rank, topFive, growthThresholds, showRewardGuide,
      ...(reading ? { reading } : {}) };
  }

  return {
    authenticatedStudent,
    async login({ classCode, seat, code }) {
      const { code: normalizedClass, number } = normalizeLogin(classCode, seat);
      if (!validLookupCode(code)) throw invalidLogin();
      const student = await store.findStudent(normalizedClass, number);
      if (!student) throw invalidLogin();
      await store.limitLogin(student.id);
      const credential = await store.credential(student.id);
      if (credential?.classId !== student.classId || !await verifyLookupCode(code, credential)) throw invalidLogin();
      const standing = await personalStanding({ classId: student.classId, studentId: student.id });
      return { token: sessions.issue(student.classId, student.id, credential.version), standing };
    },
    async standing(token) {
      return personalStanding(await authenticatedStudent(token));
    }
  };
}
