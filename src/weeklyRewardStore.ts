import {
  collection,
  doc,
  getDocsFromServer,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  type Firestore
} from 'firebase/firestore';
import { scoreBalanceAfter } from './scoreBatches.ts';
import {
  evaluateWeeklyEligibility,
  WEEKLY_REWARD_REASON,
  WEEKLY_REWARD_TYPE,
  weeklyRewardEventId,
  type WeeklyHistoryLike,
  type WeeklyRewardConfig,
  type WeeklyRewardMode,
  type WeeklyRewardRecipient,
  type WeeklyRewardRun,
  type WeeklyStudentLike,
  type WeeklyWeekWindow
} from './weeklyRewardModel.ts';

const MAX_WEEKLY_REWARD_STUDENTS = 200;

export function weeklyRewardRefs(db: Firestore, namespace: string, classId: string) {
  const base = ['artifacts', namespace, 'public', 'data'] as const;
  const room = doc(db, ...base, 'classes', classId);
  return {
    room,
    config: doc(room, 'weekly_rewards', 'config'),
    runs: collection(room, 'weekly_reward_runs'),
    students: collection(db, ...base, 'student_points'),
    histories: collection(db, ...base, 'point_history')
  };
}

export function createWeeklyRewardStore(db: Firestore, namespace: string, classId: string) {
  const refs = weeklyRewardRefs(db, namespace, classId);
  const runDoc = (weekId: string) => doc(refs.runs, weekId);

  return {
    refs,
    async saveConfig(config: WeeklyRewardConfig) {
      await setDoc(refs.config, {
        classId,
        enabled: config.enabled,
        points: config.points,
        mode: config.mode,
        effectiveFromWeek: config.effectiveFromWeek,
        disabledAtWeek: config.disabledAtWeek || '',
        updatedAt: serverTimestamp()
      }, { merge: true });
    },

    async loadClassHistories(): Promise<WeeklyHistoryLike[]> {
      const snapshot = await getDocsFromServer(query(refs.histories, where('classId', '==', classId)));
      return snapshot.docs.map(item => ({ id: item.id, ...(item.data() as WeeklyHistoryLike) }));
    },

    async ensurePendingRun(params: {
      weekWindow: WeeklyWeekWindow;
      config: WeeklyRewardConfig;
      students: WeeklyStudentLike[];
      histories: WeeklyHistoryLike[];
    }): Promise<{ run: WeeklyRewardRun; created: boolean }> {
      const { weekWindow, config, students, histories } = params;
      const targetRef = runDoc(weekWindow.weekId);
      const evaluation = evaluateWeeklyEligibility(students, histories, classId, weekWindow, config.points);

      return runTransaction(db, async tx => {
        const existing = await tx.get(targetRef);
        if (existing.exists()) {
          return { run: existing.data() as WeeklyRewardRun, created: false };
        }
        const pendingRun: WeeklyRewardRun = {
          classId,
          weekId: weekWindow.weekId,
          semesterKey: weekWindow.semesterKey,
          startAt: weekWindow.startAt,
          endAt: weekWindow.endAt,
          points: config.points,
          mode: config.mode,
          status: 'pending',
          recipients: evaluation.eligibleRecipients,
          totalAwarded: evaluation.totalAwarded
        };
        tx.set(targetRef, { ...pendingRun, createdAt: serverTimestamp() });
        return { run: pendingRun, created: true };
      });
    },

    async issueWeekReward(params: {
      weekWindow: WeeklyWeekWindow;
      points: number;
      mode: WeeklyRewardMode;
      teacherId: string;
      students: WeeklyStudentLike[];
      histories: WeeklyHistoryLike[];
    }): Promise<{ run: WeeklyRewardRun; issued: boolean }> {
      const { weekWindow, points, mode, teacherId, students, histories } = params;
      if (!Number.isInteger(points) || points < 1 || points > 10000) {
        throw new Error('獎勵分數須為 1～10000 的正整數。');
      }
      const evaluation = evaluateWeeklyEligibility(students, histories, classId, weekWindow, points);
      if (evaluation.eligibleRecipients.length > MAX_WEEKLY_REWARD_STUDENTS) {
        throw new Error('單次發放人數超過 Firestore 單筆交易上限（200 人），尚未入帳。');
      }

      const targetRef = runDoc(weekWindow.weekId);
      const eventId = weeklyRewardEventId(weekWindow.weekId);

      return runTransaction(db, async tx => {
        const existingSnap = await tx.get(targetRef);
        if (existingSnap.exists()) {
          const existing = existingSnap.data() as WeeklyRewardRun;
          if (existing.status === 'issued' || existing.status === 'reversed') {
            return { run: existing, issued: false };
          }
        }

        const candidateRecipients = evaluation.eligibleRecipients;
        const studentRefs = candidateRecipients.map(row => doc(refs.students, row.studentId));
        const historyRefs = candidateRecipients.map(row => doc(refs.histories, row.historyId));
        const studentSnaps = await Promise.all(studentRefs.map(ref => tx.get(ref)));

        const finalRecipients: WeeklyRewardRecipient[] = [];
        for (let i = 0; i < candidateRecipients.length; i += 1) {
          const candidate = candidateRecipients[i];
          const studentSnap = studentSnaps[i];
          const studentData = studentSnap.data();
          if (!studentData || studentData.classId !== classId) continue;
          if (studentData.active === false || ['inactive', 'transferred'].includes(String(studentData.status || ''))) continue;

          const groupId = Number.isInteger(studentData.groupId) ? studentData.groupId : null;
          tx.update(studentSnap.ref, {
            ...scoreBalanceAfter(studentData, candidate.amount),
            lastReason: WEEKLY_REWARD_REASON,
            lastUpdate: serverTimestamp()
          });
          tx.set(historyRefs[i], {
            classId,
            studentId: candidate.studentId,
            teacherId,
            change: candidate.amount,
            reason: WEEKLY_REWARD_REASON,
            groupId,
            type: WEEKLY_REWARD_TYPE,
            eventId,
            createdAt: serverTimestamp()
          });
          finalRecipients.push({
            ...candidate,
            seat: String(studentData.studentNumber ?? candidate.seat).trim(),
            name: String(studentData.name ?? candidate.name).trim()
          });
        }

        const issuedRun: WeeklyRewardRun = {
          classId,
          weekId: weekWindow.weekId,
          semesterKey: weekWindow.semesterKey,
          startAt: weekWindow.startAt,
          endAt: weekWindow.endAt,
          points,
          mode,
          status: 'issued',
          recipients: finalRecipients,
          totalAwarded: finalRecipients.length * points,
          issuedBy: teacherId
        };
        tx.set(targetRef, {
          ...issuedRun,
          issuedAt: serverTimestamp()
        });
        return { run: issuedRun, issued: true };
      });
    },

    async reverseWeekReward(params: {
      weekId: string;
      teacherId: string;
    }): Promise<{ run: WeeklyRewardRun; reversed: boolean }> {
      const { weekId, teacherId } = params;
      const targetRef = runDoc(weekId);

      return runTransaction(db, async tx => {
        const existingSnap = await tx.get(targetRef);
        if (!existingSnap.exists()) throw new Error('找不到該週獎勵紀錄。');
        const existing = existingSnap.data() as WeeklyRewardRun;
        if (existing.status === 'reversed') return { run: existing, reversed: false };
        if (existing.status !== 'issued') throw new Error('此週獎勵尚未發放，無法撤銷。');

        const recipients = Array.isArray(existing.recipients) ? existing.recipients : [];
        const studentSnaps = await Promise.all(recipients.map(row => tx.get(doc(refs.students, row.studentId))));
        const historySnaps = await Promise.all(recipients.map(row => tx.get(doc(refs.histories, row.historyId))));

        for (let i = 0; i < recipients.length; i += 1) {
          const row = recipients[i];
          const studentSnap = studentSnaps[i];
          const historySnap = historySnaps[i];
          if (!studentSnap.exists() || studentSnap.data()?.classId !== classId) {
            throw new Error(`學生 ${row.seat} ${row.name} 已離班或不存在，無法完整撤銷。`);
          }
          if (!historySnap.exists()) {
            throw new Error(`學生 ${row.seat} ${row.name} 的獎勵歷程已被變更或刪除，無法自動撤銷。`);
          }
        }

        for (let i = 0; i < recipients.length; i += 1) {
          const row = recipients[i];
          tx.update(studentSnaps[i].ref, {
            ...scoreBalanceAfter(studentSnaps[i].data()!, -row.amount),
            lastReason: `撤銷：${WEEKLY_REWARD_REASON}`,
            lastUpdate: serverTimestamp()
          });
          tx.delete(historySnaps[i].ref);
        }

        const reversedRun: WeeklyRewardRun = {
          ...existing,
          status: 'reversed',
          reversedBy: teacherId
        };
        tx.update(targetRef, {
          status: 'reversed',
          reversedAt: serverTimestamp(),
          reversedBy: teacherId
        });
        return { run: reversedRun, reversed: true };
      });
    },

    async markBackupSynced(weekId: string) {
      await setDoc(runDoc(weekId), { backupSyncedAt: serverTimestamp() }, { merge: true });
    }
  };
}
