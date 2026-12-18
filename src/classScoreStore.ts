import { collection, doc, runTransaction, serverTimestamp, type Firestore } from 'firebase/firestore';
import { addScore, fromTenths, studentDeltaTenths, taiwanDateKey, toTenths } from './classScoreMath.ts';
import type { ClassScoreAttendance, ClassScoreBatch, ClassScoreDay, ClassScoreState, RoutineItem } from './classScoreTypes.ts';

const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
const limitedDelta = (balance: number, change: number) => change < 0 ? Math.max(change, -Math.max(0, toTenths(balance))) : change;

export function classScoreRefs(db: Firestore, namespace: string, classId: string) {
  const base = ['artifacts', namespace, 'public', 'data'] as const;
  const room = doc(db, ...base, 'classes', classId);
  return {
    room,
    state: doc(room, 'class_score', 'state'),
    days: collection(room, 'class_score_days'),
    attendance: collection(room, 'class_score_attendance'),
    templates: collection(room, 'routine_items'),
    batches: collection(room, 'class_score_batches'),
    students: collection(db, ...base, 'student_points'),
    histories: collection(db, ...base, 'point_history')
  };
}

type Operation = {
  batchId: string;
  date: string;
  kind: ClassScoreBatch['kind'];
  items: Array<{ itemId: string; delta: number }>;
  studentIds: string[];
  ignoreAbsences?: boolean;
  allowBeforeCommit?: boolean;
};

export function createClassScoreStore(db: Firestore, namespace: string, classId: string) {
  const refs = classScoreRefs(db, namespace, classId);
  const classDay = (date: string) => doc(refs.days, date);
  const student = (id: string) => doc(refs.students, id);
  const history = (id: string) => doc(refs.histories, id);
  const defaultState: ClassScoreState = { classId, total: 0, multiplierTenths: 0 };

  return {
    async post(operation: Operation) {
      const { batchId, date, items, kind } = operation;
      const ids = [...new Set(operation.studentIds)];
      if (!items.length || items.length > 100 || (kind === 'routine_adjust' && items.length !== 1) ||
          new Set(items.map(item => item.itemId)).size !== items.length ||
          items.some(item => !Number.isSafeInteger(item.delta) || item.delta === 0)) throw new Error('請選擇項目並輸入非零整數');
      const batchRef = doc(refs.batches, batchId);
      return runTransaction(db, async tx => {
        const existing = await tx.get(batchRef);
        if (existing.exists()) return existing.data() as ClassScoreBatch;
        if (date !== taiwanDateKey()) throw new Error('日期已切換，請重新確認今日項目');
        const [room, stateSnap, daySnap, attendanceSnap, ...templates] = await Promise.all([
          tx.get(refs.room), tx.get(refs.state), tx.get(classDay(date)),
          tx.get(doc(refs.attendance, date)), ...items.map(item => tx.get(doc(refs.templates, item.itemId)))
        ]);
        if (!room.exists()) throw new Error('找不到班級');
        const state = (stateSnap.data() as ClassScoreState | undefined) ?? defaultState;
        const day: ClassScoreDay = (daySnap.data() as ClassScoreDay | undefined) ?? { classId, date, items: [] };
        const attendance = attendanceSnap.data() as ClassScoreAttendance | undefined;
        const absent = new Set(operation.ignoreAbsences ? [] : attendance?.absentStudentIds);
        const progress = new Map(day.items.map(item => [item.itemId, { ...item }]));
        const routineItems = items.map(({ itemId, delta }, index) => {
          const template = templates[index].data() as RoutineItem | undefined;
          if (!template?.enabled || (template.scope === 'today' && template.effectiveDate !== date)) throw new Error('項目已停用或不適用於今日');
          const row = progress.get(itemId) ?? { itemId, title: template.title, committed: false, committedDelta: 0, adjustmentDelta: 0 };
          if (kind === 'routine_commit') {
            if (row.committed) throw new Error('此項目今日已入帳');
            row.committed = true;
            row.committedDelta = delta;
          } else {
            if (!row.committed && !operation.allowBeforeCommit) throw new Error('請先確認尚未打卡的臨時加減');
            row.adjustmentDelta += delta;
          }
          progress.set(itemId, row);
          return { itemId, title: row.title, delta };
        });
        const classDelta = routineItems.reduce((sum, item) => sum + item.delta, 0);
        const changeTenths = studentDeltaTenths(classDelta, state.multiplierTenths);
        if (!Number.isSafeInteger(toTenths(state.total) + toTenths(classDelta))) throw new Error('全班總分超出安全範圍');
        const students = await Promise.all(ids.map(id => tx.get(student(id))));
        const excludedStudentIds: string[] = [];
        const excludedSeats: string[] = [];
        const changes: ClassScoreBatch['studentChanges'] = [];
        const reason = routineItems.map(item => item.title).join('、');
        for (const snapshot of students) {
          const row = snapshot.data();
          if (!row || row.classId !== classId || row.active === false || row.status === 'inactive' ||
              row.status === 'transferred' || row.joinedDate > date || absent.has(snapshot.id)) {
            if (row?.classId === classId && absent.has(snapshot.id)) {
              excludedStudentIds.push(snapshot.id);
              if (row.studentNumber) excludedSeats.push(String(row.studentNumber));
            }
            continue;
          }
          const available = number(row.points);
          const performance = number(row.performancePoints ?? row.points);
          const actualDelta = fromTenths(limitedDelta(available, changeTenths));
          const performanceDelta = fromTenths(limitedDelta(performance, changeTenths));
          if (actualDelta === 0 && performanceDelta === 0) continue;
          if (changes.length >= 223) throw new Error('連動人數超過單筆交易上限，分數尚未入帳');
          const historyRef = doc(refs.histories);
          tx.update(snapshot.ref, {
            points: addScore(available, actualDelta), performancePoints: addScore(performance, performanceDelta),
            lastReason: reason, lastUpdate: serverTimestamp()
          });
          tx.set(historyRef, {
            classId, studentId: snapshot.id, teacherId: room.data()?.teacherId,
            change: actualDelta, reason, groupId: Number.isInteger(row.groupId) ? row.groupId : null,
            type: '全班連動', source: 'class_sync', eventId: batchId, createdAt: serverTimestamp()
          });
          changes.push({ studentId: snapshot.id, actualDelta, performanceDelta, historyId: historyRef.id });
        }
        const batch: ClassScoreBatch = {
          classId, date, kind, routineItems, classDelta, multiplierTenths: state.multiplierTenths,
          excludedStudentIds, excludedSeats, appliedCount: changes.length, studentChanges: changes, reverted: false
        };
        tx.set(refs.state, { ...state, total: addScore(state.total, classDelta) });
        tx.set(classDay(date), { ...day, items: [...progress.values()] });
        tx.set(batchRef, { ...batch, createdAt: serverTimestamp() });
        return batch;
      });
    },

    async undo(batchId: string) {
      const batchRef = doc(refs.batches, batchId);
      return runTransaction(db, async tx => {
        const batch = (await tx.get(batchRef)).data() as ClassScoreBatch | undefined;
        if (!batch) throw new Error('找不到異動紀錄');
        if (batch.reverted) return;
        const [stateSnap, daySnap, ...students] = await Promise.all([
          tx.get(refs.state), tx.get(classDay(batch.date)), ...batch.studentChanges.map(row => tx.get(student(row.studentId)))
        ]);
        const state = stateSnap.data() as ClassScoreState | undefined;
        const day = daySnap.data() as ClassScoreDay | undefined;
        if (!state || !day) throw new Error('找不到全班分數或當日進度');
        const deltas = new Map(batch.routineItems.map(item => [item.itemId, item.delta]));
        day.items = day.items.map(row => {
          const delta = deltas.get(row.itemId);
          if (delta === undefined) return row;
          return batch.kind === 'routine_commit'
            ? { ...row, committed: false, committedDelta: 0 }
            : { ...row, adjustmentDelta: row.adjustmentDelta - delta };
        });
        for (const [index, snapshot] of students.entries()) {
          const row = snapshot.data();
          const change = batch.studentChanges[index];
          if (row?.classId !== classId) throw new Error('學生已轉出或刪除，無法完整復原這筆異動');
          tx.update(snapshot.ref, {
            points: addScore(number(row.points), -change.actualDelta),
            performancePoints: addScore(number(row.performancePoints ?? row.points), -change.performanceDelta),
            lastReason: '復原全班連動', lastUpdate: serverTimestamp()
          });
          tx.delete(history(change.historyId));
        }
        tx.update(refs.state, { total: addScore(state.total, -batch.classDelta) });
        tx.set(classDay(batch.date), day);
        tx.update(batchRef, { reverted: true, revertedAt: serverTimestamp() });
      });
    }
  };
}
