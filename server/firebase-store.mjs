import { AccessError, classStandings, invalidLogin } from './student-access.mjs';

export function firebaseStore(db, namespace) {
  const data = db.doc(`artifacts/${namespace}/public/data`);
  const inClass = (collection, classId) => data.collection(collection).where('classId', '==', classId);
  const credentialRef = id => data.collection('student_lookup_credentials').doc(id);
  function readStandings(classId, expectedCode) {
    return db.runTransaction(async tx => {
      const room = (await tx.get(data.collection('classes').doc(classId))).data();
      if (!room || (expectedCode && room.classCode !== expectedCode)) return null;
      const students = await tx.get(inClass('student_points', classId));
      const groups = await tx.get(inClass('group_points', classId));
      return {
        rows: classStandings(room, students.docs.map(row => ({ ...row.data(), id: row.id })), groups.docs.map(row => row.data())),
        growthThresholds: room.growthThresholds
      };
    }, { readOnly: true });
  }
  return {
    data,
    async readingStanding(classId, studentId) {
      return db.runTransaction(async tx => {
        const classRef = data.collection('classes').doc(classId);
        const activityRef = classRef.collection('activities').doc('reading');
        const student = (await tx.get(data.collection('student_points').doc(studentId))).data();
        if (student?.classId !== classId) return null;
        const activity = (await tx.get(activityRef)).data();
        if (!activity?.roundId) return null;
        const roundRef = activityRef.collection('rounds').doc(activity.roundId);
        const round = (await tx.get(roundRef)).data();
        if (!round) return null;
        const member = round.config.members[studentId];
        const groupId = member && Object.hasOwn(round.config.groups, member.groupId) ? member.groupId : '';
        let points = round.originalPoints;
        if (!points) {
          points = {};
          for (const batch of (await tx.get(roundRef.collection('batches'))).docs) {
            const { events, reverted } = batch.data();
            if (reverted) continue;
            for (const row of events) points[row.studentId] = Math.round(((points[row.studentId] ?? 0) + row.base) * 10) / 10;
          }
        }
        const groups = Object.entries(round.config.groups).map(([id, name]) => ({
          name, total: round.totals[id] ?? 0, own: id === groupId
        }));
        const classTotal = groups.reduce((total, group) => total + Math.round(group.total * 10), 0) / 10;
        const result = { round: round.number, points: points[studentId] ?? 0, classTotal, groups,
          threshold: round.config.threshold,
          groupName: groupId ? round.config.groups[groupId] ?? '' : '', groupTotal: groupId ? round.totals[groupId] ?? 0 : 0 };
        const visibility = activity.studentDetails ?? 'points';
        if (groupId && ['points', 'weights'].includes(visibility)) {
          const group = Object.entries(round.config.members).filter(([, item]) => item.groupId === groupId);
          const current = await tx.getAll(...group.map(([id]) => data.collection('student_points').doc(id)));
          result.members = group.flatMap(([id, item], index) => current[index].data()?.classId === classId
            ? [{ seat: item.seat, points: points[id] ?? 0, self: id === studentId,
              ...(visibility === 'weights' ? { weight: item.weight } : {}) }]
            : []).sort((a, b) => a.seat.localeCompare(b.seat, 'zh-TW', { numeric: true }));
        }
        return result;
      }, { readOnly: true });
    },
    classroomStandings: readStandings,
    async growthSettings(classId) {
      const room = (await data.collection('classes').doc(classId).get()).data();
      const thresholds = room?.growthThresholds;
      return { growthThresholds: Array.isArray(thresholds) ? thresholds.filter(Number.isSafeInteger).slice(0, 4) : [] };
    },
    async showRewardGuide(classId) {
      const settings = (await data.collection('reward_cards').doc(classId).get()).data();
      return settings?.showRewardGuide !== false;
    },
    async rewardGuide(classId) {
      const settings = (await data.collection('reward_cards').doc(classId).get()).data();
      if (!Array.isArray(settings?.cards) || !settings.cards.length) return { cards: null };
      const imageKeyPattern = /^[a-z0-9][a-z0-9_-]{0,80}$/i;
      const imageFilePattern = /^[a-z0-9][a-z0-9._-]{0,80}\.(jpg|jpeg|png|webp)$/i;
      const cards = settings.cards.slice(0, 40).filter(card => card && card.enabled !== false).map(card => ({
        name: typeof card.name === 'string' ? card.name : '獎勵卡',
        desc: typeof card.desc === 'string' ? card.desc : typeof card.description === 'string' ? card.description : '',
        imageKey: imageKeyPattern.test(card.imageKey || card.id || '') ? card.imageKey || card.id : 'class_applause',
        imageFile: imageFilePattern.test(card.imageFile || '') ? card.imageFile : ''
      }));
      return { cards };
    },
    credentialRef,
    async credential(id) { return (await credentialRef(id).get()).data(); },
    async authorizeClass(uid, classId) {
      const [teacher, room] = await db.getAll(data.collection('teachers').doc(uid), data.collection('classes').doc(classId));
      if (!teacher.exists || !room.exists || teacher.data().teacherId !== room.data().teacherId) {
        throw new AccessError(403, '沒有此班級的發碼權限。');
      }
    },
    async issueBatch(uid, classId, rows, mode) {
      return db.runTransaction(async tx => {
        const [teacher, room, ...snapshots] = await tx.getAll(
          data.collection('teachers').doc(uid), data.collection('classes').doc(classId),
          ...rows.flatMap(row => [data.collection('student_points').doc(row.id), credentialRef(row.id)])
        );
        if (!teacher.exists || !room.exists || teacher.data().teacherId !== room.data().teacherId) {
          throw new AccessError(403, '沒有此班級的發碼權限。');
        }
        const issued = [];
        const skipped = [];
        for (let i = 0; i < rows.length; i++) {
          const student = snapshots[i * 2].data();
          const previous = snapshots[i * 2 + 1];
          const row = rows[i];
          if (student?.classId !== classId || String(student.studentNumber ?? '') !== row.studentNumber ||
            student.name !== row.name || !row.studentNumber) {
            throw new AccessError(409, '名單已變更或資料不符，請重新核對後發碼。');
          }
          if (mode === 'generate' && previous.exists) { skipped.push(row.id); continue; }
          tx.set(credentialRef(row.id), { ...row.credential, classId });
          issued.push({ id: row.id, studentNumber: student.studentNumber, name: student.name, code: row.code });
        }
        return { issued, skipped, classCode: room.data().classCode || '' };
      });
    },
    async records({ classId, studentId, version }) {
      return db.runTransaction(async tx => {
        const [credential, student] = await tx.getAll(credentialRef(studentId), data.collection('student_points').doc(studentId));
        if (credential.data()?.version !== version || credential.data()?.classId !== classId ||
          student.data()?.classId !== classId) throw invalidLogin();
        const points = await tx.get(inClass('point_history', classId).where('studentId', '==', studentId));
        const draws = await tx.get(data.collection('classes').doc(classId).collection('student_draws').where('studentId', '==', studentId));
        const descending = (a, b) => (b.data().createdAt?.toMillis() ?? 0) - (a.data().createdAt?.toMillis() ?? 0);
        return {
          points: points.docs.sort(descending).map(doc => {
            const { change, reason, type, createdAt } = doc.data();
            return { id: doc.id, change, reason, type, time: createdAt?.toMillis() ?? null };
          }),
          draws: draws.docs.sort(descending).map(doc => {
            const { card, cost, createdAt } = doc.data();
            const { id, name, desc, imageFile, borderColor } = card;
            return { id: doc.id, card: { id, name, desc, imageFile, borderColor }, cost, time: createdAt?.toMillis() ?? null };
          })
        };
      }, { readOnly: true });
    },
    async issueCredential(uid, classId, studentId, credential) {
      await db.runTransaction(async tx => {
        const [teacher, room, student] = await tx.getAll(
          data.collection('teachers').doc(uid),
          data.collection('classes').doc(classId),
          data.collection('student_points').doc(studentId)
        );
        if (!teacher.exists || !room.exists || teacher.data().teacherId !== room.data().teacherId ||
          student.data()?.classId !== classId) throw new AccessError(403, '無法替這位學生設定查詢碼。');
        tx.set(credentialRef(studentId), { ...credential, classId });
      });
    },
    async changeCredential(session, credential) {
      const ref = credentialRef(session.studentId);
      await db.runTransaction(async tx => {
        const current = (await tx.get(ref)).data();
        if (current?.version !== session.version || current.classId !== session.classId) throw invalidLogin();
        tx.set(ref, { ...credential, classId: session.classId });
      });
    },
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
      return (await readStandings(classId))?.rows ?? [];
    },
    async limitLogin(studentId) {
      const now = Date.now();
      const ref = data.collection('student_lookup_attempts').doc(studentId);
      await db.runTransaction(async tx => {
        const previous = (await tx.get(ref)).data();
        const current = previous?.until > now ? previous : { count: 0, until: now + 60_000 };
        if (current.count >= 8) throw new AccessError(429, '嘗試次數過多，請一分鐘後再試。');
        tx.set(ref, { count: current.count + 1, until: current.until });
      });
    }
  };
}
