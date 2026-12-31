import React, { useEffect, useMemo, useRef, useState } from 'react';
import { doc, onSnapshot, setDoc, writeBatch, type Firestore } from 'firebase/firestore';
import { classScoreRefs, createClassScoreStore } from './classScoreStore';
import { addScore, formatClassScore, MULTIPLIER_HINT, parseAbsentSeats, parseMultiplier, summarizeClassScoreWeeks, taiwanDateKey } from './classScoreMath';
import {
  evaluateAutoSchedule,
  isValidTimeKey,
  normalizeAutoSchedule,
  parseExcludedDates,
  selectAutoCommitItems
} from './classScoreAuto';
import { buildClassScoreBatchPayload, buildClassScoreSnapshotData } from './classScoreBackup';
import type {
  ClassScoreAttendance,
  ClassScoreAutoSchedule,
  ClassScoreBatch,
  ClassScoreDay,
  ClassScoreState,
  RoutineItem
} from './classScoreTypes';

const signed = (value: number) => (value > 0 ? '+' : '') + formatClassScore(value);
const card = 'class-score-card rounded-xl border p-4 sm:p-5';
const button = 'class-score-button rounded-lg border px-3 py-2 text-sm font-bold disabled:opacity-40';
const input = 'w-full rounded-lg border bg-white px-3 py-2 text-slate-800';
const options = ['0', '0.1', '0.2', '0.5', '1', '1.5', '2'];
const emptyItem = { title: '', defaultDelta: 1, defaultSelected: false, enabled: true, scope: 'daily' as const, autoCommit: true };
type AutoDraft = ClassScoreAutoSchedule & { excludedText: string };
type Student = { id: string; studentNumber?: string; classId: string; active?: boolean; status?: string; joinedDate?: string };
type Props = {
  db: Firestore;
  namespace: string;
  classId: string;
  students: Student[];
  normalizeSeat: (seat: unknown) => string;
  onBackupEvent?: (event: Record<string, unknown>) => void;
};

export default function ClassScorePage({ db, namespace, classId, students, normalizeSeat, onBackupEvent }: Props) {
  const refs = useMemo(() => classScoreRefs(db, namespace, classId), [db, namespace, classId]);
  const store = useMemo(() => createClassScoreStore(db, namespace, classId), [db, namespace, classId]);
  const [date, setDate] = useState(taiwanDateKey);
  const [state, setState] = useState<ClassScoreState>();
  const [day, setDay] = useState<ClassScoreDay>();
  const [attendance, setAttendance] = useState<ClassScoreAttendance>();
  const [templates, setTemplates] = useState<RoutineItem[]>([]);
  const [batches, setBatches] = useState<Array<ClassScoreBatch & { id: string; time: number }>>([]);
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [target, setTarget] = useState('');
  const [delta, setDelta] = useState('1');
  const [absenceInput, setAbsenceInput] = useState<string>();
  const [ignoreAbsences, setIgnoreAbsences] = useState(false);
  const [tab, setTab] = useState<number | null>(null);
  const [draft, setDraft] = useState<Omit<RoutineItem, 'id' | 'order'> & { id?: string }>({ ...emptyItem });
  const [multiplierInput, setMultiplierInput] = useState<string>();
  const [autoDraft, setAutoDraft] = useState<AutoDraft>();
  const [showOlderWeeks, setShowOlderWeeks] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [ready, setReady] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setDate(taiwanDateKey()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    setReady(0);
    setLoadError('');
    setChosen({});
    setOverrides({});
    setTarget('');
    setAbsenceInput(undefined);
    setIgnoreAbsences(false);
    setAutoDraft(undefined);
    setShowOlderWeeks(false);
    setBatches([]);
    const seen = new Set<string>();
    const mark = (key: string) => { seen.add(key); setReady(seen.size); };
    const fail = (failure: Error) => setLoadError(failure.message);
    const subscriptions = [
      onSnapshot(refs.state, snap => { setState(snap.data() as ClassScoreState); mark('state'); }, fail),
      onSnapshot(doc(refs.days, date), snap => { setDay(snap.data() as ClassScoreDay); mark('day'); }, fail),
      onSnapshot(doc(refs.attendance, date), snap => { setAttendance(snap.data() as ClassScoreAttendance); mark('attendance'); }, fail),
      onSnapshot(refs.templates, snap => {
        setTemplates(snap.docs.map(item => ({ ...item.data(), id: item.id }) as RoutineItem).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)));
        mark('templates');
      }, fail),
      onSnapshot(refs.batches, snap => {
        setBatches(snap.docs.map(item => ({
          ...item.data(), id: item.id, time: item.data().createdAt?.toMillis() ?? 0
        }) as ClassScoreBatch & { id: string; time: number }).sort((a, b) => b.time - a.time || b.id.localeCompare(a.id)));
        mark('batches');
      }, fail)
    ];
    return () => subscriptions.forEach(unsubscribe => unsubscribe());
  }, [refs, date]);
  useEffect(() => {
    if (tab === null) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !lock.current) setTab(null); };
    window.addEventListener('keydown', close);
    return () => { document.body.style.overflow = overflow; window.removeEventListener('keydown', close); };
  }, [tab]);

  const run = async (action: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '操作失敗'); }
    finally { lock.current = false; setBusy(false); }
  };
  const roster = students.filter(student => student.classId === classId && student.active !== false &&
    !['inactive', 'transferred'].includes(student.status || '') && (!student.joinedDate || student.joinedDate <= date));
  const savedAbsences = new Set(attendance?.date === date ? attendance.absentStudentIds : []);
  const savedText = roster.filter(student => savedAbsences.has(student.id)).map(student => student.studentNumber).filter(Boolean).join('、');
  const parsed = parseAbsentSeats(absenceInput ?? savedText, roster, normalizeSeat);
  const dirtyAbsences = absenceInput !== undefined && absenceInput !== savedText;
  const multiplier = (state?.multiplierTenths ?? 0) / 10;
  const blocked = busy || ready !== 5 || !!loadError;
  const progress = new Map((day?.date === date ? day.items : []).map(item => [item.itemId, item]));
  const today = templates.filter(item => item.enabled && (item.scope === 'daily' || item.effectiveDate === date));
  const completed = today.filter(item => progress.get(item.id)?.committed).length;
  const todayDelta = [...progress.values()].reduce((sum, row) => sum + row.committedDelta + row.adjustmentDelta, 0);
  const weeklySummary = useMemo(() => summarizeClassScoreWeeks(batches, date), [batches, date]);
  const selection = today.filter(item => !progress.get(item.id)?.committed && (chosen[item.id] ?? item.defaultSelected));
  const itemDelta = (item: RoutineItem) => Number(overrides[item.id] ?? item.defaultDelta);
  const eligible = roster.filter(student => ignoreAbsences || !savedAbsences.has(student.id)).length;
  const preview = (change: number) => `${signed(change)} × ${multiplier} → 預計 ${eligible} 人各 ${signed(change * multiplier)}${ignoreAbsences || !savedText ? '' : `（排除 ${savedText}）`}${change < 0 && multiplier > 0 ? '。低於可扣餘額時以實際扣分入帳。' : ''}`;
  const canPost = !blocked && !parsed.invalid.length && !dirtyAbsences;
  const integer = (value: number) => Number.isSafeInteger(value) && value !== 0;
  const emitBackup = (event: Record<string, unknown>) => {
    try {
      onBackupEvent?.(event);
    } catch (backupError) {
      console.error('全班計分試算表備份通知失敗', backupError);
    }
  };
  const projectDayItems = (batch: Pick<ClassScoreBatch, 'kind' | 'routineItems'>, revert = false) => {
    const baseItems = day?.date === date ? day.items.map(row => ({ ...row })) : [];
    const byId = new Map(baseItems.map(row => [row.itemId, row]));
    const sign = revert ? -1 : 1;
    for (const item of batch.routineItems) {
      const existing = byId.get(item.itemId) ?? {
        itemId: item.itemId,
        title: item.title,
        committed: false,
        committedDelta: 0,
        adjustmentDelta: 0
      };
      if (batch.kind === 'routine_commit') {
        existing.committed = !revert;
        existing.committedDelta = revert ? 0 : item.delta;
      } else {
        existing.adjustmentDelta += sign * item.delta;
      }
      byId.set(item.itemId, existing);
    }
    return [...byId.values()];
  };
  const post = (kind: ClassScoreBatch['kind'], items: Array<{ itemId: string; delta: number }>) => {
    const beforeCommit = kind === 'routine_adjust' && !progress.get(items[0].itemId)?.committed;
    if (beforeCommit && !window.confirm('此項目今日尚未打卡。仍要入帳臨時加減？')) return;
    void run(async () => {
      const batchId = doc(refs.batches).id;
      const batch = await store.post({
        batchId,
        date,
        kind,
        items,
        studentIds: roster.map(student => student.id),
        ignoreAbsences,
        allowBeforeCommit: beforeCommit
      });
      emitBackup(buildClassScoreBatchPayload({
        action: 'class_score_batch',
        batch: { ...batch, batchId },
        classScore: buildClassScoreSnapshotData({
          date,
          state: { ...state, total: addScore(state?.total ?? 0, batch.classDelta) },
          templates,
          day: { date, items: projectDayItems(batch, false) },
          attendance,
          students
        })
      }));
    });
  };
  const commit = (items: RoutineItem[]) => post('routine_commit', items.map(item => ({ itemId: item.id, delta: itemDelta(item) })));
  const saveAttendance = (ids: string[]) => run(async () => {
    await setDoc(doc(refs.attendance, date), { classId, date, absentStudentIds: ids });
    setAbsenceInput(undefined);
    emitBackup({
      action: 'class_score_snapshot',
      classScore: buildClassScoreSnapshotData({
        date,
        state,
        templates,
        day,
        attendance: { classId, date, absentStudentIds: ids },
        students
      })
    });
  });
  const setMultiplier = (text: string) => {
    const value = parseMultiplier(text);
    if (value === null) { setError(MULTIPLIER_HINT); return; }
    void run(async () => {
      await setDoc(refs.state, { classId, multiplierTenths: value }, { merge: true });
      setMultiplierInput(undefined);
      emitBackup({
        action: 'class_score_snapshot',
        classScore: buildClassScoreSnapshotData({
          date,
          state: { ...state, multiplierTenths: value },
          templates,
          day,
          attendance,
          students
        })
      });
    });
  };
  const saveTemplate = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.title.trim() || !integer(draft.defaultDelta)) return;
    void run(async () => {
      const ref = draft.id ? doc(refs.templates, draft.id) : doc(refs.templates);
      const order = templates.find(item => item.id === draft.id)?.order ?? templates.length;
      const savedTemplate: RoutineItem = {
        ...draft,
        id: ref.id,
        title: draft.title.trim(),
        order,
        autoCommit: draft.scope === 'daily' ? draft.autoCommit !== false : false,
        effectiveDate: draft.scope === 'today' ? draft.effectiveDate || date : ''
      };
      await setDoc(ref, savedTemplate);
      const nextTemplates = draft.id
        ? templates.map(item => (item.id === ref.id ? savedTemplate : item))
        : [...templates, savedTemplate];
      setDraft({ ...emptyItem });
      emitBackup({
        action: 'class_score_snapshot',
        classScore: buildClassScoreSnapshotData({
          date,
          state,
          templates: nextTemplates,
          day,
          attendance,
          students
        })
      });
    });
  };
  const savedAutoSchedule = normalizeAutoSchedule(state?.autoSchedule);
  const currentAuto: AutoDraft = autoDraft ?? {
    ...savedAutoSchedule,
    excludedText: savedAutoSchedule.excludedDates.join(', ')
  };
  const updateAutoDraft = (patch: Partial<AutoDraft>) => setAutoDraft({ ...currentAuto, ...patch });
  const parsedExcluded = parseExcludedDates(currentAuto.excludedText);
  const invalidPauseRange = Boolean(
    currentAuto.pauseStart && currentAuto.pauseEnd && currentAuto.pauseStart > currentAuto.pauseEnd
  );
  const previewSchedule: ClassScoreAutoSchedule = {
    enabled: currentAuto.enabled,
    paused: currentAuto.paused,
    time: isValidTimeKey(currentAuto.time) ? currentAuto.time : savedAutoSchedule.time,
    weekdaysOnly: currentAuto.weekdaysOnly,
    pauseStart: currentAuto.pauseStart || '',
    pauseEnd: currentAuto.pauseEnd || '',
    excludedDates: parsedExcluded.dates
  };
  const autoEval = evaluateAutoSchedule(previewSchedule);
  const autoCandidates = selectAutoCommitItems(templates, day, date);
  const saveAutoSchedule = (event: React.FormEvent) => {
    event.preventDefault();
    if (!isValidTimeKey(currentAuto.time)) {
      setError('請輸入有效的觸發時間（HH:MM）');
      return;
    }
    if (invalidPauseRange) {
      setError('暫停區間開始日期不可晚於結束日期');
      return;
    }
    if (parsedExcluded.invalid.length > 0) {
      setError(`排除日期格式有誤（請使用 YYYY-MM-DD）：${parsedExcluded.invalid.join('、')}`);
      return;
    }
    const nextSchedule: ClassScoreAutoSchedule = {
      enabled: currentAuto.enabled,
      paused: currentAuto.paused,
      time: currentAuto.time.trim(),
      weekdaysOnly: currentAuto.weekdaysOnly,
      pauseStart: currentAuto.pauseStart || '',
      pauseEnd: currentAuto.pauseEnd || '',
      excludedDates: parsedExcluded.dates
    };
    void run(async () => {
      await setDoc(refs.state, { classId, autoSchedule: nextSchedule }, { merge: true });
      setAutoDraft(undefined);
      emitBackup({
        action: 'class_score_snapshot',
        classScore: buildClassScoreSnapshotData({
          date,
          state: { ...state, autoSchedule: nextSchedule },
          templates,
          day,
          attendance,
          students
        })
      });
    });
  };
  const renderWeekDetails = (
    week: (typeof weeklySummary.recentWeeks)[number],
    tag = '',
    compact = false
  ) => (
    <details key={`${classId}-${week.weekId}`} className="group/week">
      <summary className={`flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden ${compact ? 'py-1.5 text-xs' : 'py-2'}`}>
        <span className="flex items-center gap-1.5 tabular-nums">
          <span className="inline-block text-xs transition-transform group-open/week:rotate-90" aria-hidden="true">▸</span>
          <span>{week.shortRange}{tag}</span>
          <span className={compact ? 'opacity-80' : 'text-xs opacity-80'}>{week.batches.length} 筆</span>
        </span>
        <span className="font-bold tabular-nums">{signed(week.total)}</span>
      </summary>
      <div className={`mb-2 space-y-1.5 rounded-lg border border-[var(--forest-line)] px-2.5 py-2 text-xs ${compact ? 'bg-white/70' : 'bg-white/60'}`}>
        {week.batches.length === 0 ? <p className="opacity-80">本週尚無有效入帳紀錄</p> : week.batches.map(batch => {
          const kindLabel = batch.id.startsWith('auto_') ? '自動打卡' : batch.kind === 'routine_commit' ? '打卡入帳' : '臨時加減';
          const timeLabel = batch.time
            ? new Date(batch.time).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
            : batch.date;
          const detailText = batch.routineItems?.length
            ? batch.routineItems.map(item => `${item.title} ${signed(item.delta)}`).join('、')
            : '全班異動';
          return <div key={batch.id} className="flex items-start justify-between gap-2 border-b border-[var(--forest-line)] pb-1.5 last:border-b-0 last:pb-0">
            <div className="min-w-0">
              <p className="tabular-nums opacity-80">{timeLabel} ・ {kindLabel}</p>
              <p className="mt-0.5 break-words font-medium">{detailText}</p>
            </div>
            <span className="shrink-0 font-bold tabular-nums">{signed(batch.classDelta)}</span>
          </div>;
        })}
        {week.revertedCount > 0 && <p className="pt-1 text-[11px] opacity-80">另有 {week.revertedCount} 筆已復原紀錄未計入總分。</p>}
      </div>
    </details>
  );
  return <div className="class-score-page grid gap-4 lg:grid-cols-12">
    {loadError && <p role="alert" className="class-score-alert rounded-xl border px-4 py-3 text-sm font-bold lg:col-span-12">無法載入全班資料。{loadError}</p>}
    {error && tab === null && <p role="alert" className="class-score-alert rounded-xl border px-4 py-3 text-sm font-bold lg:col-span-12">{error}</p>}
    <div className="space-y-4 lg:col-span-7">
      <section className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="text-lg font-bold">全班累積總分</h2><p className="text-5xl font-black tabular-nums">{ready === 5 ? formatClassScore(state?.total ?? 0) : '…'}</p></div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={blocked} onClick={() => setTab(0)}>管理</button>
            <a className={button} target="_blank" rel="noopener" href={`?view=class-board&classId=${encodeURIComponent(classId)}`}>開啟投影頁</a>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-3">
          <div className="rounded-xl border border-[var(--forest-line)] p-2.5 sm:p-3" style={{ backgroundColor: 'color-mix(in srgb, var(--forest-sage-pale) 65%, transparent)' }}>
            <p className="text-xs font-bold opacity-80">今日異動</p>
            <p className="mt-1 text-xl font-black tabular-nums sm:text-2xl">{ready === 5 ? signed(todayDelta) : '…'}</p>
          </div>
          <div className="rounded-xl border border-[var(--forest-line)] p-2.5 sm:p-3" style={{ backgroundColor: 'color-mix(in srgb, var(--forest-sage-pale) 65%, transparent)' }}>
            <p className="text-xs font-bold opacity-80">本週累積</p>
            <p className="text-[11px] tabular-nums opacity-80">{weeklySummary.thisWeek.shortRange}</p>
            <p className="mt-0.5 text-xl font-black tabular-nums sm:text-2xl">{ready === 5 ? signed(weeklySummary.thisWeek.total) : '…'}</p>
          </div>
          <div className="rounded-xl border border-[var(--forest-line)] p-2.5 sm:p-3" style={{ backgroundColor: 'color-mix(in srgb, var(--forest-sage-pale) 65%, transparent)' }}>
            <p className="text-xs font-bold opacity-80">上週累積</p>
            <p className="text-[11px] tabular-nums opacity-80">{weeklySummary.lastWeek.shortRange}</p>
            <p className="mt-0.5 text-xl font-black tabular-nums sm:text-2xl">{ready === 5 ? signed(weeklySummary.lastWeek.total) : '…'}</p>
          </div>
        </div>
        <p className="mt-3 text-sm">固定進度 {completed}/{today.length} ・ 倍率 N {multiplier}{savedAutoSchedule.enabled ? ` ・ 自動 ${savedAutoSchedule.time}${savedAutoSchedule.paused ? '（已暫停）' : ''}` : ''}</p>
        <details className="group mt-3 rounded-xl border border-[var(--forest-line)]" style={{ backgroundColor: 'color-mix(in srgb, var(--forest-sage-pale) 45%, transparent)' }}>
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-sm font-bold [&::-webkit-details-marker]:hidden">
            <span className="inline-block transition-transform group-open:rotate-90" aria-hidden="true">▸</span>
            <span>查看各週累積紀錄{ready === 5 ? `（最近 ${weeklySummary.recentWeeks.length} 週）` : ''}</span>
          </summary>
          <div className="space-y-2 border-t border-[var(--forest-line)] px-3 py-2.5 text-sm">
            {ready !== 5 ? <p className="opacity-80">載入中…</p> : <>
              <div className="divide-y divide-[var(--forest-line)]">
                {weeklySummary.recentWeeks.map(week => {
                  const tag = week.weekId === weeklySummary.thisWeek.weekId ? '（本週）' : week.weekId === weeklySummary.lastWeek.weekId ? '（上週）' : '';
                  return renderWeekDetails(week, tag, false);
                })}
              </div>
              {weeklySummary.olderWeekCount > 0 && <div className="pt-1">
                <button type="button" className={button + ' w-full text-center'} onClick={() => setShowOlderWeeks(prev => !prev)}>
                  {showOlderWeeks ? '收合更早週次' : `查看更多歷史週次（依學期，共 ${weeklySummary.olderWeekCount} 週）`}
                </button>
                {showOlderWeeks && <div className="mt-2 space-y-2">
                  {weeklySummary.olderWeeksBySemester.map(group => (
                    <details key={group.semesterKey} className="group/sem rounded-lg border border-[var(--forest-line)] bg-white/50">
                      <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-1.5 text-xs font-bold [&::-webkit-details-marker]:hidden">
                        <span className="flex items-center gap-1.5">
                          <span className="inline-block transition-transform group-open/sem:rotate-90" aria-hidden="true">▸</span>
                          <span>{group.semesterKey} 學期</span>
                        </span>
                        <span className="opacity-80">共 {group.weeks.length} 週</span>
                      </summary>
                      <div className="divide-y divide-[var(--forest-line)] border-t border-[var(--forest-line)] px-3">
                        {group.weeks.map(week => renderWeekDetails(week, '', true))}
                      </div>
                    </details>
                  ))}
                </div>}
              </div>}
            </>}
          </div>
        </details>
      </section>
      <section className={card}>
        <h2 className="mb-3 text-lg font-bold">今日打卡項目</h2>
        {!today.length && <p>請從管理加入打卡項目。</p>}
        {today.map(item => {
          const row = progress.get(item.id);
          return <div key={item.id} className="flex flex-wrap items-center gap-3 border-b border-[var(--forest-line)] py-2">
            <label className="flex flex-1 gap-2"><input type="checkbox" disabled={blocked || row?.committed} checked={row?.committed || (chosen[item.id] ?? item.defaultSelected)}
              onChange={event => setChosen({ ...chosen, [item.id]: event.target.checked })} />{item.title}</label>
            {row?.committed ? <span>已入帳 {signed(row.committedDelta + row.adjustmentDelta)}{row.adjustmentDelta !== 0 && `（含臨時 ${signed(row.adjustmentDelta)}）`}</span> :
              <><input className={input + ' !w-20'} type="number" step="1" aria-label={`${item.title} 分數`} value={overrides[item.id] ?? item.defaultDelta}
                onChange={event => setOverrides({ ...overrides, [item.id]: event.target.value })} />
              <button className={button} disabled={!canPost || !integer(itemDelta(item))} onClick={() => commit([item])}>入帳</button></>}
          </div>;
        })}
        {selection.length > 0 && <p className="my-2 text-sm">{preview(selection.reduce((sum, item) => sum + itemDelta(item), 0))}</p>}
        <button className={button + ' mt-3'} disabled={!canPost || !selection.length || selection.some(item => !integer(itemDelta(item)))} onClick={() => commit(selection)}>
          套用已勾選項目{selection.length > 0 && `（${signed(selection.reduce((sum, item) => sum + itemDelta(item), 0))}）`}
        </button>
      </section>
    </div>
    <div className="space-y-4 lg:col-span-5">
      <section className={card + ' space-y-2'}>
        <h2 className="text-lg font-bold">臨時加減</h2>
        <label className="block">固定項目<select className={input} value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">請選擇</option>{today.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        <div className="flex gap-2">{[-2, -1, 1, 2].map(value => <button key={value} className={button} onClick={() => setDelta(String(value))}>{signed(value)}</button>)}</div>
        <label className="block">臨時差額<input className={input} type="number" step="1" value={delta} onChange={event => setDelta(event.target.value)} /></label>
        {target && !progress.get(target)?.committed && <p className="text-sm">此項目今日尚未打卡，送出時會再次確認。</p>}
        {target && integer(Number(delta)) && <p className="text-sm">{today.find(item => item.id === target)?.title} 臨時 {preview(Number(delta))}</p>}
        <button className={button} disabled={!canPost || !today.some(item => item.id === target) || !integer(Number(delta))}
          onClick={() => post('routine_adjust', [{ itemId: target, delta: Number(delta) }])}>入帳臨時加減</button>
      </section>
      <section className={card + ' space-y-2'}>
        <h2 className="text-lg font-bold">今日缺席人員</h2>
        <input className={input} aria-label="缺席座號" placeholder="例：5, 12" value={absenceInput ?? savedText} onChange={event => setAbsenceInput(event.target.value)} />
        <p className="text-sm">已辨識 {roster.filter(student => parsed.ids.includes(student.id)).map(student => student.studentNumber).join('、') || '—'} ｜ 出席 {roster.length - parsed.ids.length}/{roster.length}</p>
        {!!parsed.invalid.length && <p role="alert" className="class-score-alert rounded-lg border px-3 py-2 text-sm font-bold">查無座號或座號重複 {parsed.invalid.join('、')}</p>}
        {dirtyAbsences && <p className="text-sm">儲存缺席後即可入帳。</p>}
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={blocked || !!parsed.invalid.length || !dirtyAbsences} onClick={() => void saveAttendance(parsed.ids)}>儲存缺席</button>
          <button className={button} disabled={blocked} onClick={() => void saveAttendance([])}>清空缺席</button>
        </div>
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={ignoreAbsences} onChange={event => setIgnoreAbsences(event.target.checked)} />臨時忽略缺席，套用全班</label>
      </section>
    </div>
    {tab !== null && <div className="forest-modal-overlay fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-3">
      <section role="dialog" aria-modal="true" aria-label="全班計分管理" className="forest-modal class-score-card max-h-[90dvh] w-full max-w-2xl overflow-auto rounded-xl border p-4">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-bold">全班計分管理</h2><button className={button} disabled={busy} aria-label="關閉管理" onClick={() => setTab(null)}>×</button></div>
        <div className="mb-3 flex flex-wrap gap-2">{['打卡項目', '連動倍率 N', '自動加分', '異動紀錄'].map((label, index) =>
          <button key={label} className={button} aria-pressed={tab === index} onClick={() => setTab(index)}>{label}</button>)}</div>
        {error && <p role="alert" className="class-score-alert mb-3 rounded-lg border px-3 py-2 text-sm font-bold">{error}</p>}
        {tab === 0 && <div className="space-y-3">
          {templates.map((item, index) => <div key={item.id} className="flex flex-wrap items-center gap-2 border-b border-[var(--forest-line)] py-2">
            <span className="mr-auto">{item.title} {signed(item.defaultDelta)} ・ {item.enabled ? '啟用' : '停用'}{item.scope === 'daily' && item.autoCommit === false ? ' ・ 僅手動' : ''}</span>
            <button className={button} onClick={() => setDraft(item)}>編輯</button>
            <button className={button} disabled={busy || index === 0} onClick={() => void run(async () => {
              const reordered = [...templates];
              [reordered[index - 1], reordered[index]] = [reordered[index], reordered[index - 1]];
              const batch = writeBatch(db);
              reordered.forEach((row, order) => batch.update(doc(refs.templates, row.id), { order }));
              await batch.commit();
              emitBackup({
                action: 'class_score_snapshot',
                classScore: buildClassScoreSnapshotData({
                  date,
                  state,
                  templates: reordered.map((row, order) => ({ ...row, order })),
                  day,
                  attendance,
                  students
                })
              });
            })}>上移</button>
            <button className={button} disabled={busy} onClick={() => void run(async () => {
              const nextEnabled = !item.enabled;
              await setDoc(doc(refs.templates, item.id), { enabled: nextEnabled }, { merge: true });
              emitBackup({
                action: 'class_score_snapshot',
                classScore: buildClassScoreSnapshotData({
                  date,
                  state,
                  templates: templates.map(row => (row.id === item.id ? { ...row, enabled: nextEnabled } : row)),
                  day,
                  attendance,
                  students
                })
              });
            })}>{item.enabled ? '停用' : '啟用'}</button>
          </div>)}
          <form className="space-y-2" onSubmit={saveTemplate}>
            <label className="block">項目名稱<input required maxLength={80} className={input} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
            <label className="block">預設分數<input required type="number" step="1" className={input} value={draft.defaultDelta} onChange={event => setDraft({ ...draft, defaultDelta: Number(event.target.value) })} /></label>
            <label className="block">適用日期<select className={input} value={draft.scope} onChange={event => setDraft({ ...draft, scope: event.target.value as RoutineItem['scope'], effectiveDate: date })}><option value="daily">每日固定</option><option value="today">僅今日有效</option></select></label>
            <label className="flex gap-2"><input type="checkbox" checked={draft.defaultSelected} onChange={event => setDraft({ ...draft, defaultSelected: event.target.checked })} />預設勾選</label>
            {draft.scope === 'daily' && (
              <label className="flex gap-2"><input type="checkbox" checked={draft.autoCommit !== false} onChange={event => setDraft({ ...draft, autoCommit: event.target.checked })} />參與自動加分（啟用自動加分時於登入自動入帳）</label>
            )}
            <button className={button} disabled={busy || !draft.title.trim() || !integer(draft.defaultDelta)}>{draft.id ? '儲存項目' : '新增項目'}</button>
            {draft.id && <button type="button" className={button} onClick={() => setDraft({ ...emptyItem })}>取消編輯</button>}
          </form>
        </div>}
        {tab === 1 && <div className="space-y-3">
          <div className="flex flex-wrap gap-2">{options.map(value => <button key={value} className={button} disabled={busy} aria-pressed={Number(value) === multiplier} onClick={() => setMultiplier(value)}>{value}</button>)}</div>
          <label className="block">自訂倍率<input className={input} value={multiplierInput ?? String(multiplier)} onChange={event => setMultiplierInput(event.target.value)} /></label>
          <p className="text-sm">{MULTIPLIER_HINT}</p>
          <button className={button} disabled={busy} onClick={() => setMultiplier(multiplierInput ?? String(multiplier))}>儲存倍率</button>
        </div>}
        {tab === 2 && <form className="space-y-3" onSubmit={saveAutoSchedule}>
          <p className="text-sm">於設定時間（台灣時間）後登入系統時，自動替「每日固定」項目入帳；同日僅執行一次。</p>
          <label className="flex items-center gap-2 font-bold">
            <input type="checkbox" checked={currentAuto.enabled} onChange={event => updateAutoDraft({ enabled: event.target.checked })} />
            啟用自動加分（預設 08:00、週一～週五）
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={currentAuto.paused} onChange={event => updateAutoDraft({ paused: event.target.checked })} />
            暫停自動加分（遇連假或臨時停課可一鍵暫停）
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">每日觸發時間（台灣時間）
              <input type="time" className={input} value={currentAuto.time} onChange={event => updateAutoDraft({ time: event.target.value })} />
            </label>
            <label className="flex items-center gap-2 pt-5">
              <input type="checkbox" checked={currentAuto.weekdaysOnly} onChange={event => updateAutoDraft({ weekdaysOnly: event.target.checked })} />
              僅限週一～週五（略過週六、日）
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">暫停開始日（選填，如寒暑假）
              <input type="date" className={input} value={currentAuto.pauseStart || ''} onChange={event => updateAutoDraft({ pauseStart: event.target.value })} />
            </label>
            <label className="block">暫停結束日（選填）
              <input type="date" className={input} value={currentAuto.pauseEnd || ''} onChange={event => updateAutoDraft({ pauseEnd: event.target.value })} />
            </label>
          </div>
          <label className="block">排除日期（選填，國定假日或補假，以逗號或換行分隔）
            <textarea rows={2} className={input} placeholder="例：2027-01-01, 2027-02-28" value={currentAuto.excludedText} onChange={event => updateAutoDraft({ excludedText: event.target.value })} />
          </label>
          {invalidPauseRange && <p role="alert" className="class-score-alert rounded-lg border px-3 py-2 text-sm font-bold">暫停開始日期不可晚於結束日期。</p>}
          {!!parsedExcluded.invalid.length && <p role="alert" className="class-score-alert rounded-lg border px-3 py-2 text-sm font-bold">排除日期格式有誤（請用 YYYY-MM-DD）：{parsedExcluded.invalid.join('、')}</p>}
          {currentAuto.enabled && multiplier === 0 && (
            <p role="alert" className="class-score-alert rounded-lg border px-3 py-2 text-sm font-bold">提醒：目前連動倍率 N 為 0，自動入帳只會加全班總分，不會加到個人分數。</p>
          )}
          <div className="rounded-lg border border-[var(--forest-line)] p-3 text-sm space-y-1">
            <p><strong>今日排程狀態</strong>（{autoEval.date} {autoEval.time}）：{autoEval.reason}</p>
            <p><strong>待自動項目</strong>：{autoCandidates.length ? `${autoCandidates.map(item => `${item.title} (${signed(item.defaultDelta)})`).join('、')} ・ 合計 ${signed(autoCandidates.reduce((sum, item) => sum + item.defaultDelta, 0))}` : '目前無待入帳的自動項目'}</p>
          </div>
          <button type="submit" className={button} disabled={busy || invalidPauseRange || parsedExcluded.invalid.length > 0 || !isValidTimeKey(currentAuto.time)}>儲存自動設定</button>
        </form>}
        {tab === 3 && <div className="space-y-2">
          <p className="text-sm">請用復原修正誤操作。</p>
          {!batches.length && <p>目前沒有異動紀錄。</p>}
          {batches.map(batch => <article key={batch.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--forest-line)] p-3">
            <div><p>{batch.time ? new Date(batch.time).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) : batch.date} ・ {batch.id.startsWith('auto_') ? '自動打卡入帳' : batch.kind === 'routine_commit' ? '打卡入帳' : '臨時加減'}</p>
              <p>{batch.routineItems.map(item => item.title).join('、')} {signed(batch.classDelta)} ・ N {batch.multiplierTenths / 10} ・ {batch.appliedCount} 人{batch.excludedSeats?.length ? ` ・ 排除 ${batch.excludedSeats.join('、')}` : ''}</p></div>
            <button className={button} disabled={busy || batch.reverted} onClick={() => {
              if (!window.confirm('確定復原這筆全班異動？')) return;
              void run(async () => {
                await store.undo(batch.id);
                emitBackup(buildClassScoreBatchPayload({
                  action: 'class_score_undo',
                  batch: { ...batch, batchId: batch.id, reverted: true },
                  classScore: buildClassScoreSnapshotData({
                    date,
                    state: { ...state, total: addScore(state?.total ?? 0, -batch.classDelta) },
                    templates,
                    day: { date, items: projectDayItems(batch, true) },
                    attendance,
                    students
                  })
                }));
              });
            }}>{batch.reverted ? '已復原' : '復原'}</button>
          </article>)}
        </div>}
      </section>
    </div>}
  </div>;
}
