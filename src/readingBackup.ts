import { collection, doc, getDocFromServer, runTransaction, serverTimestamp, type DocumentReference, type Firestore, type Timestamp, type Transaction } from 'firebase/firestore';
import type { ActivityConfig } from './activityModel.ts';

export type BackupTarget = { block: 'settings' | 'events' | 'settlements'; roundId: string; batchId?: string };
type Settings = { config: ActivityConfig; number: number; previousMembers?: string[] };
export type BackupJob = BackupTarget & {
  settings?: Settings;
  requestedAt: Timestamp;
  pending: boolean;
  error: string | null;
  syncedAt?: Timestamp;
};

export const readingBackupJobs = (activity: DocumentReference) => collection(activity, 'backup_jobs');
export const readingBackupJob = (activity: DocumentReference, target: BackupTarget) => doc(readingBackupJobs(activity),
  [target.block, target.roundId, target.batchId].filter(Boolean).join('__'));

export function queueReadingBackup(tx: Transaction, ref: DocumentReference, target: BackupTarget, settings?: Settings) {
  const data = { ...target, ...(settings ? { settings } : {}), requestedAt: serverTimestamp(), pending: true, error: null };
  tx.set(ref, data, { mergeFields: Object.keys(data) });
}

export function finishReadingBackup(db: Firestore, ref: DocumentReference, requestedAt: Timestamp, error: string | null) {
  return runTransaction(db, async tx => {
    const job = (await tx.get(ref)).data() as BackupJob | undefined;
    if (!job?.pending || !job.requestedAt?.isEqual(requestedAt)) return;
    tx.update(ref, error ? { error } : { error: null, pending: false, syncedAt: serverTimestamp() });
  });
}

export async function sendReadingBackup(activity: DocumentReference, job: BackupJob, id: string, url: string, identity: {
  classId: string; className: string; teacherId: string;
}) {
  let rows: unknown[][];
  if (job.block === 'settings' && job.settings) {
    const { config, number, previousMembers = [] } = job.settings;
    rows = Object.entries(config.members).map(([studentId, member]) => [
      `${job.roundId}-${studentId}`, member.seat, studentId, config.groups[member.groupId] ?? '', member.weight, activity.id, number
    ]);
    for (const studentId of previousMembers) {
      if (!Object.prototype.hasOwnProperty.call(config.members, studentId)) {
        rows.push([`${job.roundId}-${studentId}`, null, null, null, null, null, null]);
      }
    }
  } else {
    const roundRef = doc(activity, 'rounds', job.roundId);
    const [round, details] = await Promise.all([
      getDocFromServer(roundRef),
      getDocFromServer(job.block === 'events'
        ? doc(roundRef, 'batches', job.batchId!)
        : doc(roundRef, 'settlements', job.roundId))
    ]);
    const data = details.data();
    if (!round.exists() || !data) throw new Error('找不到待備份的閱讀資料。');
    const number = round.data().number;
    const time = data.createdAt.toDate().toISOString();
    rows = job.block === 'events'
      ? data.events.map(row => [row.eventId, time, activity.id, number, job.batchId, row.seat, row.studentId,
        row.groupName, row.base, row.weight, row.amount, data.reverted ? '已撤銷' : '有效'])
      : data.groups.map(group => [`${job.roundId}-${group.id}`, time, activity.id, number, job.roundId, group.name,
        JSON.stringify(data.recipients.filter(member => member.groupId === group.id)),
        group.total, group.rank, group.reward, data.status === 'reversed' ? '已撤銷' : '已發放']);
  }
  const revision = job.requestedAt.valueOf();
  const jobId = `${activity.id}:${id}`;
  for (let start = 0; start < Math.max(rows.length, 1); start += 150) {
    const chunk = rows.slice(start, start + 150);
    const response = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ action: 'reading_backup', ...identity, block: job.block, rows: chunk, jobId, revision }) });
    const receipt = await response.json().catch(() => null);
    if (!response.ok || receipt?.ok !== true || receipt.count !== chunk.length ||
        receipt.jobId !== jobId || receipt.revision !== revision) {
      throw new Error(receipt?.error || '試算表未確認寫入，請確認 Apps Script 已更新。');
    }
  }
}
