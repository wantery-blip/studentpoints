import { collection, doc, getDocs, getDocsFromServer, getDocFromServer, limit, orderBy, query, runTransaction, serverTimestamp, startAfter, where, type Firestore, type QueryDocumentSnapshot } from 'firebase/firestore';
import { matchesActivitySettlementPreview, newActivityRound, previewActivityInput, rankActivityGroups, type ActivityConfig, type ActivityRound, type ActivityInput } from './activityModel.ts';
import { addScore } from './classScoreMath.ts';
import { scoreBalanceAfter } from './scoreBatches.ts';
import { queueReadingBackup, readingBackupJob, type BackupJob, type BackupTarget } from './readingBackup.ts';

export function readingSemesterStart(now = Date.now()) {
  const date = new Date(now + 8 * 3600 * 1000);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  return Date.UTC(month === 0 ? year - 1 : year, month === 0 || month >= 7 ? 7 : 1, 1) - 8 * 3600 * 1000;
}

export type SemesterRanking = { start: number; points: Record<string, number> };

export function activityStore(db: Firestore, namespace: string, classId: string, activityId: string) {
  const activity = doc(db, 'artifacts', namespace, 'public', 'data', 'classes', classId, 'activities', activityId);
  const rounds = collection(activity, 'rounds');
  const scoreDocs = collection(db, 'artifacts', namespace, 'public', 'data', 'student_points');
  const pointHistory = collection(db, 'artifacts', namespace, 'public', 'data', 'point_history');
  async function current(tx: Parameters<Parameters<typeof runTransaction>[1]>[0], roundId: string) {
    const active = await tx.get(activity);
    if (active.data()?.roundId !== roundId) throw new Error('目前輪次已變更，請重新操作。');
    const snapshot = await tx.get(doc(rounds, roundId));
    if (!snapshot.exists()) throw new Error('找不到目前輪次。');
    return snapshot;
  }
  type Tx = Parameters<Parameters<typeof runTransaction>[1]>[0];
  async function prepareNext(tx: Tx, roundId: string, config: ActivityConfig) {
    const members = await Promise.all(Object.keys(config.members).map(id => tx.get(doc(scoreDocs, id))));
    const currentMembers = Object.fromEntries(members.flatMap(student => {
      const data = student.data();
      return data?.classId === classId
        ? [[student.id, { ...config.members[student.id], name: data.name, seat: String(data.studentNumber ?? '') }]]
        : [];
    }));
    const stagedTarget = { block: 'settings', roundId: `${roundId}-next` } as const;
    const stagedRef = readingBackupJob(activity, stagedTarget);
    const staged = (await tx.get(stagedRef)).data() as BackupJob | undefined;
    return { config: { ...config, members: currentMembers }, stagedTarget, stagedRef, staged };
  }
  function openNext(tx: Tx, roundId: string, number: number, next: Awaited<ReturnType<typeof prepareNext>>) {
    const ref = doc(rounds);
    const { config, staged, stagedRef, stagedTarget } = next;
    tx.set(ref, { ...newActivityRound(number, config), createdAt: serverTimestamp() });
    tx.update(activity, { roundId: ref.id, previousRoundId: roundId, nextConfig: config });
    const target = { block: 'settings', roundId: ref.id } as const;
    queueReadingBackup(tx, readingBackupJob(activity, target), target, { config, number });
    if (staged?.settings) {
      queueReadingBackup(tx, stagedRef, stagedTarget, { number, config: { ...config, members: {} },
        previousMembers: Array.from(new Set([
          ...Object.keys(staged.settings.config.members), ...(staged.settings.previousMembers ?? [])
        ])) });
    }
  }
  async function originalPoints(snapshot: QueryDocumentSnapshot | Awaited<ReturnType<typeof getDocFromServer>>) {
    const round = snapshot.data() as ActivityRound;
    if (round.originalPoints) return round.originalPoints;
    const batches = await getDocsFromServer(collection(snapshot.ref, 'batches'));
    const points: Record<string, number> = {};
    for (const batch of batches.docs) {
      const { events, reverted } = batch.data();
      if (reverted) continue;
      for (const row of events) points[row.studentId] = addScore(points[row.studentId] ?? 0, row.base);
    }
    return points;
  }
  async function semesterPoints(start = readingSemesterStart()) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const active = (await getDocFromServer(activity)).data();
      if (!active) return {};
      if (active.semesterRanking?.start === start) return active.semesterRanking.points as Record<string, number>;
      const currentRound = doc(rounds, active.roundId);
      const before = (await getDocFromServer(currentRound)).data();
      if (!before) throw new Error('找不到目前輪次。');
      const roundDocs = await getDocsFromServer(rounds);
      const points: Record<string, number> = {};
      for (const round of roundDocs.docs) {
        const batches = await getDocsFromServer(query(collection(round.ref, 'batches'), where('createdAt', '>=', new Date(start))));
        for (const batch of batches.docs) {
          const { events, reverted } = batch.data();
          if (reverted) continue;
          for (const row of events) points[row.studentId] = addScore(points[row.studentId] ?? 0, row.base);
        }
      }
      const saved = await runTransaction(db, async tx => {
        const latest = (await tx.get(activity)).data();
        if (latest?.semesterRanking?.start === start) return latest.semesterRanking.points as Record<string, number>;
        if (latest?.roundId !== active.roundId) return null;
        const after = (await tx.get(currentRound)).data();
        if (!after || after.batchCount !== before.batchCount || after.total !== before.total || after.status !== before.status) return null;
        tx.update(activity, { semesterRanking: { start, points } });
        return points;
      });
      if (saved) return saved;
    }
    throw new Error('閱讀資料持續更新，請稍後重試。');
  }
  async function updateSemester(tx: Tx, start: number, events: { studentId: string; base: number }[], direction: number) {
    const ranking = (await tx.get(activity)).data()?.semesterRanking as SemesterRanking | undefined;
    if (ranking?.start !== start) throw new Error('學期資料已變更，請重新操作。');
    const points = { ...ranking.points };
    for (const row of events) {
      const score = addScore(points[row.studentId] ?? 0, direction * row.base);
      if (score) points[row.studentId] = score;
      else delete points[row.studentId];
    }
    tx.update(activity, { semesterRanking: { start, points } });
  }
  return {
    activity, rounds, originalPoints, semesterPoints,
    requestBackup(target: BackupTarget) {
      return runTransaction(db, async tx => {
        const ref = readingBackupJob(activity, target);
        const prior = (await tx.get(ref)).data() as BackupJob | undefined;
        if (prior?.pending) return;
        const roundRef = doc(rounds, target.roundId);
        const round = (await tx.get(roundRef)).data() as ActivityRound | undefined;
        if (!round) throw new Error('找不到要備份的輪次。');
        if (target.block === 'settings') {
          queueReadingBackup(tx, ref, target, { config: round.config, number: round.number,
            ...(prior?.settings?.previousMembers ? { previousMembers: prior.settings.previousMembers } : {}) });
        } else {
          const details = target.block === 'events' ? doc(roundRef, 'batches', target.batchId!) : doc(roundRef, 'settlements', target.roundId);
          if (!(await tx.get(details)).exists()) throw new Error('找不到要備份的閱讀資料。');
          queueReadingBackup(tx, ref, target);
        }
      });
    },
    async importBatch(roundId: string, batchId: string, input: ActivityInput[], expected: ReturnType<typeof previewActivityInput>) {
      const start = readingSemesterStart();
      await semesterPoints(start);
      const initial = await getDocFromServer(doc(rounds, roundId));
      const baseline = initial.exists() ? await originalPoints(initial) : {};
      return runTransaction(db, async tx => {
        const snapshot = await current(tx, roundId);
        const ref = doc(snapshot.ref, 'batches', batchId);
        if ((await tx.get(ref)).exists()) return;
        const round = snapshot.data() as ActivityRound;
        if (!round.originalPoints && round.batchCount !== initial.data()?.batchCount) throw new Error('本輪資料已更新，請再試一次。');
        if (round.status !== 'open') throw new Error('本輪已鎖定，無法匯入。');
        const roster = await Promise.all(expected.map(row => tx.get(doc(db, 'artifacts', namespace, 'public', 'data', 'student_points', row.studentId))));
        if (roster.some(student => student.data()?.classId !== classId)) throw new Error('名單已變更，請重新預覽。');
        const actual = previewActivityInput(input, round.config, roster.map(student => ({ id: student.id, studentNumber: student.data().studentNumber })));
        if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('分組或權重已變更，請重新預覽。');
        const totals = { ...round.totals };
        let total = round.total;
        for (const row of actual) { totals[row.groupId] = addScore(totals[row.groupId] ?? 0, row.amount); total = addScore(total, row.amount); }
        const points = { ...(round.originalPoints ?? baseline) };
        for (const row of actual) points[row.studentId] = addScore(points[row.studentId] ?? 0, row.base);
        await updateSemester(tx, start, actual, 1);
        tx.set(ref, { createdAt: serverTimestamp(), reverted: false,
          events: actual.map((row, index) => ({ ...row, eventId: `${batchId}-${index + 1}`, groupName: round.config.groups[row.groupId] })) });
        tx.update(snapshot.ref, { totals, total, originalPoints: points, status: total >= round.config.threshold ? 'ready' : 'open', started: true, batchCount: round.batchCount + 1 });
        const target = { block: 'events', roundId, batchId } as const;
        queueReadingBackup(tx, readingBackupJob(activity, target), target);
      });
    },
    async undoBatch(roundId: string, batchId: string) {
      const start = readingSemesterStart();
      await semesterPoints(start);
      const initial = await getDocFromServer(doc(rounds, roundId));
      const baseline = initial.exists() ? await originalPoints(initial) : {};
      return runTransaction(db, async tx => {
        const snapshot = await current(tx, roundId);
        const round = snapshot.data() as ActivityRound;
        const batch = await tx.get(doc(snapshot.ref, 'batches', batchId));
        if (!batch.exists() || batch.data().reverted) return;
        if (!['open', 'ready'].includes(round.status)) throw new Error('本輪已有結算紀錄。');
        if (!round.originalPoints && round.batchCount !== initial.data()?.batchCount) throw new Error('本輪資料已更新，請再試一次。');
        const points = { ...(round.originalPoints ?? baseline) };
        const totals = { ...round.totals };
        let total = round.total;
        for (const row of batch.data().events) points[row.studentId] = addScore(points[row.studentId] ?? 0, -row.base);
        for (const row of batch.data().events) { totals[row.groupId] = addScore(totals[row.groupId], -row.amount); total = addScore(total, -row.amount); }
        if (batch.data().createdAt?.toMillis() >= start) await updateSemester(tx, start, batch.data().events, -1);
        tx.update(batch.ref, { reverted: true, revertedAt: serverTimestamp() });
        tx.update(snapshot.ref, { totals, total, originalPoints: points, status: total >= round.config.threshold ? 'ready' : 'open', batchCount: round.batchCount - 1 });
        const target = { block: 'events', roundId, batchId } as const;
        queueReadingBackup(tx, readingBackupJob(activity, target), target);
      });
    },
    history(roundId: string, cursor?: QueryDocumentSnapshot) {
      return getDocs(query(collection(doc(rounds, roundId), 'batches'), orderBy('createdAt', 'desc'),
        ...(cursor ? [startAfter(cursor)] : []), limit(20)));
    },
    roundHistory(cursor?: QueryDocumentSnapshot) {
      return getDocs(query(rounds, orderBy('number', 'desc'), ...(cursor ? [startAfter(cursor)] : []), limit(20)));
    },
    async settle(roundId: string, teacherId: string, expected: ActivityRound) {
      return runTransaction(db, async tx => {
        const settlement = doc(doc(rounds, roundId), 'settlements', roundId);
        if ((await tx.get(settlement)).exists()) return;
        const snapshot = await current(tx, roundId);
        const active = (await tx.get(activity)).data();
        const next = await prepareNext(tx, roundId, active.nextConfig);
        const round = snapshot.data() as ActivityRound;
        const groups = rankActivityGroups(round);
        if (round.status !== 'ready' || round.total < round.config.threshold ||
          !matchesActivitySettlementPreview(round, groups, expected)) {
          throw new Error('本輪排名或狀態已變更，請重新核對。');
        }
        const rewards = new Map(groups.map(group => [group.id, group.reward]));
        const recipients = Object.entries(round.config.members).filter(([, member]) => rewards.has(member.groupId)).map(([studentId, member]) => ({
          ...member, studentId, amount: rewards.get(member.groupId) ?? 0
        }));
        if (recipients.length > 150) throw new Error('單次結算最多 150 位組員。');
        const students = await Promise.all(recipients.map(row => tx.get(doc(scoreDocs, row.studentId))));
        const timestamp = serverTimestamp();
        for (const [index, row] of recipients.entries()) {
          const student = students[index];
          const data = student.data();
          if (data?.classId !== classId) throw new Error(`座號 ${row.seat} 已離開班級，無法結算。`);
          if (!row.amount) continue;
          const reason = '閱讀共同集點獎勵';
          tx.update(student.ref, { ...scoreBalanceAfter(data, row.amount),
            lastReason: reason, lastUpdate: timestamp });
          tx.set(doc(pointHistory, `${roundId}-${row.studentId}`), { classId, teacherId, studentId: row.studentId,
            change: row.amount, reason, type: reason, eventId: roundId, createdAt: timestamp });
        }
        tx.set(settlement, { groups, recipients, status: 'settled', createdAt: timestamp });
        tx.update(snapshot.ref, { status: 'settled' });
        openNext(tx, roundId, round.number + 1, next);
        const target = { block: 'settlements', roundId } as const;
        queueReadingBackup(tx, readingBackupJob(activity, target), target);
      });
    },
    async reverseSettlement(roundId: string) {
      return runTransaction(db, async tx => {
        const snapshot = await tx.get(doc(rounds, roundId));
        const settlement = await tx.get(doc(snapshot.ref, 'settlements', roundId));
        if (settlement.data()?.status === 'reversed') return;
        const active = (await tx.get(activity)).data();
        if (active?.roundId !== roundId) {
          const next = active?.previousRoundId === roundId ? (await tx.get(doc(rounds, active.roundId))).data() : null;
          if (!next || next.started || next.batchCount || next.status !== 'open') throw new Error('下一輪已登記閱讀，無法撤銷上一輪。');
        }
        if (snapshot.data().status !== 'settled' || settlement.data()?.status !== 'settled') throw new Error('找不到已完成的結算。');
        const data = settlement.data();
        const recipients = data.recipients.filter(row => row.amount > 0);
        const students = await Promise.all(recipients.map(row => tx.get(doc(scoreDocs, row.studentId))));
        const histories = await Promise.all(recipients.map(row => tx.get(doc(pointHistory, `${roundId}-${row.studentId}`))));
        for (const [index, row] of recipients.entries()) {
          const student = students[index];
          const current = student.data();
          if (current?.classId !== classId || !current.lastUpdate?.isEqual(data.createdAt) ||
            histories[index].data()?.change !== row.amount || histories[index].data()?.eventId !== roundId) {
            throw new Error(`座號 ${row.seat} 已有後續分數或兌換異動，無法安全撤銷整輪。`);
          }
          tx.update(student.ref, { ...scoreBalanceAfter(current, -row.amount),
            lastReason: '撤銷閱讀共同集點獎勵', lastUpdate: serverTimestamp() });
          tx.delete(histories[index].ref);
        }
        tx.update(settlement.ref, { status: 'reversed', reversedAt: serverTimestamp() });
        tx.update(snapshot.ref, { status: 'reversed' });
        const target = { block: 'settlements', roundId } as const;
        queueReadingBackup(tx, readingBackupJob(activity, target), target);
      });
    },
    async nextRound(roundId: string) {
      return runTransaction(db, async tx => {
        const snapshot = await current(tx, roundId);
        const round = snapshot.data() as ActivityRound;
        const active = await tx.get(activity);
        if (!['settled', 'reversed'].includes(round.status)) throw new Error('請先完成當輪結算。');
        const next = await prepareNext(tx, roundId, active.data().nextConfig);
        openNext(tx, roundId, round.number + 1, next);
      });
    },
    async saveConfig(config: ActivityConfig) {
      return runTransaction(db, async tx => {
        const active = await tx.get(activity);
        if (!active.exists()) {
          const round = doc(rounds);
          tx.set(round, { ...newActivityRound(1, config), createdAt: serverTimestamp() });
          tx.set(activity, { roundId: round.id, nextConfig: config, studentDetails: config.studentDetails ?? 'points',
            semesterRanking: { start: readingSemesterStart(), points: {} } });
          const target = { block: 'settings', roundId: round.id } as const;
          queueReadingBackup(tx, readingBackupJob(activity, target), target, { config, number: 1 });
          return;
        }
        const current = await tx.get(doc(rounds, active.data().roundId));
        if (!current.exists()) throw new Error('找不到目前輪次。');
        const round = current.data() as ActivityRound;
        const appliesNow = round.status === 'open' && round.batchCount === 0 && !round.started;
        const target = { block: 'settings', roundId: appliesNow ? current.id : `${current.id}-next` } as const;
        const jobRef = readingBackupJob(activity, target);
        const prior = (await tx.get(jobRef)).data() as BackupJob | undefined;
        const previousMembers = Array.from(new Set([
          ...Object.keys(appliesNow ? round.config.members : {}),
          ...Object.keys(prior?.settings?.config.members ?? {}),
          ...(prior?.settings?.previousMembers ?? [])
        ]));
        if (appliesNow) {
          tx.update(current.ref, { config });
        }
        tx.update(activity, { nextConfig: config, studentDetails: config.studentDetails ?? 'points' });
        queueReadingBackup(tx, jobRef, target, { config, number: round.number + (appliesNow ? 0 : 1), previousMembers });
      });
    }
  };
}
