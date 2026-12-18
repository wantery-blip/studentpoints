import { doc, getDoc, getDocs, type Firestore } from 'firebase/firestore';
import { classScoreRefs } from './classScoreStore.ts';
import type {
  ClassScoreAttendance,
  ClassScoreBatch,
  ClassScoreDay,
  ClassScoreState,
  RoutineItem
} from './classScoreTypes.ts';

type BackupStudent = {
  id: string;
  studentNumber?: string | number;
};

export type ClassScoreBackupSnapshot = {
  date: string;
  total: number;
  multiplierTenths: number;
  multiplier: number;
  absentStudentIds: string[];
  absentSeats: string[];
  templates: RoutineItem[];
  day: {
    date: string;
    items: ClassScoreDay['items'];
  };
  batches?: Array<ClassScoreBatch & { batchId: string }>;
};

export type ClassScoreBatchBackupPayload = {
  action: 'class_score_batch' | 'class_score_undo';
  batch: {
    batchId: string;
    date: string;
    kind: ClassScoreBatch['kind'];
    routineItems: ClassScoreBatch['routineItems'];
    classDelta: number;
    multiplierTenths: number;
    multiplier: number;
    appliedCount: number;
    excludedStudentIds: string[];
    excludedSeats: string[];
    reverted: boolean;
  };
  classScore?: ClassScoreBackupSnapshot;
};

const finiteNumber = (value: unknown, fallback = 0) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const uniqueStrings = (values: unknown): string[] => {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(item => String(item || '').trim()).filter(Boolean))];
};

export function buildClassScoreSnapshotData(params: {
  date: string;
  state?: Partial<ClassScoreState>;
  templates?: RoutineItem[];
  day?: Partial<ClassScoreDay>;
  attendance?: Partial<ClassScoreAttendance>;
  students?: BackupStudent[];
  batches?: Array<ClassScoreBatch & { batchId: string }>;
}): ClassScoreBackupSnapshot {
  const { date, state, templates = [], day, attendance, students = [], batches } = params;
  const multiplierTenths = finiteNumber(state?.multiplierTenths, 0);
  const absentStudentIds = uniqueStrings(attendance?.date === undefined || attendance.date === date
    ? attendance?.absentStudentIds
    : []);
  const seatById = new Map(
    students
      .filter(student => student?.id)
      .map(student => [student.id, String(student.studentNumber ?? '').trim()])
  );
  const absentSeats = absentStudentIds
    .map(id => seatById.get(id) || '')
    .filter(Boolean);

  const sortedTemplates = [...templates]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id))
    .map(item => ({
      id: item.id,
      title: item.title,
      defaultDelta: finiteNumber(item.defaultDelta, 0),
      defaultSelected: Boolean(item.defaultSelected),
      enabled: item.enabled !== false,
      order: finiteNumber(item.order, 0),
      scope: item.scope === 'today' ? 'today' as const : 'daily' as const,
      effectiveDate: item.effectiveDate || ''
    }));

  const dayItems = day?.date === undefined || day.date === date
    ? (Array.isArray(day?.items) ? day.items : [])
    : [];

  const snapshot: ClassScoreBackupSnapshot = {
    date,
    total: finiteNumber(state?.total, 0),
    multiplierTenths,
    multiplier: multiplierTenths / 10,
    absentStudentIds,
    absentSeats,
    templates: sortedTemplates,
    day: {
      date,
      items: dayItems.map(item => ({
        itemId: item.itemId,
        title: item.title,
        committed: Boolean(item.committed),
        committedDelta: finiteNumber(item.committedDelta, 0),
        adjustmentDelta: finiteNumber(item.adjustmentDelta, 0)
      }))
    }
  };

  if (Array.isArray(batches)) {
    snapshot.batches = batches;
  }
  return snapshot;
}

export function buildClassScoreBatchPayload(params: {
  action: 'class_score_batch' | 'class_score_undo';
  batch: ClassScoreBatch & { batchId?: string; id?: string };
  classScore?: ClassScoreBackupSnapshot;
}): ClassScoreBatchBackupPayload {
  const { action, batch, classScore } = params;
  const multiplierTenths = finiteNumber(batch.multiplierTenths, 0);
  return {
    action,
    batch: {
      batchId: batch.batchId || batch.id || '',
      date: batch.date,
      kind: batch.kind,
      routineItems: Array.isArray(batch.routineItems) ? batch.routineItems : [],
      classDelta: finiteNumber(batch.classDelta, 0),
      multiplierTenths,
      multiplier: multiplierTenths / 10,
      appliedCount: finiteNumber(batch.appliedCount, 0),
      excludedStudentIds: uniqueStrings(batch.excludedStudentIds),
      excludedSeats: uniqueStrings(batch.excludedSeats),
      reverted: Boolean(batch.reverted)
    },
    ...(classScore ? { classScore } : {})
  };
}

/** 讀取全班計分快照以附加至手動／自動試算表備份；任何權限或網路錯誤皆回傳 null，不阻斷既有學生備份。 */
export async function readClassScoreBackupSnapshot(
  db: Firestore,
  namespace: string,
  classId: string,
  date: string,
  students: BackupStudent[]
): Promise<ClassScoreBackupSnapshot | null> {
  if (!classId) return null;
  try {
    const refs = classScoreRefs(db, namespace, classId);
    const [stateSnap, daySnap, attendanceSnap, templatesSnap, batchesSnap] = await Promise.all([
      getDoc(refs.state),
      getDoc(doc(refs.days, date)),
      getDoc(doc(refs.attendance, date)),
      getDocs(refs.templates),
      getDocs(refs.batches)
    ]);

    const templates = templatesSnap.docs.map(item => ({ ...item.data(), id: item.id }) as RoutineItem);
    const batches = batchesSnap.docs
      .map(item => ({
        ...(item.data() as ClassScoreBatch),
        batchId: item.id,
        _time: item.data()?.createdAt?.toMillis?.() ?? 0
      }))
      .sort((a, b) => a._time - b._time || a.batchId.localeCompare(b.batchId))
      .slice(-100)
      .map(({ _time: _ignored, ...rest }) => rest);

    if (!stateSnap.exists() && !daySnap.exists() && !attendanceSnap.exists() && templates.length === 0 && batches.length === 0) {
      return null;
    }

    return buildClassScoreSnapshotData({
      date,
      state: stateSnap.data() as Partial<ClassScoreState> | undefined,
      templates,
      day: daySnap.data() as Partial<ClassScoreDay> | undefined,
      attendance: attendanceSnap.data() as Partial<ClassScoreAttendance> | undefined,
      students,
      batches
    });
  } catch (error) {
    console.warn('略過全班計分試算表備份讀取（不影響學生備份）', error);
    return null;
  }
}
