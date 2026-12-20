import { useEffect, useMemo, useRef, useState } from 'react';
import { limit, onSnapshot, orderBy, query, where, type DocumentReference, type Firestore, type QueryDocumentSnapshot, type Timestamp } from 'firebase/firestore';
import { finishReadingBackup, readingBackupJobs, sendReadingBackup, type BackupJob } from './readingBackup';

const BACKUP_RETRY_DELAY_MS = 15000;

export function useReadingBackup(db: Firestore, activity: DocumentReference, url: string,
  classId: string, className: string, teacherId: string) {
  const jobsRef = useMemo(() => readingBackupJobs(activity), [activity]);
  const [pending, setPending] = useState<QueryDocumentSnapshot[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<Timestamp | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [retry, setRetry] = useState(0);
  const attempted = useRef(new Map<string, string>());
  const inFlight = useRef(false);

  useEffect(() => {
    const retryOnOnline = () => setRetry(value => value + 1);
    window.addEventListener('online', retryOnOnline);
    return () => window.removeEventListener('online', retryOnOnline);
  }, []);

  useEffect(() => {
    attempted.current.clear();
    setFailed(false);
  }, [jobsRef, url, retry]);

  useEffect(() => {
    const stopPending = onSnapshot(query(jobsRef, where('pending', '==', true)), snapshot => {
      setPending(snapshot.docs);
      setReadFailed(false);
    }, () => setReadFailed(true));
    const stopLast = onSnapshot(query(jobsRef, orderBy('syncedAt', 'desc'), limit(1)), snapshot => {
      setLastSyncedAt(snapshot.docs[0]?.data().syncedAt ?? null);
    }, () => setReadFailed(true));
    return () => { stopPending(); stopLast(); };
  }, [jobsRef]);

  useEffect(() => {
    const ids = new Set(pending.map(snapshot => snapshot.id));
    for (const id of attempted.current.keys()) {
      if (!ids.has(id)) attempted.current.delete(id);
    }
  }, [pending]);

  useEffect(() => {
    if (!url || !className || !teacherId || !pending.length || syncing) return;
    if (!failed && !pending.some(item => item.data().error)) return;
    const timer = window.setTimeout(() => setRetry(value => value + 1), BACKUP_RETRY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [url, className, teacherId, pending, syncing, failed, retry]);

  useEffect(() => {
    if (!url || !className || !teacherId || !navigator.onLine || inFlight.current) return;
    const next = pending.find(snapshot => {
      const at = (snapshot.data() as BackupJob).requestedAt;
      return at && attempted.current.get(snapshot.id) !== at.valueOf();
    });
    if (!next) return;
    const job = next.data() as BackupJob;
    const revision = job.requestedAt.valueOf();
    attempted.current.set(next.id, revision);
    inFlight.current = true;
    setSyncing(true);
    async function send() {
      try {
        await sendReadingBackup(activity, job, next.id, url, { classId, className, teacherId });
        await finishReadingBackup(db, next.ref, job.requestedAt, null);
      } catch (error) {
        setFailed(true);
        const message = error instanceof Error ? error.message : '備份未確認';
        await finishReadingBackup(db, next.ref, job.requestedAt, message.slice(0, 350)).catch(() => {});
      } finally {
        inFlight.current = false;
        setSyncing(false);
      }
    }
    void send();
  }, [activity, classId, className, db, pending, retry, syncing, teacherId, url]);
  return { pendingCount: pending.length, lastSyncedAt, syncing,
    unconfirmed: readFailed || (pending.length > 0 && (!url || failed || pending.some(item => !!item.data().error))),
    retry: () => setRetry(value => value + 1) };
}
