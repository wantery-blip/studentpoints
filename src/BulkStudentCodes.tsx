import React, { useMemo, useState } from 'react';
import { requestStudentApi } from './StudentLookup';

type Student = { id: string; studentNumber: string; name: string };
type Issued = Student & { code: string };

export function BulkStudentCodes({ students, classId, className, getToken }: {
  students: Student[]; classId: string; className: string; getToken: () => Promise<string>;
}) {
  const [paste, setPaste] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<{ issued: Issued[]; skipped: string[]; classCode: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => {
    const errors: string[] = [];
    const rows: (Student & { code?: string })[] = [];
    if (!paste.trim()) return { rows: students as (Student & { code?: string })[], errors };
    const seen = new Set<string>();
    paste.trim().split(/\r?\n/).forEach((line, index) => {
      const [seat, name, code, extra] = line.trim().split(/[\s,，]+/);
      const matches = students.filter(student => String(student.studentNumber) === seat && student.name === name);
      if (matches.length !== 1 || extra || (code && !/^[A-Za-z0-9_-]{5,64}$/.test(code))) {
        errors.push(`第 ${index + 1} 行資料不符或查詢碼格式錯誤。`);
        return;
      }
      if (seen.has(matches[0].id)) { errors.push(`第 ${index + 1} 行重複學生。`); return; }
      seen.add(matches[0].id);
      rows.push({ ...matches[0], ...(code ? { code } : {}) });
    });
    return { rows, errors };
  }, [paste, students]);
  const chosen = parsed.rows.filter(row => selected.includes(row.id));
  async function issue(mode: 'generate' | 'reset') {
    if (!chosen.length || parsed.errors.length || busy) return;
    if (mode === 'reset' && !window.confirm(`確定重設選取的 ${chosen.length} 位學生？舊查詢碼與登入將立即失效。`)) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const data = await requestStudentApi('bulk', {
        classId, mode,
        students: chosen.map(({ id, studentNumber, name, code }) => ({ id, studentNumber: String(studentNumber), name, ...(code ? { code } : {}) }))
      }, await getToken());
      setResult(data);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '無法批次發碼。請重新核對後再試。');
    } finally { setBusy(false); }
  }
  function printList() {
    if (!result?.issued.length) return;
    const popup = window.open('', '_blank', 'width=800,height=700');
    if (!popup) { setError('請允許彈出視窗以列印發碼清單。'); return; }
    const doc = popup.document;
    doc.title = className + ' 發碼清單';
    const style = doc.createElement('style');
    style.textContent = 'body{font-family:system-ui;padding:24px}article{border:1px dashed #888;padding:14px;break-inside:avoid;margin:8px 0}p{margin:5px}strong{font-size:22px;letter-spacing:2px}button{padding:10px}@media print{button{display:none}}';
    doc.head.append(style);
    const print = doc.createElement('button');
    print.textContent = '列印發碼清單';
    print.onclick = () => popup.print();
    doc.body.append(print);
    for (const row of result.issued) {
      const article = doc.createElement('article');
      for (const text of [className, `${row.studentNumber} 號　${row.name}`, `班級代碼：${result.classCode}`]) {
        const p = doc.createElement('p'); p.textContent = text; article.append(p);
      }
      const code = doc.createElement('strong'); code.textContent = row.code; article.append(code);
      doc.body.append(article);
    }
  }
  return <section className="space-y-3">
    <p className="text-sm text-slate-600">查詢碼至少 5 位，可用英文字母、數字、連字號或底線。自動產生 6 位，略過容易混淆的字元。</p>
    <label className="block text-sm">貼上座號、姓名，可加第三欄自訂查詢碼。留白可選全班。
      <textarea disabled={busy} value={paste} onChange={event => { setPaste(event.target.value); setSelected([]); }}
        placeholder={'1 王小明\n2 李小華 abc_2'} rows={4} className="mt-1 block w-full rounded border p-2" />
    </label>
    {parsed.errors.map(message => <p key={message} role="alert" className="text-sm text-red-700">{message}</p>)}
    <div className="flex flex-wrap gap-3 text-sm">
      <button type="button" disabled={busy} onClick={() => setSelected(parsed.rows.map(row => row.id))}>全選</button>
      <button type="button" disabled={busy} onClick={() => setSelected([])}>清除選取</button>
      <span>已選 {chosen.length} 人</span>
    </div>
    <div className="max-h-48 overflow-y-auto rounded border">
      {parsed.rows.map(row => <label key={row.id} className="flex items-center gap-2 border-b p-2">
        <input type="checkbox" disabled={busy} checked={selected.includes(row.id)} onChange={event => setSelected(ids => event.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} />
        <span>{row.studentNumber} 號　{row.name}</span>
      </label>)}
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy || !chosen.length || !!parsed.errors.length || chosen.length > 100} onClick={() => issue('generate')} className="rounded-lg bg-emerald-800 px-3 py-2 text-white disabled:opacity-50">批次產生</button>
      <button type="button" disabled={busy || !chosen.length || !!parsed.errors.length || chosen.length > 100} onClick={() => issue('reset')} className="rounded-lg border border-red-300 px-3 py-2 text-red-700 disabled:opacity-50">批次重設</button>
    </div>
    <p className="text-xs text-slate-500">批次產生只處理尚未設定的學生；批次重設會更新選取學生的查詢碼。每次最多 100 人。</p>
    {busy && <p role="status">處理中，請保持視窗開啟…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {result && <div className="space-y-2">
      <p role="status">已發碼 {result.issued.length} 人，保留既有查詢碼 {result.skipped.length} 人。</p>
      {!!result.issued.length && <>
        <p className="text-sm">請先列印或抄下清單。關閉視窗後，需重設才能再次取得查詢碼。</p>
        <button type="button" onClick={printList} className="rounded border px-3 py-2">列印發碼清單</button>
        <table className="w-full text-left text-sm"><thead><tr><th>座號</th><th>姓名</th><th>專屬查詢碼</th></tr></thead><tbody>
          {result.issued.map(row => <tr key={row.id}><td>{row.studentNumber}</td><td>{row.name}</td><td className="font-mono">{row.code}</td></tr>)}
        </tbody></table>
      </>}
    </div>}
  </section>;
}
