import { createHash } from 'node:crypto';
import { AccessError, classStandings } from './student-access.mjs';

export function firebaseStore(db, namespace) {
  const data = db.doc(`artifacts/${namespace}/public/data`);
  const inClass = (collection, classId) => data.collection(collection).where('classId', '==', classId);
  const credentialRef = id => data.collection('student_lookup_credentials').doc(id);
  return {
    data,
    credentialRef,
    async credential(id) { return (await credentialRef(id).get()).data(); },
    async findStudent(code, seat) {
      const index = (await data.collection('class_codes').doc(code).get()).data();
      if (!index?.classId) return null;
      const [classDoc, roster] = await Promise.all([
        data.collection('classes').doc(index.classId).get(),
        inClass('student_points', index.classId).get()
      ]);
      if (classDoc.data()?.classCode !== code) return null;
      const matches = roster.docs.filter(row => String(row.data().studentNumber ?? '').trim() === seat);
      return matches.length === 1 ? { id: matches[0].id, classId: index.classId } : null;
    },
    async standings(classId) {
      return db.runTransaction(async tx => {
        const [room, students, groups] = await tx.getAll(data.collection('classes').doc(classId))
          .then(async ([classDoc]) => [
            classDoc,
            await tx.get(inClass('student_points', classId)),
            await tx.get(inClass('group_points', classId))
          ]);
        if (!room.exists) return [];
        return classStandings(room.data(), students.docs.map(row => ({ ...row.data(), id: row.id })), groups.docs.map(row => row.data()));
      }, { readOnly: true });
    },
    async limitLogin(code, seat) {
      const now = Date.now();
      const key = createHash('sha256').update(JSON.stringify([code, seat])).digest('hex');
      const ref = data.collection('student_lookup_attempts').doc(key);
      await db.runTransaction(async tx => {
        const previous = (await tx.get(ref)).data();
        const current = previous?.until > now ? previous : { count: 0, until: now + 60_000 };
        if (current.count >= 8) throw new AccessError(429, '嘗試次數過多，請一分鐘後再試。');
        tx.set(ref, { count: current.count + 1, until: current.until });
      });
    }
  };
}
