import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';

const configuredApi = import.meta.env.VITE_STUDENT_API_URL?.replace(/\/+$/, '');
export const studentApiUrl = configuredApi || (import.meta.env.DEV ? 'http://127.0.0.1:8787' : '');

export async function requestStudentApi(action: string, body: object = {}, token?: string) {
  if (!studentApiUrl) throw new Error('個人查詢尚未啟用。');
  const response = await fetch(`${studentApiUrl}/student/${action}`, {
    method: 'POST', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '暫時無法完成查詢。');
  return data;
}

type Standing = {
  name: string; studentNumber: string; rank: number; availablePoints: number; performanceTotal: number;
  growthThresholds?: number[];
  showRewardGuide?: boolean;
  topFive?: { rank: number; points: number }[];
};
type RewardCard = { name: string; desc: string; imageKey: string; imageFile: string };
type Guide = 'growth' | 'rewards';
const guideSessionKey = 'studentpoints.guide-session';
const formatPoints = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 }).format;

export function StudentLookup({ onBack, growthFor, renderGrowth, renderRewards, renderRecords }: {
  onBack: () => void;
  growthFor: (standing: Standing) => { name: string; image: string };
  renderGrowth: (standing: Standing, onBack: () => void) => React.ReactNode;
  renderRewards: (cards: RewardCard[] | null, onBack: () => void) => React.ReactNode;
  renderRecords?: (session: string, standing: Standing) => React.ReactNode;
}) {
  const [access, setAccess] = useState<{ token: string; standing: Standing } | null>(null);
  const [guide] = useState(() => new URLSearchParams(window.location.search).get('guide'));
  const [guideData, setGuideData] = useState<{ standing?: Standing; cards?: RewardCard[] | null }>();
  const [guideLoading, setGuideLoading] = useState(guide === 'growth' || guide === 'rewards');
  const guideChannel = useRef<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (guide !== 'growth' && guide !== 'rewards') return;
    let active = true;
    let session: { token: string; channel: string } | null = null;
    try { session = JSON.parse(sessionStorage.getItem(guideSessionKey) || 'null'); } catch { /* storage may be disabled */ }
    if (!session?.token || !session.channel) {
      setError('請先登入學生個人查詢，再開啟此頁。');
      setGuideLoading(false);
      return;
    }
    const channel = new BroadcastChannel(session.channel);
    channel.onmessage = () => {
      active = false;
      setGuideData(undefined);
      sessionStorage.removeItem(guideSessionKey);
      setError('請返回學生個人查詢，再開啟此頁。');
      setGuideLoading(false);
    };
    requestStudentApi(guide === 'growth' ? 'standing' : 'rewards', {}, session.token).then(data => {
      if (active) {
        setGuideData(guide === 'growth' ? { standing: data } : { cards: data.cards });
      }
    }).catch(failure => {
      if (active) setError(failure.message || '無法載入資料，請返回學生個人查詢。');
    }).finally(() => { if (active) setGuideLoading(false); });
    return () => { active = false; channel.close(); };
  }, [guide]);

  const closeAccess = () => {
    setAccess(null);
    if (!guideChannel.current) return;
    const channel = new BroadcastChannel(guideChannel.current);
    channel.postMessage('close');
    channel.close();
    guideChannel.current = null;
  };

  const openGuide = (page: Guide) => {
    if (!access) return;
    const tab = window.open('about:blank', '_blank');
    if (!tab) {
      setError('瀏覽器已封鎖新分頁，請允許此網站開啟新分頁。');
      return;
    }
    try {
      guideChannel.current ??= crypto.randomUUID();
      tab.sessionStorage.setItem(guideSessionKey, JSON.stringify({ token: access.token, channel: guideChannel.current }));
      tab.opener = null;
      const url = new URL(import.meta.env.BASE_URL, window.location.origin);
      url.search = new URLSearchParams({ mode: 'student', guide: page }).toString();
      tab.location.replace(url.href);
    } catch {
      tab.close();
      setError('無法開啟新分頁，請確認瀏覽器允許網站儲存資料。');
    }
  };
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    setBusy(true);
    setMessage('');
    setError('');
    try {
      if (access) {
        if (values.newCode !== values.confirmCode) throw new Error('兩次輸入的新查詢碼不同。');
        await requestStudentApi('change', { currentCode: values.currentCode, newCode: values.newCode }, access.token);
        closeAccess();
        setMessage('查詢碼已更新，請用新查詢碼登入。');
      } else {
        setAccess(await requestStudentApi('login', values));
      }
      form.reset();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '暫時無法完成查詢。');
    } finally {
      setBusy(false);
    }
  };
  const inputStyle = 'block w-full rounded-lg border border-slate-300 px-3 py-2';
  if (guide === 'growth' || guide === 'rewards') {
    const returnToLookup = () => {
      window.close();
      if (!window.closed) window.location.replace(`${import.meta.env.BASE_URL}?mode=student`);
    };
    if (guideData?.standing) return renderGrowth(guideData.standing, returnToLookup);
    if (guideData && 'cards' in guideData) return renderRewards(guideData.cards, returnToLookup);
    return <main className="mx-auto max-w-lg space-y-4 px-4 py-10">
      <p role={error ? 'alert' : 'status'}>{guideLoading ? '載入中…' : error}</p>
      <button type="button" onClick={returnToLookup} className="font-semibold text-emerald-900">返回學生查詢</button>
    </main>;
  }

  const growth = access ? growthFor(access.standing) : null;
  const form = studentApiUrl && <form key={access ? 'change' : 'login'} onSubmit={submit} className="space-y-3">
    {access ? <>
      <label className="block">目前查詢碼<input className={inputStyle} name="currentCode" type="password" autoComplete="current-password" maxLength={64} required /></label>
      <label className="block">新查詢碼（5–64 位英數字、連字號或底線）<input className={inputStyle} name="newCode" type="password" autoComplete="new-password" minLength={5} maxLength={64} required /></label>
      <label className="block">再次輸入新查詢碼<input className={inputStyle} name="confirmCode" type="password" autoComplete="new-password" maxLength={64} required /></label>
    </> : <>
      <label className="block">班級代碼<input className={inputStyle} name="classCode" autoComplete="off" maxLength={32} required /></label>
      <label className="block">座號<input className={inputStyle} name="seat" autoComplete="off" inputMode="numeric" maxLength={32} required /></label>
      <label className="block">專屬查詢碼<input className={inputStyle} name="code" type="password" autoComplete="current-password" maxLength={64} required /></label>
    </>}
    <button disabled={busy} className="rounded-lg bg-emerald-800 px-4 py-2 text-white disabled:opacity-60">{busy ? '處理中…' : access ? '更新查詢碼' : '查詢'}</button>
  </form>;
  if (access && growth) {
    const { standing } = access;
    return <main className="min-h-screen bg-[#eff5f0] px-4 py-6 text-[#153b29] sm:px-8 sm:py-10">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex items-center justify-between gap-3 border-b-2 border-emerald-200 pb-4">
          <h1 className="text-2xl font-black sm:text-4xl">學生個人查詢</h1>
          <button type="button" disabled={busy} onClick={() => { closeAccess(); setError(''); }}
            className="rounded-lg bg-emerald-900 px-4 py-2 font-bold text-white">登出</button>
        </header>
        <section className="grid items-center gap-4 rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] sm:p-7">
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="break-words text-2xl font-black sm:text-3xl">{standing.studentNumber} 號　{standing.name}</h2>
              <span className="rounded-lg bg-[#dceadd] px-3 py-1 text-sm font-bold">{growth.name}</span>
            </div>
            <dl className="grid grid-cols-3 gap-2 text-center">
              {[
                ['可兌換', formatPoints(standing.availablePoints)],
                ['累積表現', formatPoints(standing.performanceTotal)],
                ['個人排名', `第 ${standing.rank} 名`]
              ].map(([label, value]) => <div key={label} className="min-w-0 rounded-xl bg-[#e6efe4] px-1 py-3">
                <dt className="text-xs font-bold sm:text-base">{label}</dt>
                <dd className="mt-1 break-words text-lg font-black tabular-nums sm:text-3xl">{value}</dd>
              </div>)}
            </dl>
          </div>
          <img className="mx-auto h-40 w-full object-contain sm:h-56" src={growth.image} alt={growth.name} />
        </section>
        <div className={`grid gap-2 ${standing.showRewardGuide === false ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
          {renderRecords?.(access.token, standing)}
          {([['growth', '成長圖鑑'], ['rewards', '獎卡說明']] as const).filter(([page]) => page === 'growth' || standing.showRewardGuide !== false).map(([page, label]) =>
            <button key={page} type="button" onClick={() => openGuide(page)} aria-label={`${label}（在新分頁開啟）`}
              className="flex items-center justify-center gap-2 rounded-xl border border-emerald-900 bg-white px-4 py-2.5 font-bold hover:bg-emerald-50">
              {label}<ExternalLink className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        <section aria-labelledby="student-top-five" className="space-y-3 border-y-2 border-emerald-200 py-4">
          <h2 id="student-top-five" className="text-xl font-black sm:text-2xl">累積表現前五名</h2>
          {standing.topFive?.length ? <ol className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {standing.topFive.map(({ rank, points }, index) => <li key={index} className="rounded-xl bg-[#e1ecdf] px-2 py-3 text-center">
              <div className="text-sm font-bold">第 {rank} 名</div>
              <div className="mt-1 text-2xl font-black tabular-nums">{formatPoints(points)}</div>
            </li>)}
          </ol> : <p className="text-sm text-slate-600">目前沒有可顯示的排名。</p>}
        </section>
        <details className="rounded-xl border border-emerald-200 bg-white px-4 py-3">
          <summary className="cursor-pointer font-bold">更改專屬查詢碼</summary>
          <div className="pt-4">{form}</div>
        </details>
        {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      </div>
    </main>;
  }
  return <main className="mx-auto min-h-screen max-w-lg p-4 sm:p-8">
    <section className="space-y-4 rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm">
      <button type="button" disabled={busy} onClick={onBack} className="text-sm text-emerald-800">返回首頁</button>
      <h1 className="text-xl font-bold">學生個人查詢</h1>
      {!studentApiUrl && <p className="text-sm text-slate-600" role="status">個人查詢尚未啟用。</p>}
      {form}
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      {message && <p className="text-sm text-emerald-800" role="status">{message}</p>}
    </section>
  </main>;
}

export function IssueStudentCode({ classId, studentId, getToken }: {
  classId: string;
  studentId: string;
  getToken: () => Promise<string>;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function issue() {
    if (!window.confirm('產生新的專屬查詢碼後，這位學生的舊碼會失效。確定繼續？')) return;
    setBusy(true);
    setCode('');
    setError('');
    try {
      const data = await requestStudentApi('issue', { classId, studentId }, await getToken());
      setCode(data.code);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '無法設定查詢碼。');
    } finally {
      setBusy(false);
    }
  }
  return <div className="shrink-0 space-y-2 border-b border-slate-100 p-3">
    <button type="button" disabled={busy} onClick={issue} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm">{busy ? '處理中…' : '發放或重設專屬查詢碼'}</button>
    {code && <label className="block text-sm">請私下交給學生<input readOnly value={code} onFocus={event => event.target.select()} className="block w-full rounded border border-slate-300 p-1 font-mono" /></label>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </div>;
}
