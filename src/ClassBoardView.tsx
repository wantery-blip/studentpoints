import React, { useEffect, useMemo, useState } from 'react';
import { doc, onSnapshot, type Firestore } from 'firebase/firestore';
import { classScoreRefs } from './classScoreStore';
import { formatClassScore, taiwanDateKey } from './classScoreMath';
import type { ClassScoreDay, RoutineItem } from './classScoreTypes';

export default function ClassBoardView({ db, namespace, classId }: { db: Firestore; namespace: string; classId: string }) {
  const refs = useMemo(() => classScoreRefs(db, namespace, classId), [db, namespace, classId]);
  const [date, setDate] = useState(taiwanDateKey);
  const [title, setTitle] = useState('');
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<RoutineItem[]>([]);
  const [day, setDay] = useState<ClassScoreDay>();
  const [error, setError] = useState('');
  useEffect(() => {
    const timer = window.setInterval(() => setDate(taiwanDateKey()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const fail = () => setError('需要班級教師權限才能開啟投影頁。');
    const listeners = [
      onSnapshot(refs.room, snap => snap.exists() ? setTitle(snap.data().name || '') : fail(), fail),
      onSnapshot(refs.state, snap => setTotal(snap.data()?.total ?? 0), fail),
      onSnapshot(refs.templates, snap => setItems(snap.docs.map(row => ({ ...row.data(), id: row.id }) as RoutineItem).sort((a, b) => a.order - b.order)), fail),
      onSnapshot(doc(refs.days, date), snap => setDay(snap.data() as ClassScoreDay), fail)
    ];
    return () => listeners.forEach(unsubscribe => unsubscribe());
  }, [refs, date]);
  if (error) return <div className="mx-auto max-w-xl px-4 py-12"><p role="alert" className="class-score-alert rounded-2xl border p-6 text-center font-bold">{error}</p></div>;
  if (!title) return <div className="mx-auto max-w-xl px-4 py-12"><p role="status" className="class-score-card rounded-2xl border p-6 text-center font-bold">載入全班分數中…</p></div>;
  const entries = day?.date === date ? day.items : [];
  const progress = new Map(entries.map(item => [item.itemId, item]));
  const today = items.filter(item => item.enabled && (item.scope === 'daily' || item.effectiveDate === date));
  const completed = today.filter(item => progress.get(item.id)?.committed).length;
  const todayDelta = entries.reduce((sum, row) => sum + row.committedDelta + row.adjustmentDelta, 0);
  const signed = (value: number) => (value > 0 ? '+' : '') + formatClassScore(value);
  return <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6 sm:py-10">
    <h1 className="class-board-title rounded-2xl border px-5 py-3 text-center text-2xl font-bold sm:text-4xl">{title} · 全班榮譽積分</h1>
    <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
      <section className="class-score-card rounded-3xl border px-6 py-8 text-center lg:col-span-5">
        <h2 className="text-xl font-bold">全班累積總分</h2>
        <p className="text-[clamp(4rem,9vw,7.5rem)] font-black leading-tight tabular-nums">{formatClassScore(total)}</p>
        <p className="text-lg font-bold">今日進度 {completed}/{today.length} ・ 今日累計 {signed(todayDelta)}</p>
      </section>
      <section className="class-score-card rounded-3xl border px-6 py-5 lg:col-span-7">
        <h2 className="mb-3 text-xl font-bold">今日固定項目</h2>
        {!today.length && <p className="border-t border-[var(--forest-line)] py-4 text-lg font-bold">目前沒有設定今日固定項目。</p>}
        {today.map(item => {
          const row = progress.get(item.id);
          return <div key={item.id} className="flex items-center justify-between gap-4 border-t border-[var(--forest-line)] py-4 text-lg font-bold sm:text-2xl">
            <span>{item.title}</span><span className={`shrink-0 rounded-full border px-3 py-1 ${row?.committed ? 'class-score-complete' : 'class-score-pending'}`}>
              {row?.committed ? `已完成 ${signed(row.committedDelta + row.adjustmentDelta)}` : '未完成'}</span>
          </div>;
        })}
      </section>
    </div>
  </main>;
}
