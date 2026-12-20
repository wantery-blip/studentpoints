import { collection, doc, getDocsFromServer, query, runTransaction, serverTimestamp, where, type Firestore } from 'firebase/firestore';
import { addScore, fromTenths, toTenths } from './classScoreMath.ts';

export type ScoreEntry = { studentId: string; change: number; reason?: string };
export type ScoreUndoItem = { studentId: string; historyId: string; change: number };

export function scoreBatchChunks<T extends { studentId: string }>(entries: T[], maxWrites: number) {
  const grouped = new Map<string, T[]>();
  for (const entry of entries) {
    const group = grouped.get(entry.studentId) ?? [];
    group.push(entry);
    grouped.set(entry.studentId, group);
  }
  const chunks: T[][] = [];
  let chunk: T[] = [];
  let writes = 0;
  for (const group of grouped.values()) {
    for (let start = 0; start < group.length; start += maxWrites - 1) {
      const rows = group.slice(start, start + maxWrites - 1);
      if (writes + rows.length + 1 > maxWrites) {
        chunks.push(chunk);
        chunk = [];
        writes = 0;
      }
      chunk.push(...rows);
      writes += rows.length + 1;
    }
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

const pointValue = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;

export function scoreBalanceAfter(student: { points?: unknown; performancePoints?: unknown }, change: number) {
  const base = pointValue(student.points);
  const performance = pointValue(student.performancePoints ?? base);
  if (!Number.isFinite(base + change) || !Number.isFinite(performance + change)) throw new Error('加總分數超出可用範圍');
  return { points: addScore(base, change), performancePoints: addScore(performance, change) };
}

export async function commitScoreChunk(
  db: Firestore, appId: string, classId: string, teacherId: string, eventId: string, type: string,
  chunk: Array<ScoreEntry & { reason: string }>
) {
  const studentDocs = collection(db, 'artifacts', appId, 'public', 'data', 'student_points');
  const historyDocs = collection(db, 'artifacts', appId, 'public', 'data', 'point_history');
  const rows = chunk.map(entry => ({ ...entry, change: fromTenths(toTenths(entry.change)), ref: doc(historyDocs) }));
  const totals = new Map<string, { change: number; reason: string }>();
  for (const row of rows) {
    totals.set(row.studentId, { change: addScore(totals.get(row.studentId)?.change ?? 0, row.change), reason: row.reason });
  }
  return runTransaction(db, async tx => {
    const snapshots = await Promise.all([...totals.keys()].map(id => tx.get(doc(studentDocs, id))));
    const students = new Map(snapshots.map(snapshot => [snapshot.id, snapshot]));
    for (const [id, total] of totals) {
      const snapshot = students.get(id);
      const student = snapshot?.data();
      if (!student || student.classId !== classId) throw new Error('學生已離開此班級');
      tx.update(snapshot.ref, {
        ...scoreBalanceAfter(student, total.change),
        lastReason: total.reason,
        lastUpdate: serverTimestamp()
      });
    }
    return rows.map(({ ref, studentId, change, reason }) => {
      const student = students.get(studentId).data();
      const groupId = Number.isInteger(student.groupId) ? student.groupId : null;
      tx.set(ref, { classId, studentId, teacherId, change, reason, groupId, type, eventId, createdAt: serverTimestamp() });
      return {
        item: { studentId, historyId: ref.id, change },
        log: { type, studentId, studentNumber: student.studentNumber || '', studentName: student.name, change, reason, groupId: groupId ?? '' }
      };
    });
  });
}

export async function undoScoreChunk(
  db: Firestore, appId: string, classId: string, eventId: string, items: ScoreUndoItem[]
) {
  const historyDocs = collection(db, 'artifacts', appId, 'public', 'data', 'point_history');
  const studentDocs = collection(db, 'artifacts', appId, 'public', 'data', 'student_points');
  await runTransaction(db, async tx => {
    // Read surviving histories so other devices or a retry cannot reverse a change twice.
    // A deleted history is unreadable under the current rules, so query it by its class and event.
    const eventRows = await getScoreHistories(db, appId, classId, eventId);
    const surviving = items.filter(item => eventRows.has(item.historyId));
    if (!surviving.length) return;
    const histories = await Promise.all(surviving.map(item => tx.get(doc(historyDocs, item.historyId))));
    const totals = new Map<string, number>();
    histories.forEach((history, index) => {
      const entry = history.data();
      const item = surviving[index];
      if (!entry || entry.classId !== classId || entry.eventId !== eventId || entry.studentId !== item.studentId ||
          entry.change !== item.change || entry.type === '兌點抽卡') throw new Error('加扣分歷程已變更');
      totals.set(item.studentId, addScore(totals.get(item.studentId) ?? 0, item.change));
    });
    const students = await Promise.all([...totals.keys()].map(id => tx.get(doc(studentDocs, id))));
    for (const snapshot of students) {
      if (snapshot.data()?.classId !== classId) throw new Error('學生已離開此班級');
      const change = -totals.get(snapshot.id);
      tx.update(snapshot.ref, {
        points: addScore(pointValue(snapshot.data().points), change),
        performancePoints: addScore(pointValue(snapshot.data().performancePoints ?? snapshot.data().points), change),
        lastReason: '復原批次加扣分', lastUpdate: serverTimestamp()
      });
    }
    histories.forEach(history => tx.delete(history.ref));
  });
}

async function getScoreHistories(db: Firestore, appId: string, classId: string, eventId: string) {
  const rows = await getDocsFromServer(query(
    collection(db, 'artifacts', appId, 'public', 'data', 'point_history'),
    where('classId', '==', classId), where('eventId', '==', eventId)
  ));
  return new Set(rows.docs.map(row => row.id));
}
