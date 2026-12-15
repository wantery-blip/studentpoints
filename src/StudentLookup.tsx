import React, { useState } from 'react';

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

type Standing = { name: string; studentNumber: string; rank: number; availablePoints: number; performanceTotal: number };

export function StudentLookup({ onBack, renderRecords }: {
  onBack: () => void;
  renderRecords?: (session: string, standing: Standing) => React.ReactNode;
}) {
  const [access, setAccess] = useState<{ token: string; standing: Standing } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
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
        setAccess(null);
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
  return <main className="mx-auto min-h-screen max-w-lg p-4 sm:p-8">
    <section className="space-y-4 rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm">
      <button type="button" disabled={busy} onClick={onBack} className="text-sm text-emerald-800">返回首頁</button>
      <h1 className="text-xl font-bold">學生個人查詢</h1>
      {!studentApiUrl && <p className="text-sm text-slate-600" role="status">個人查詢尚未啟用。</p>}
      {access && <div className="space-y-2">
        <h2 className="font-bold">{access.standing.studentNumber} 號　{access.standing.name}</h2>
        <dl className="grid grid-cols-3 gap-2 rounded-xl bg-emerald-50 p-3 text-center">
          <div><dt>可兌換</dt><dd>{Number(access.standing.availablePoints.toFixed(2))}</dd></div>
          <div><dt>累積表現</dt><dd>{Number(access.standing.performanceTotal.toFixed(2))}</dd></div>
          <div><dt>個人排名</dt><dd>{access.standing.rank}</dd></div>
        </dl>
        {renderRecords?.(access.token, access.standing)}
        <button type="button" disabled={busy} onClick={() => { setAccess(null); setError(''); }} className="text-sm text-emerald-800">登出學生查詢</button>
      </div>}
      {studentApiUrl && <form key={access ? 'change' : 'login'} onSubmit={submit} className="space-y-3">
        {access ? <>
          <h2 className="font-bold">更改專屬查詢碼</h2>
          <label className="block">目前查詢碼<input className={inputStyle} name="currentCode" type="password" autoComplete="current-password" maxLength={64} required /></label>
          <label className="block">新查詢碼（16–64 位英數字、連字號或底線）<input className={inputStyle} name="newCode" type="password" autoComplete="new-password" minLength={16} maxLength={64} required /></label>
          <label className="block">再次輸入新查詢碼<input className={inputStyle} name="confirmCode" type="password" autoComplete="new-password" maxLength={64} required /></label>
        </> : <>
          <label className="block">班級代碼<input className={inputStyle} name="classCode" autoComplete="off" maxLength={32} required /></label>
          <label className="block">座號<input className={inputStyle} name="seat" autoComplete="off" inputMode="numeric" maxLength={32} required /></label>
          <label className="block">專屬查詢碼<input className={inputStyle} name="code" type="password" autoComplete="current-password" maxLength={64} required /></label>
        </>}
        <button disabled={busy} className="rounded-lg bg-emerald-800 px-4 py-2 text-white disabled:opacity-60">{busy ? '處理中…' : access ? '更新查詢碼' : '查詢'}</button>
      </form>}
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
