import React, { useEffect, useMemo, useState } from 'react';
import { doc, onSnapshot, type DocumentSnapshot, type Firestore, type QueryDocumentSnapshot } from 'firebase/firestore';
import { BookOpen, History, Settings, Sprout, Trophy, Upload, Users, X } from 'lucide-react';
import './reading-page.css';
import { activityStore, readingSemesterStart, type SemesterRanking } from './activityStore';
import { useReadingBackup } from './useReadingBackup';
import { newActivityConfig, parseActivityInput, previewActivityInput, previewActivityWeights, rankActivityGroups, READING_ACTIVITY, type ActivityConfig, type ActivityRound } from './activityModel';

type Student = { id: string; name: string; studentNumber?: string | number };
const control = 'reading-button';

export default function ReadingPage({ db, namespace, classId, className, teacherId, students, backupUrl }: {
  db: Firestore; namespace: string; classId: string; className: string; teacherId: string; students: Student[]; backupUrl: string;
}) {
  const store = useMemo(() => activityStore(db, namespace, classId, READING_ACTIVITY), [db, namespace, classId]);
  const [active, setActive] = useState<{ roundId: string; nextConfig: ActivityConfig; previousRoundId?: string; semesterRanking?: SemesterRanking } | null | undefined>(undefined);
  const [roundSnapshot, setRoundSnapshot] = useState<DocumentSnapshot | null>(null);
  const [draft, setDraft] = useState<ActivityConfig | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [input, setInput] = useState('');
  const [preview, setPreview] = useState<ReturnType<typeof previewActivityInput> | null>(null);
  const [batchId, setBatchId] = useState('');
  const [previewRound, setPreviewRound] = useState('');
  const [history, setHistory] = useState<QueryDocumentSnapshot[] | null>(null);
  const [historyRound, setHistoryRound] = useState('');
  const [more, setMore] = useState(false);
  const [past, setPast] = useState<QueryDocumentSnapshot[] | null>(null);
  const [morePast, setMorePast] = useState(false);
  const [previousRound, setPrevious] = useState<ActivityRound | null>(null);
  const [legacyPoints, setLegacyPoints] = useState<Record<string, number>>({});
  const [selectedGroup, setSelectedGroup] = useState('');
  const [groupHistory, setGroupHistory] = useState('');
  const [groupRounds, setGroupRounds] = useState<QueryDocumentSnapshot[]>([]);
  const [quickSeats, setQuickSeats] = useState<string[]>([]);
  const [quickScore, setQuickScore] = useState('1');
  const [weightInput, setWeightInput] = useState('');
  const [weightPreview, setWeightPreview] = useState<ReturnType<typeof previewActivityWeights> | null>(null);
  const [settingsTab, setSettingsTab] = useState<'groups' | 'rewards'>('groups');
  const [settlementPreview, setSettlementPreview] = useState(false);
  const sync = useReadingBackup(db, store.activity, backupUrl.trim(), classId, className, teacherId);
  const fail = () => setError('無法讀取閱讀活動。請確認網路及測試環境的 Firestore 規則。');
  useEffect(() => onSnapshot(store.activity, snapshot => setActive(snapshot.exists() ? snapshot.data() as typeof active : null), fail), [store]);
  useEffect(() => {
    if (!active?.roundId) return;
    return onSnapshot(doc(store.rounds, active.roundId), setRoundSnapshot, fail);
  }, [store, active?.roundId]);
  const round = roundSnapshot?.id === active?.roundId && roundSnapshot?.exists()
    ? roundSnapshot.data() as ActivityRound
    : null;
  useEffect(() => {
    setPrevious(null);
    if (!active?.previousRoundId) return;
    return onSnapshot(doc(store.rounds, active.previousRoundId), snapshot =>
      setPrevious(snapshot.exists() ? snapshot.data() as ActivityRound : null), fail);
  }, [store, active?.previousRoundId]);
  const semesterStart = readingSemesterStart();
  const semester = active?.semesterRanking?.start === semesterStart ? active.semesterRanking.points : null;
  useEffect(() => {
    if (active && !semester) void store.semesterPoints(semesterStart).catch(fail);
  }, [store, !!active, semesterStart, !semester]);
  useEffect(() => {
    let current = true;
    if (roundSnapshot?.exists() && !roundSnapshot.data().originalPoints) {
      store.originalPoints(roundSnapshot)
        .then(value => { if (current) setLegacyPoints(value); }).catch(() => { if (current) fail(); });
    }
    return () => { current = false; };
  }, [store, roundSnapshot]);
  const leaders = students.map(student => ({ ...student, score: semester?.[student.id] ?? 0 }))
    .sort((a, b) => b.score - a.score || String(a.studentNumber).localeCompare(String(b.studentNumber), undefined, { numeric: true })).slice(0, 9);
  const points = round?.originalPoints ?? legacyPoints;
  const rankings = round ? rankActivityGroups(round) : [];
  const threshold = round?.config.threshold ?? 100;
  const total = round?.total ?? 0;
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  function loadPast(append = false) {
    return run(async () => {
      const page = await store.roundHistory(append && past ? past[past.length - 1] : undefined);
      setPast(append ? [...(past ?? []), ...page.docs] : page.docs);
      setMorePast(page.docs.length === 20);
    });
  }
  function backup(roundId: string, block: 'settings' | 'events' | 'settlements', batchId?: string) {
    return run(async () => {
      await store.requestBackup({ roundId, block, ...(batchId ? { batchId } : {}) });
      sync.retry();
    });
  }
  async function loadHistory(append = false, roundId = active?.roundId) {
    if (!active || busy) return;
    setBusy(true);
    try {
      const page = await store.history(roundId, append && history ? history[history.length - 1] : undefined);
      setHistoryRound(roundId);
      setHistory(append ? [...(history ?? []), ...page.docs] : page.docs);
      setMore(page.docs.length === 20);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  async function commitImport() {
    if (!active || !preview || busy) return;
    const source = selectedGroup ? quickSeats.map(seat => `${seat},${quickScore}`).join('\n') : input;
    if (active.roundId !== previewRound) { setError('目前輪次已變更，請重新核對匯入。'); return; }
    setBusy(true);
    setError('');
    try {
      await store.importBatch(active.roundId, batchId, parseActivityInput(source), preview);
      sessionStorage.removeItem(`reading-import:${classId}:${active.roundId}`);
      setShowImport(false); setSelectedGroup(''); setInput(''); setPreview(null);
      setHistory(null);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  async function undo(id: string) {
    if (!active || busy || !window.confirm('確定復原這批閱讀集點？')) return;
    setBusy(true);
    setError('');
    try { await store.undoBatch(active.roundId, id); setHistory(null); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setError('');
    try {
      const roster = new Map(students.map(student => [student.id, student]));
      const groups = Object.fromEntries(Object.entries(draft.groups).map(([id, name]) => [id, name.trim()]));
      const names = Object.values(groups);
      if (names.some(name => !name) || new Set(names).size !== names.length) throw new Error('請填寫不重複的組名。');
      if (!Number.isInteger(draft.threshold) || draft.threshold < 1 || draft.threshold > 1000000) {
        setSettingsTab('rewards'); throw new Error('達標門檻須為 1～1000000 的整數。');
      }
      if (draft.rewards.some(value => !Number.isInteger(value) || value < 0 || value > 10000)) {
        setSettingsTab('rewards'); throw new Error('個人獎勵須為 0～10000 的整數。');
      }
      const members = Object.fromEntries(Object.entries(draft.members).flatMap(([id, member]) => {
        const student = roster.get(id);
        return student ? [[id, { ...member, groupId: groups[member.groupId] ? member.groupId : '', name: student.name, seat: String(student.studentNumber ?? '') }]] : [];
      }));
      await store.saveConfig({ ...draft, groups, members });
      setDraft(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '儲存設定失敗。'); }
    finally { setBusy(false); }
  }
  function checkImport(source: string) {
    if (!active || !round) return;
    setError('');
    try {
      const checked = previewActivityInput(parseActivityInput(source), round.config, students);
      const key = `reading-import:${classId}:${active.roundId}`;
      const signature = JSON.stringify(checked);
      const pending = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      const id = pending?.signature === signature ? pending.id : crypto.randomUUID();
      sessionStorage.setItem(key, JSON.stringify({ signature, id }));
      setPreview(checked); setBatchId(id); setPreviewRound(active.roundId);
    } catch (failure) { setPreview(null); setError((failure as Error).message); }
  }
  const quickInput = quickSeats.map(seat => `${seat},${quickScore}`).join('\n');
  const progress = Math.min(100, Math.round(total / threshold * 100));
  const reversible = round?.status === 'settled' ? active?.roundId
    : previousRound?.status === 'settled' && round?.status === 'open' && !round.started ? active?.previousRoundId : undefined;
  return <main className="reading-page mx-auto w-full max-w-7xl space-y-4 p-3 sm:p-5">
    <header className="reading-header">
      <div className="flex flex-wrap items-center gap-3">
        <BookOpen aria-hidden="true" className="h-8 w-8" />
        <h2>{className} · 閱讀共同集點</h2>
        <span className="reading-badge">第 {round?.number ?? 1} 輪</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={control} disabled={active === undefined || (!!active && !round)} onClick={() => {
          setError(''); setWeightInput(''); setWeightPreview(null); setSettingsTab('groups');
          setDraft(structuredClone(active?.nextConfig ?? newActivityConfig()));
        }}><Settings size={16} /> 分組與權重設定</button>
        <button className={control} disabled={busy || !active} onClick={() => { setGroupHistory(''); history ? setHistory(null) : void loadHistory(); }}><History size={16} /> 復原</button>
        <button className={control} disabled={busy || !active} onClick={() => past ? setPast(null) : void loadPast()}>歷屆輪次</button>
        {reversible && <button className={control} disabled={busy} onClick={() => {
          if (window.confirm('確定撤銷全部閱讀獎勵？')) void run(() => store.reverseSettlement(reversible));
        }}>撤銷結算</button>}
        {round && ['settled', 'reversed'].includes(round.status) && <button className={control} disabled={busy} onClick={() => {
          if (window.confirm('確定開始下一輪？')) void run(() => store.nextRound(active.roundId));
        }}>開啟下一輪</button>}
      </div>
    </header>
    <section className="reading-progress reading-panel">
      <div><h3>全班閱讀集點</h3><p><strong>{total}</strong> ／ {threshold} 分</p></div>
      <div><progress aria-label="全班閱讀進度" value={Math.min(total, threshold)} max={threshold} />
        <p>{progress}% · {total >= threshold ? '已達標' : `尚差 ${threshold - total} 分`}</p></div>
      <div className="reading-progress-actions">
        <button className="reading-primary" disabled={busy || round?.status !== 'open'} onClick={() => { setSelectedGroup(''); setPreview(null); setShowImport(true); setError(''); }}><Upload size={16} /> 批次匯入</button>
        <button className={control} disabled={busy || round?.status !== 'ready'} onClick={() => setSettlementPreview(true)}>結算</button>
      </div>
    </section>
    {settlementPreview && round?.status === 'ready' && <div className="reading-overlay"><section role="dialog" aria-modal="true" aria-label="結算預覽" className="reading-dialog reading-panel space-y-3">
      <h3 className="font-bold">已達標・結算預覽</h3>
      <ul className="space-y-2">{rankings.map(group => <li key={group.id}>
        <strong>第 {group.rank} 名　{group.name}　每人 +{group.reward} 分</strong>
        <p className="text-sm text-slate-600">{Object.values(round.config.members).filter(member => member.groupId === group.id).map(member => `${member.seat} ${member.name}`).join('、')}</p>
      </li>)}</ul>
      <button className={control} disabled={busy} onClick={() => setSettlementPreview(false)}>取消</button>
      <button className="reading-primary" disabled={busy} onClick={() => {
        if (window.confirm('確定發放獎勵並開啟下一輪？')) void run(async () => {
          await store.settle(active.roundId, teacherId, round);
          setSettlementPreview(false);
          setHistory(null);
          if (past) setPast((await store.roundHistory()).docs);
        });
      }}>確認結算</button>
      {error && <p role="alert">{error}</p>}
    </section></div>}
    {past && <section className="space-y-2 rounded-xl border bg-white p-4">
      <h3 className="font-bold">歷屆輪次</h3>
      {past.map(item => {
        const previous = round && item.id === active?.roundId ? round : item.id === active?.previousRoundId && previousRound ? previousRound : item.data() as ActivityRound;
        const status = { open: '集點中', ready: '待結算', settled: '已發放', reversed: '已撤銷' }[previous.status];
        return <details key={item.id} className="rounded border p-2"><summary>第 {previous.number} 輪 · {previous.total} 分 · {status}</summary>
          {rankActivityGroups(previous).map(group => <p key={group.id} className="text-sm">{group.name} · 第 {group.rank} 名 · {group.total} 分 · 每人獎勵 {group.reward} 分</p>)}
          <button className={control} disabled={busy} onClick={() => { setGroupHistory(''); void loadHistory(false, item.id); }}>查看本輪明細</button>
          {!!backupUrl && <button className={control} disabled={busy} onClick={() => backup(item.id, 'settings')}>備份本輪設定</button>}
          {!!backupUrl && ['settled', 'reversed'].includes(previous.status) && <button className={control} disabled={busy} onClick={() => backup(item.id, 'settlements')}>備份結算</button>}
        </details>;
      })}
      {morePast && <button className={control} disabled={busy} onClick={() => loadPast(true)}>載入更多輪次</button>}
    </section>}
    {(showImport || selectedGroup) && round && <div className="reading-overlay"><section role="dialog" aria-modal="true" aria-label={selectedGroup ? '登記閱讀' : '匯入分數'} className="reading-dialog reading-panel space-y-3">
      <div className="flex items-center justify-between"><h3>{selectedGroup ? round.config.groups[selectedGroup] + ' · 登記閱讀' : '匯入分數'}</h3><button className={control} aria-label="關閉匯入" onClick={() => { setShowImport(false); setSelectedGroup(''); setError(''); setPreview(null); }}><X size={16} /></button></div>
      {selectedGroup ? <><label>基礎分數 <input className={control} type="number" min="0.1" step="0.1" value={quickScore} onChange={e => { setQuickScore(e.target.value); setPreview(null); }}/></label>
      <div className="flex flex-wrap gap-2">{Object.entries(round.config.members).filter(([, m]) => m.groupId === selectedGroup).map(([id, member]) => <label className={control} key={id}><input type="checkbox" checked={quickSeats.includes(member.seat)} onChange={e => { setQuickSeats(e.target.checked ? [...quickSeats, member.seat] : quickSeats.filter(seat => seat !== member.seat)); setPreview(null); }}/> {member.seat} 號 {member.name}</label>)}</div></> : <>
      <label className="block">貼上座號與基礎分數，或選擇 CSV 檔
        <textarea rows={5} className="mt-2 block w-full rounded border p-2" value={input} disabled={busy} onChange={e => { setInput(e.target.value); setPreview(null); }} placeholder={'座號,基礎分數\n01,2'} />
      </label>
      <input type="file" aria-label="匯入閱讀 CSV" accept=".csv,text/csv" disabled={busy} onChange={async e => {
        const file = e.target.files?.[0]; if (!file) return;
        if (file.size > 200000) { setError('請選擇 200 KB 以內的 CSV。'); return; }
        setInput(await file.text()); setPreview(null);
      }} />
      </>}
      <button className={control} disabled={busy || round.status !== 'open'} onClick={() => checkImport(selectedGroup ? quickInput : input)}>核對匯入</button>
      {preview && <div className="space-y-2 overflow-x-auto">
        <table className="w-full text-left text-sm"><thead><tr>{['座號', '組別', '基礎分數', '權重', '換算分數'].map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{preview.map(row => <tr key={row.studentId}><td>{row.seat}</td><td>{round.config.groups[row.groupId]}</td><td>{row.base}</td><td>{row.weight}</td><td>{row.amount}</td></tr>)}</tbody></table>
        <p className="text-sm">{Object.entries(round.config.groups).map(([id, name]) => {
          const sum = preview.filter(row => row.groupId === id).reduce((n, row) => n + Math.round(row.amount * 10), 0);
          return sum ? `${name} +${sum / 10} 分` : '';
        }).filter(Boolean).join('、')}　全班 +{preview.reduce((n, row) => n + Math.round(row.amount * 10), 0) / 10} 分</p>
        <button className="rounded-lg bg-emerald-800 px-4 py-2 text-white" disabled={busy || round.status !== 'open'} onClick={commitImport}>確認匯入</button>
      </div>}
      {error && <p role="alert">{error}</p>}
    </section></div>}
    {history && <div className="reading-overlay"><section role="dialog" aria-modal="true" aria-label="閱讀明細" className="reading-dialog reading-panel space-y-2">
      <button className={control} onClick={() => setHistory(null)}>關閉明細</button>
      <h3 className="font-bold">{groupHistory ? '小組閱讀歷程' : historyRound === active?.roundId ? '本輪匯入歷程' : '歷屆匯入歷程'}</h3>
      {groupHistory && <label>輪次 <select className={control} value={historyRound} onChange={e => void loadHistory(false, e.target.value)}>
        {!groupRounds.some(item => item.id === active?.roundId) && <option value={active?.roundId}>目前輪次</option>}
        {groupRounds.map(item => <option key={item.id} value={item.id}>第 {item.data().number} 輪</option>)}
      </select></label>}
      {!history.length && <p>本輪尚無匯入。</p>}
      {history.filter(batch => !groupHistory || batch.data().events.some(row => row.groupId === groupHistory)).map(batch => <details key={batch.id} className="rounded border p-2">
        <summary>{batch.data().createdAt?.toDate().toLocaleString('zh-TW')} · {batch.data().events.length} 筆 {batch.data().reverted ? '· 已復原' : ''}</summary>
        <ul className="my-2 text-sm">{batch.data().events.filter(row => !groupHistory || row.groupId === groupHistory).map(row => <li key={row.eventId}>{row.seat} 號 · {row.groupName} · {row.base} × {row.weight} = {row.amount}</li>)}</ul>
        {historyRound === active?.roundId && !batch.data().reverted && ['open', 'ready'].includes(round?.status) && <button className={control} disabled={busy} onClick={() => undo(batch.id)}>復原這一批</button>}
        {!!backupUrl && <button className={control} disabled={busy} onClick={() => backup(historyRound, 'events', batch.id)}>備份這一批</button>}
      </details>)}
      {more && <button className={control} disabled={busy} onClick={() => loadHistory(true, historyRound)}>載入更多</button>}
      {error && <p role="alert">{error}</p>}
    </section></div>}
    <div className="reading-columns">
      <aside className="reading-panel reading-leaders">
        <h3><Trophy size={20} /> 個人閱讀排名</h3><p>本學期原始閱讀積分</p>
        <ol>{leaders.map((student, index) => <li key={student.id} className={index < 3 ? 'reading-podium' : ''}>
          <span className="reading-badge">{index + 1}</span><span>{student.name}</span><strong>{student.score} 分</strong>
        </li>)}</ol>
        {!leaders.length && <p>尚無學生</p>}
      </aside>
      <div className="reading-groups">
        {Object.entries(round?.config.groups ?? {}).map(([id, name]) => {
          const rank = rankings.find(group => group.id === id)?.rank;
          const members = Object.entries(round.config.members).filter(([, member]) => member.groupId === id)
            .sort(([, a], [, b]) => a.seat.localeCompare(b.seat, undefined, { numeric: true }));
          return <article key={id} className="reading-panel reading-group">
            <button className="reading-group-title" onClick={() => {
              setGroupHistory(id);
              void loadHistory();
              void store.roundHistory().then(result => setGroupRounds(result.docs)).catch(fail);
            }}><Users size={18} /> {name}</button>
            <p className="reading-group-score"><strong>{round.totals[id] ?? 0}</strong> 分
              <span className="reading-badge">{rank ? `第 ${rank} 名` : '未排名'}</span></p>
            <details className="reading-group-members"><summary>組員明細（{members.length} 人）</summary>
              <ul>{members.map(([studentId, member]) => <li key={studentId}>
              <span>{member.seat} 號 · {member.name}</span><strong>{points[studentId] ?? 0} 分</strong><span className="reading-badge">×{member.weight}</span>
            </li>)}</ul>
              {!members.length && <p>尚未分配組員</p>}
            </details>
            <button className={control} disabled={busy || round.status !== 'open' || !members.length} onClick={() => {
              setShowImport(false); setSelectedGroup(id); setQuickSeats([]); setQuickScore('1'); setPreview(null); setError('');
            }}>＋ 登記閱讀</button>
          </article>;
        })}
      </div>
    </div>
    <footer className="reading-panel reading-footer">
      <p><Sprout size={18} /> 達標獎勵　{['第一名', '第二名', '其餘'].map((label, index) => `${label} +${(round?.config.rewards ?? [10, 5, 3])[index]}`).join(' ／ ')}（個人積分）</p>
      <div className={`reading-backup ${sync.pendingCount || sync.unconfirmed ? 'reading-backup-pending' : ''}`}>
        <p role="status">{sync.syncing ? '🟡 同步中' : sync.unconfirmed ? '🔴 備份未確認' :
          sync.pendingCount || !sync.lastSyncedAt ? '🟡 等待同步' : '🟢 已備份'}
          {' ・ '}尚未同步 {sync.pendingCount} 筆{' ・ '}最後成功備份：{sync.lastSyncedAt?.toDate().toLocaleString('zh-TW') ?? '尚無紀錄'}</p>
        <button className={control} disabled={!backupUrl || !sync.pendingCount || sync.syncing} onClick={sync.retry}>手動補備份</button>
      </div>
    </footer>
    {error && !draft && !history && !showImport && !selectedGroup && <p role="alert" className="text-red-700">{error}</p>}
    {draft && <div className="reading-overlay">
      <form role="dialog" aria-label="閱讀設定" aria-modal="true" onSubmit={save} className="reading-dialog reading-panel space-y-4">
        <div className="flex items-center justify-between"><h3 className="text-lg font-bold">閱讀設定</h3>
          <button type="button" aria-label="關閉閱讀設定" disabled={busy} onClick={() => { setDraft(null); setError(''); }}><X /></button></div>
        <p className="reading-settings-notice">{round?.started ? '本輪已開始集點，分組、權重、門檻與獎勵修改於下一輪生效。' : '本輪尚未開始集點，儲存後可立即使用。'}</p>
        <nav aria-label="閱讀設定分頁" className="reading-settings-nav">
          <button type="button" className={control} aria-pressed={settingsTab === 'groups'} onClick={() => setSettingsTab('groups')}>分組與權重</button>
          <button type="button" className={control} aria-pressed={settingsTab === 'rewards'} onClick={() => setSettingsTab('rewards')}>門檻與獎勵</button>
        </nav>
        <fieldset disabled={busy} className="space-y-4">
          {settingsTab === 'groups' ? <>
          <div className="reading-settings-block space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4>閱讀組別（{Object.keys(draft.groups).length} 組）</h4>
              <label>組數 <select className={control} value={Object.keys(draft.groups).length} onChange={e => {
                const count = Number(e.target.value);
                const groups = Object.fromEntries(Object.entries(draft.groups).slice(0, count));
                while (Object.keys(groups).length < count) groups[crypto.randomUUID()] = '';
                const members = Object.fromEntries(Object.entries(draft.members).map(([id, member]) =>
                  [id, Object.prototype.hasOwnProperty.call(groups, member.groupId) ? member : { ...member, groupId: '' }]));
                setDraft({ ...draft, groups, members });
              }}>{Array.from({ length: Math.max(30, Object.keys(draft.groups).length) + 1 }, (_, count) => <option key={count}>{count}</option>)}</select></label>
            </div>
            {Object.entries(draft.groups).map(([id, name], index) => <div key={id} className="flex items-center gap-2">
              <input className={control} aria-label={`第 ${index + 1} 個組名`} required maxLength={60} value={name} onChange={e => setDraft({ ...draft, groups: { ...draft.groups, [id]: e.target.value } })} />
              <span>{Object.values(draft.members).filter(member => member.groupId === id).length} 人</span>
              <button type="button" className="text-red-700" onClick={() => {
                const groups = { ...draft.groups }; delete groups[id];
                setDraft({ ...draft, groups, members: Object.fromEntries(Object.entries(draft.members).map(([studentId, member]) =>
                  [studentId, member.groupId === id ? { ...member, groupId: '' } : member])) });
              }}>移除</button>
            </div>)}
            <button type="button" className={control} onClick={() => setDraft({ ...draft, groups: { ...draft.groups, [crypto.randomUUID()]: '' } })}>新增組別</button>
          </div>
          <details className="reading-settings-block space-y-2">
            <summary>批次匯入權重</summary>
            <label className="block">貼上試算表資料（座號、權重）
              <textarea className="mt-1 block w-full rounded-lg border p-2" rows={3} value={weightInput}
                onChange={e => { setWeightInput(e.target.value); setWeightPreview(null); }} placeholder={'座號,權重\n01,2'} />
            </label>
            <input type="file" aria-label="匯入權重 CSV" accept=".csv,text/csv" onChange={async e => {
              const file = e.target.files?.[0];
              if (!file) return;
              if (file.size > 200000) { setError('請選擇 200 KB 以內的 CSV。'); return; }
              try { setWeightInput(await file.text()); setWeightPreview(null); setError(''); }
              catch { setError('無法讀取權重 CSV。'); }
            }} />
            <button type="button" className={control} onClick={() => {
              try { setWeightPreview(previewActivityWeights(weightInput, draft, students)); setError(''); }
              catch (failure) { setWeightPreview(null); setError((failure as Error).message); }
            }}>預覽權重</button>
            {weightPreview && <div className="space-y-2">
              <div className="reading-settings-table"><table>
                <thead><tr><th>座號</th><th>姓名</th><th>原權重</th><th>新權重</th></tr></thead>
                <tbody>{weightPreview.map(row => <tr key={row.id}><td>{row.seat}</td><td>{row.name}</td><td>{row.previous}</td><td>{row.weight}</td></tr>)}</tbody>
              </table></div>
              <button type="button" className={control} onClick={() => {
                const members = { ...draft.members };
                for (const { id, name, seat, weight } of weightPreview) {
                  members[id] = { groupId: '', ...members[id], name, seat, weight };
                }
                setDraft({ ...draft, members }); setWeightInput(''); setWeightPreview(null); setError('');
              }}>套用至表格</button>
            </div>}
          </details>
          <div className="reading-settings-table">
            <table className="w-full text-left text-sm"><thead><tr><th className="p-2">座號</th><th>姓名</th><th>閱讀組別</th><th>權重</th></tr></thead>
              <tbody>{students.map(student => {
                const member = draft.members[student.id] ?? { groupId: '', weight: 1, name: student.name, seat: String(student.studentNumber ?? '') };
                const change = (update: Partial<typeof member>) => {
                  setWeightPreview(null);
                  setDraft({ ...draft, members: { ...draft.members, [student.id]: { ...member, ...update } } });
                };
                return <tr key={student.id} className="border-t"><td className="p-2">{student.studentNumber}</td><td>{student.name}</td>
                  <td><select aria-label={`${student.name} 閱讀組別`} value={member.groupId} onChange={e => change({ groupId: e.target.value })}><option value="">未分組</option>{Object.entries(draft.groups).map(([id, name]) => <option key={id} value={id}>{name || '未命名組別'}</option>)}</select></td>
                  <td><select aria-label={`${student.name} 權重`} value={member.weight} onChange={e => change({ weight: Number(e.target.value) })}>{[1, 2, 3, 4, 5].map(weight => <option key={weight}>{weight}</option>)}</select></td></tr>;
              })}</tbody></table>
          </div>
          </> : <>
          <div className="reading-settings-block space-y-3">
          <h4>集點目標與排名</h4>
          <div className="flex flex-wrap gap-3">
            <label>達標門檻 <input className={`${control} w-28`} type="number" required min={1} max={1000000} value={draft.threshold} onChange={e => setDraft({ ...draft, threshold: Number(e.target.value) })} /></label>
            <label>排名方式 <select className={control} value={draft.ranking} onChange={e => setDraft({ ...draft, ranking: e.target.value as ActivityConfig['ranking'] })}><option value="total">各組加權總分</option><option value="average">每人平均分</option></select></label>
          </div>
          </div>
          <div className="reading-settings-block space-y-3"><h4>個人積分獎勵</h4>
          <div className="flex flex-wrap gap-3">{['第一名', '第二名', '其他組'].map((label, index) => <label key={label}>{label}獎勵 <input className={`${control} w-24`} type="number" required min={0} max={10000} value={draft.rewards[index]} onChange={e => {
            const rewards = [...draft.rewards] as ActivityConfig['rewards']; rewards[index] = Number(e.target.value); setDraft({ ...draft, rewards });
          }} /></label>)}</div>
          </div>
          <details className="reading-settings-block space-y-3" open={undefined}>
            <summary>進階設定</summary>
            <label className="block">學生端組員明細顯示權限 <select className={control} value={draft.studentDetails ?? 'points'}
              onChange={e => setDraft({ ...draft, studentDetails: e.target.value as ActivityConfig['studentDetails'] })}>
              <option value="hidden">隱藏組員明細，只顯示小組總分</option>
              <option value="points">顯示本組組員原始積分（預設）</option>
              <option value="weights">顯示本組組員原始積分及權重</option>
            </select></label>
            <p className="text-sm">本組組員明細權限在儲存後立即生效。</p>
          </details>
          </>}
          <button className="reading-primary">{busy ? '儲存中…' : '儲存閱讀設定'}</button>
        </fieldset>
        {error && <p role="alert" className="text-red-700">{error}</p>}
      </form>
    </div>}
  </main>;
}
