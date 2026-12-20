import React, { useEffect, useMemo, useState } from 'react';
import { doc, onSnapshot, type DocumentSnapshot, type Firestore, type QueryDocumentSnapshot } from 'firebase/firestore';
import { Settings, X } from 'lucide-react';
import { activityStore } from './activityStore';
import { newActivityConfig, parseActivityInput, previewActivityInput, rankActivityGroups, READING_ACTIVITY, type ActivityConfig, type ActivityRound } from './activityModel';

type Student = { id: string; name: string; studentNumber?: string | number };
const control = 'rounded-lg border border-emerald-200 bg-white px-3 py-2 text-sm';

export default function ReadingPage({ db, namespace, classId, className, teacherId, students, backupUrl }: {
  db: Firestore; namespace: string; classId: string; className: string; teacherId: string; students: Student[]; backupUrl: string;
}) {
  const store = useMemo(() => activityStore(db, namespace, classId, READING_ACTIVITY), [db, namespace, classId]);
  const [active, setActive] = useState<{ roundId: string; nextConfig: ActivityConfig } | null | undefined>(undefined);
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
  const [notice, setNotice] = useState('');
  const fail = () => setError('無法讀取閱讀活動。請確認網路及測試環境的 Firestore 規則。');
  useEffect(() => onSnapshot(store.activity, snapshot => setActive(snapshot.exists() ? snapshot.data() as typeof active : null), fail), [store]);
  useEffect(() => {
    if (!active?.roundId) return;
    return onSnapshot(doc(store.rounds, active.roundId), setRoundSnapshot, fail);
  }, [store, active?.roundId]);
  const round = roundSnapshot?.id === active?.roundId && roundSnapshot?.exists()
    ? roundSnapshot.data() as ActivityRound
    : null;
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
  async function backup(roundId: string, block: 'settings' | 'events' | 'settlements', batchId?: string) {
    await run(async () => {
      setNotice('');
      const saved = await store.getRound(roundId);
      if (!saved) throw new Error('找不到要備份的輪次。');
      let rows: unknown[][];
      if (block === 'settings') {
        rows = Object.entries(saved.config.members).map(([id, member]) => [
          `${roundId}-${id}`, member.seat, id, saved.config.groups[member.groupId], member.weight, READING_ACTIVITY, saved.number
        ]);
      } else if (block === 'events') {
        const batch = await store.getBatch(roundId, batchId);
        if (!batch) throw new Error('找不到要備份的批次。');
        rows = batch.events.map(row => [row.eventId, batch.createdAt.toDate().toISOString(), READING_ACTIVITY,
          saved.number, batchId, row.seat, row.studentId, row.groupName, row.base, row.weight, row.amount, batch.reverted ? '已撤銷' : '有效']);
      } else {
        const settlement = await store.getSettlement(roundId);
        if (!settlement) throw new Error('找不到要備份的結算。');
        rows = settlement.groups.map(group => [`${roundId}-${group.id}`, settlement.createdAt.toDate().toISOString(),
          READING_ACTIVITY, saved.number, roundId, group.name, JSON.stringify(settlement.recipients.filter(member => member.groupId === group.id)),
          group.total, group.rank, group.reward, settlement.status === 'reversed' ? '已撤銷' : '已發放']);
      }
      for (let start = 0; start < rows.length; start += 150) {
        const response = await fetch(backupUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
          body: JSON.stringify({ action: 'reading_backup', classId, className, teacherId, block, rows: rows.slice(start, start + 150) }) });
        const receipt = await response.json().catch(() => null);
        if (!response.ok || receipt?.ok !== true || receipt.count !== Math.min(150, rows.length - start)) {
          throw new Error(receipt?.error || '試算表未確認寫入，請檢查 Apps Script 部署後重試。');
        }
      }
      setNotice(`試算表已確認備份 ${rows.length} 筆。`);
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
    if (active.roundId !== previewRound) { setError('目前輪次已變更，請重新核對匯入。'); return; }
    setBusy(true);
    setError('');
    try {
      await store.importBatch(active.roundId, batchId, parseActivityInput(input), preview);
      sessionStorage.removeItem(`reading-import:${classId}:${active.roundId}`);
      setShowImport(false); setInput(''); setPreview(null);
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
      const members = Object.fromEntries(Object.entries(draft.members).flatMap(([id, member]) => {
        const student = roster.get(id);
        return student ? [[id, { ...member, groupId: groups[member.groupId] ? member.groupId : '', name: student.name, seat: String(student.studentNumber ?? '') }]] : [];
      }));
      await store.saveConfig({ ...draft, groups, members });
      setDraft(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '儲存設定失敗。'); }
    finally { setBusy(false); }
  }
  return <main className="mx-auto w-full max-w-5xl space-y-4 p-4">
    <section className="forest-surface rounded-2xl border border-emerald-100 bg-white/95 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-emerald-950">閱讀積分</h2>
        <button type="button" className={control} disabled={active === undefined || (!!active && !round)} onClick={() => {
          setError(''); setDraft(structuredClone(active?.nextConfig ?? newActivityConfig()));
        }}><Settings className="mr-2 inline h-4 w-4" />閱讀設定</button>
      </div>
      <p className="mt-3">第 {round?.number ?? 1} 輪　全班集點 {total}／{threshold} 分　{total >= threshold ? '已達標' : `尚差 ${threshold - total} 分`}</p>
      <progress className="mt-2 h-3 w-full accent-emerald-700" aria-label="全班閱讀進度" value={Math.min(total, threshold)} max={threshold} />
      <div className="mt-3 flex flex-wrap gap-2">
        <button className={control} disabled={busy || round?.status !== 'open'} onClick={() => { setShowImport(!showImport); setError(''); }}>批次匯入</button>
        <button className={control} disabled={busy || !active} onClick={() => history ? setHistory(null) : void loadHistory()}>歷程與復原</button>
        <button className={control} disabled={busy || !active} onClick={() => past ? setPast(null) : void loadPast()}>歷屆輪次</button>
        {!!backupUrl && !!active && <button className={control} disabled={busy} onClick={() => backup(active.roundId, 'settings')}>備份本輪設定</button>}
        {round?.status === 'settled' && <button className={control} disabled={busy} onClick={() => {
          if (window.confirm('確定撤銷本輪全部閱讀獎勵？')) void run(() => store.reverseSettlement(active.roundId));
        }}>撤銷結算</button>}
        {round && ['settled', 'reversed'].includes(round.status) && <button className={control} disabled={busy} onClick={() => {
          if (window.confirm('確定套用預存設定並開始下一輪？')) void run(async () => {
            await store.nextRound(active.roundId); setPreview(null); setHistory(null); setPast(null); setShowImport(false);
          });
        }}>開啟下一輪</button>}
      </div>
    </section>
    {round?.status === 'ready' && <section className="space-y-3 rounded-xl border border-emerald-200 bg-white p-4">
      <h3 className="font-bold">已達標・結算預覽</h3>
      <ul className="space-y-2">{rankings.map(group => <li key={group.id}>
        <strong>第 {group.rank} 名　{group.name}　每人 +{group.reward} 分</strong>
        <p className="text-sm text-slate-600">{Object.values(round.config.members).filter(member => member.groupId === group.id).map(member => `${member.seat} ${member.name}`).join('、')}</p>
      </li>)}</ul>
      <button className="rounded-lg bg-emerald-800 px-4 py-2 text-white" disabled={busy} onClick={() => {
        if (window.confirm('確定將預覽中的獎勵加入原有個人積分？')) void run(() => store.settle(active.roundId, teacherId, round));
      }}>確認結算</button>
    </section>}
    {past && <section className="space-y-2 rounded-xl border bg-white p-4">
      <h3 className="font-bold">歷屆輪次</h3>
      {past.map(item => {
        const previous = round && item.id === active?.roundId ? round : item.data() as ActivityRound;
        const status = { open: '集點中', ready: '待結算', settled: '已發放', reversed: '已撤銷' }[previous.status];
        return <details key={item.id} className="rounded border p-2"><summary>第 {previous.number} 輪 · {previous.total} 分 · {status}</summary>
          {rankActivityGroups(previous).map(group => <p key={group.id} className="text-sm">{group.name} · 第 {group.rank} 名 · {group.total} 分 · 每人獎勵 {group.reward} 分</p>)}
          <button className={control} disabled={busy} onClick={() => loadHistory(false, item.id)}>查看本輪明細</button>
          {!!backupUrl && <button className={control} disabled={busy} onClick={() => backup(item.id, 'settings')}>備份本輪設定</button>}
          {!!backupUrl && ['settled', 'reversed'].includes(previous.status) && <button className={control} disabled={busy} onClick={() => backup(item.id, 'settlements')}>備份結算</button>}
        </details>;
      })}
      {morePast && <button className={control} disabled={busy} onClick={() => loadPast(true)}>載入更多輪次</button>}
    </section>}
    {showImport && round && <section className="space-y-3 rounded-xl border bg-white p-4">
      <label className="block">貼上座號與基礎分數，或選擇 CSV 檔
        <textarea rows={5} className="mt-2 block w-full rounded border p-2" value={input} disabled={busy} onChange={e => { setInput(e.target.value); setPreview(null); }} placeholder={'座號,基礎分數\n01,2'} />
      </label>
      <input type="file" aria-label="匯入閱讀 CSV" accept=".csv,text/csv" disabled={busy} onChange={async e => {
        const file = e.target.files?.[0]; if (!file) return;
        if (file.size > 200000) { setError('請選擇 200 KB 以內的 CSV。'); return; }
        setInput(await file.text()); setPreview(null);
      }} />
      <button className={control} disabled={busy || round.status !== 'open'} onClick={() => {
        setError('');
        try {
          const checked = previewActivityInput(parseActivityInput(input), round.config, students);
          const key = `reading-import:${classId}:${active.roundId}`;
          const signature = JSON.stringify(checked);
          const pending = JSON.parse(sessionStorage.getItem(key) ?? 'null');
          const id = pending?.signature === signature ? pending.id : crypto.randomUUID();
          sessionStorage.setItem(key, JSON.stringify({ signature, id }));
          setPreview(checked); setBatchId(id); setPreviewRound(active.roundId);
        }
        catch (failure) { setPreview(null); setError((failure as Error).message); }
      }}>核對匯入</button>
      {preview && <div className="space-y-2 overflow-x-auto">
        <table className="w-full text-left text-sm"><thead><tr>{['座號', '組別', '基礎分數', '權重', '換算分數'].map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{preview.map(row => <tr key={row.studentId}><td>{row.seat}</td><td>{round.config.groups[row.groupId]}</td><td>{row.base}</td><td>{row.weight}</td><td>{row.amount}</td></tr>)}</tbody></table>
        <p className="text-sm">{Object.entries(round.config.groups).map(([id, name]) => {
          const sum = preview.filter(row => row.groupId === id).reduce((n, row) => n + Math.round(row.amount * 10), 0);
          return sum ? `${name} +${sum / 10} 分` : '';
        }).filter(Boolean).join('、')}　全班 +{preview.reduce((n, row) => n + Math.round(row.amount * 10), 0) / 10} 分</p>
        <button className="rounded-lg bg-emerald-800 px-4 py-2 text-white" disabled={busy || round.status !== 'open'} onClick={commitImport}>確認匯入</button>
      </div>}
    </section>}
    {history && <section className="space-y-2 rounded-xl border bg-white p-4">
      <h3 className="font-bold">{historyRound === active?.roundId ? '本輪匯入歷程' : '歷屆匯入歷程'}</h3>
      {!history.length && <p>本輪尚無匯入。</p>}
      {history.map(batch => <details key={batch.id} className="rounded border p-2">
        <summary>{batch.data().createdAt?.toDate().toLocaleString('zh-TW')} · {batch.data().events.length} 筆 {batch.data().reverted ? '· 已復原' : ''}</summary>
        <ul className="my-2 text-sm">{batch.data().events.map(row => <li key={row.eventId}>{row.seat} 號 · {row.groupName} · {row.base} × {row.weight} = {row.amount}</li>)}</ul>
        {historyRound === active?.roundId && !batch.data().reverted && ['open', 'ready'].includes(round?.status) && <button className={control} disabled={busy} onClick={() => undo(batch.id)}>復原這一批</button>}
        {!!backupUrl && <button className={control} disabled={busy} onClick={() => backup(historyRound, 'events', batch.id)}>備份這一批</button>}
      </details>)}
      {more && <button className={control} disabled={busy} onClick={() => loadHistory(true, historyRound)}>載入更多</button>}
    </section>}
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {Object.entries(round?.config.groups ?? {}).map(([id, name]) => {
        const group = rankings.find(entry => entry.id === id);
        const members = Object.values(round.config.members).filter(member => member.groupId === id);
        return <article key={id} className="rounded-xl border border-emerald-100 bg-white/95 p-4">
          <h3 className="font-bold">{name}{group && ` · 第 ${group.rank} 名`}</h3>
          <p>{round.totals[id] ?? 0} 分 · {members.length} 人
            {group && round.config.ranking === 'average' && ` · 平均 ${(group.total / group.count).toFixed(2)} 分`}</p>
          <p className="text-sm text-slate-600">{members.map(member => member.name).join('、') || '尚未分配組員'}</p>
        </article>;
      })}
    </div>
    {error && !draft && <p role="alert" className="text-red-700">{error}</p>}
    {notice && <p role="status" className="text-emerald-800">{notice}</p>}
    {draft && <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
      <form role="dialog" aria-label="閱讀設定" aria-modal="true" onSubmit={save} className="max-h-[90vh] w-full max-w-3xl space-y-4 overflow-auto rounded-2xl bg-white p-5">
        <div className="flex items-center justify-between"><h3 className="text-lg font-bold">閱讀設定</h3>
          <button type="button" aria-label="關閉閱讀設定" disabled={busy} onClick={() => { setDraft(null); setError(''); }}><X /></button></div>
        {round?.started && <p className="text-sm text-slate-600">本輪已開始集點，儲存的修改會在下一輪生效。</p>}
        <fieldset disabled={busy} className="space-y-4">
          <div className="space-y-2">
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
          <div className="max-h-60 overflow-auto rounded-lg border">
            <table className="w-full text-left text-sm"><thead><tr><th className="p-2">座號</th><th>姓名</th><th>閱讀組別</th><th>權重</th></tr></thead>
              <tbody>{students.map(student => {
                const member = draft.members[student.id] ?? { groupId: '', weight: 1, name: student.name, seat: String(student.studentNumber ?? '') };
                const change = (update: Partial<typeof member>) => setDraft({ ...draft, members: { ...draft.members, [student.id]: { ...member, ...update } } });
                return <tr key={student.id} className="border-t"><td className="p-2">{student.studentNumber}</td><td>{student.name}</td>
                  <td><select aria-label={`${student.name} 閱讀組別`} value={member.groupId} onChange={e => change({ groupId: e.target.value })}><option value="">未分組</option>{Object.entries(draft.groups).map(([id, name]) => <option key={id} value={id}>{name || '未命名組別'}</option>)}</select></td>
                  <td><select aria-label={`${student.name} 權重`} value={member.weight} onChange={e => change({ weight: Number(e.target.value) })}>{[1, 2, 3, 4, 5].map(weight => <option key={weight}>{weight}</option>)}</select></td></tr>;
              })}</tbody></table>
          </div>
          <div className="flex flex-wrap gap-3">
            <label>達標門檻 <input className={`${control} w-28`} type="number" required min={1} max={1000000} value={draft.threshold} onChange={e => setDraft({ ...draft, threshold: Number(e.target.value) })} /></label>
            <label>排名方式 <select className={control} value={draft.ranking} onChange={e => setDraft({ ...draft, ranking: e.target.value as ActivityConfig['ranking'] })}><option value="total">各組加權總分</option><option value="average">每人平均分</option></select></label>
          </div>
          <div className="flex flex-wrap gap-3">{['第一名', '第二名', '其他組'].map((label, index) => <label key={label}>{label}獎勵 <input className={`${control} w-24`} type="number" required min={0} max={10000} value={draft.rewards[index]} onChange={e => {
            const rewards = [...draft.rewards] as ActivityConfig['rewards']; rewards[index] = Number(e.target.value); setDraft({ ...draft, rewards });
          }} /></label>)}</div>
          <button className="rounded-lg bg-emerald-800 px-4 py-2 text-white">{busy ? '儲存中…' : '儲存閱讀設定'}</button>
        </fieldset>
        {error && <p role="alert" className="text-red-700">{error}</p>}
      </form>
    </div>}
  </main>;
}
