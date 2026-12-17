import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { ScoreEntry } from './scoreBatches';

type Student = { id: string; name: string; studentNumber?: string | number };
type ImportedRow = { rawLine: string; seat: string; change: string; reason: string; error?: string };
type ScoreImportRow = ImportedRow & { selected: boolean };
type Props = {
  students: Student[];
  normalizeSeatNumber: (seat: unknown) => string;
  onConfirm: (entries: ScoreEntry[]) => Promise<boolean>;
  onClose: () => void;
  notify: (message: string, type: 'error') => void;
};

// Future Excel and image readers can also produce these rows before matching seats.
function parseDelimited(text: string, delimiter: string) {
  const rows: { fields: string[]; rawLine: string; error?: string }[] = [];
  let fields: string[] = [];
  let value = '';
  let quoted = false;
  let closedQuote = false;
  let malformed = false;
  let start = 0;
  for (let index = 0; index <= text.length; index++) {
    const char = text[index];
    if (quoted && char !== undefined) {
      if (char === '"' && text[index + 1] === '"') {
        value += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        value += char;
      }
    } else if (char === '\n' || char === undefined) {
      fields.push(value.trim());
      const rawLine = text.slice(start, index);
      if (rawLine.trim()) rows.push({ fields, rawLine, error: quoted || malformed ? '引號格式錯誤' : undefined });
      fields = [];
      value = '';
      closedQuote = false;
      malformed = false;
      start = index + 1;
    } else if (char === delimiter) {
      fields.push(value.trim());
      value = '';
      closedQuote = false;
    } else if (char === '"' && !value.trim() && !closedQuote) {
      quoted = true;
      value = '';
    } else {
      if (char === '"' || (closedQuote && char.trim())) malformed = true;
      value += char;
    }
  }
  return rows;
}

const scorePattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const validScore = (value: string) => scorePattern.test(value.trim()) && Number.isFinite(Number(value)) && Number(value) !== 0;

function parseImport(text: string, csv: boolean): ImportedRow[] {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const first = source.split('\n').find(line => line.trim()) || '';
  const delimiter = csv || (!first.includes('\t') && first.includes(',')) ? ',' : first.includes('\t') ? '\t' : '';
  const records = delimiter
    ? parseDelimited(source, delimiter)
    : source.split('\n').filter(line => line.trim()).map(rawLine => ({ rawLine, fields: rawLine.trim().split(/\s+/), error: undefined }));
  return records.flatMap(({ rawLine, fields, error }, index) => {
    const [seat, second, third = '', ...rest] = fields;
    if (index === 0 && seat === '座號' && !error &&
        fields.some(field => /^(加減分|加扣分|分數|變動分數|姓名)$/.test(field))) return [];
    const hasName = fields.length >= 3 && !scorePattern.test(second) &&
      (delimiter ? fields.length === 4 : scorePattern.test(third) || fields.length >= 4);
    const reason = hasName ? rest.join(' ') : [third, ...rest].join(delimiter === ',' ? ',' : ' ');
    const invalidColumns = fields.length < 2 || (delimiter === ',' && fields.length > 4);
    return [{ rawLine, seat, change: (hasName ? third : second) ?? '', reason,
      error: error || (invalidColumns ? '欄位格式錯誤' : undefined) }];
  });
}

export function ScoreImportModal({ students, normalizeSeatNumber, onConfirm, onClose, notify }: Props) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<ScoreImportRow[]>([]);
  const busyRef = useRef(false);
  const sourceVersion = useRef(0);
  const [busy, setBusy] = useState(false);
  const [previewed, setPreviewed] = useState(false);
  const candidates = new Map<string, Student[]>();
  for (const student of students) {
    const seat = normalizeSeatNumber(student.studentNumber);
    if (seat) candidates.set(seat, [...(candidates.get(seat) ?? []), student]);
  }
  const matchRow = (row: ImportedRow) => {
    const matches = candidates.get(normalizeSeatNumber(row.seat)) ?? [];
    const matchedStudent = matches.length === 1 ? matches[0] : undefined;
    const error = row.error || (matches.length === 0 ? '查無座號' : matches.length > 1 ? '重複配對' :
      !validScore(row.change) ? '無效分數' : undefined);
    return { matchedStudent, error };
  };
  const preview = (source: string, csv = false) => {
    setRows(parseImport(source, csv).map(row => ({ ...row, selected: !matchRow(row).error })));
    setPreviewed(true);
  };
  const upload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const version = ++sourceVersion.current;
    try {
      const data = await file.text();
      if (version !== sourceVersion.current) return;
      setText(data);
      preview(data, true);
    } catch {
      notify('無法讀取 CSV，請確認檔案後再試', 'error');
    }
  };
  const update = (index: number, patch: Partial<ScoreImportRow>) => {
    setRows(current => current.map((row, position) => {
      if (position !== index) return row;
      const next = { ...row, ...patch };
      return matchRow(next).error ? { ...next, selected: false } : next;
    }));
  };
  const entries = rows.flatMap(row => {
    const { matchedStudent, error } = matchRow(row);
    return row.selected && matchedStudent && !error
      ? [{ studentId: matchedStudent.id, change: Number(row.change), reason: row.reason.trim() }]
      : [];
  });
  const confirm = async () => {
    if (!entries.length || busyRef.current) return;
    busyRef.current = true;
    sourceVersion.current++;
    setBusy(true);
    try {
      if (await onConfirm(entries)) onClose();
    } catch {
      notify('無法完成加扣分，請稍後再試', 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="forest-modal-overlay fixed inset-0 z-[110] flex items-center justify-center p-3">
      <section role="dialog" aria-modal="true" aria-labelledby="score-import-title" className="forest-modal flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <header className="forest-modal-titlebar flex shrink-0 items-center justify-between bg-emerald-800 px-4 py-3 text-white">
          <h2 id="score-import-title" className="font-bold">匯入加扣分</h2>
          <button type="button" aria-label="關閉" disabled={busy} onClick={onClose}><X className="size-5" /></button>
        </header>
        <div className="min-h-0 space-y-3 overflow-y-auto p-4">
          <label className="block text-sm font-bold" htmlFor="score-import-source">貼上表格文字</label>
          <p className="text-sm text-slate-600">可貼上「座號,加減分,原因」或「座號 姓名 加減分 原因」。以班級座號配對，可對同一學生匯入多筆。</p>
          <textarea id="score-import-source" rows={4} value={text} disabled={busy}
            onChange={event => { sourceVersion.current++; setText(event.target.value); setPreviewed(false); setRows([]); }}
            placeholder={'01,+5,教導同學\n02,-3,未交作業\n01,-2,補登紀錄'} className="w-full rounded border p-2 text-sm" />
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={busy || !text.trim()} onClick={() => { sourceVersion.current++; preview(text); }}
              className="rounded border border-emerald-300 px-3 py-1.5 text-sm font-bold text-emerald-800 disabled:opacity-50">產生預覽</button>
            <label className="text-sm"><span className="mr-2 font-bold">上傳 CSV</span>
              <input type="file" accept=".csv,text/csv" disabled={busy} onChange={upload} className="max-w-full text-sm" />
            </label>
          </div>
          <p className="text-xs text-slate-500">Excel／圖片請先轉成表格文字或 UTF-8 CSV。</p>
          {previewed && !rows.length && <p role="status" className="text-sm text-slate-600">沒有可預覽的資料。</p>}
          {rows.length > 0 && <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead className="bg-emerald-50"><tr>{['選取', '原始資料', '配對學生', '加減分', '原因', '檢查'].map(label =>
                <th key={label} scope="col" className="p-2">{label}</th>)}</tr></thead>
              <tbody>{rows.map((row, index) => {
                const { matchedStudent, error } = matchRow(row);
                return <tr key={index} className={error ? 'bg-red-50' : ''}>
                  <td className="border-b p-2"><input type="checkbox" aria-label={`選取第 ${index + 1} 筆`} checked={row.selected && !error}
                    disabled={busy || !!error} onChange={event => update(index, { selected: event.target.checked })} /></td>
                  <td className="max-w-44 break-words border-b p-2">{row.rawLine}</td>
                  <td className="border-b p-2">{matchedStudent ? `${matchedStudent.studentNumber} ${matchedStudent.name}` : '—'}</td>
                  <td className="border-b p-2"><input inputMode="decimal" aria-label={`第 ${index + 1} 筆加減分`} value={row.change} disabled={busy}
                    className="w-20 rounded border p-1" onChange={event => update(index, { change: event.target.value })} /></td>
                  <td className="border-b p-2"><input aria-label={`第 ${index + 1} 筆原因`} value={row.reason} disabled={busy}
                    className="w-full min-w-24 rounded border p-1" onChange={event => update(index, { reason: event.target.value })} /></td>
                  <td className="border-b p-2 text-red-700">{error || '—'}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>}
        </div>
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t p-3">
          <span className="mr-auto text-sm" role="status">已選 {entries.length} 筆／{new Set(entries.map(entry => entry.studentId)).size} 人</span>
          <button type="button" disabled={busy} onClick={onClose} className="px-2 py-1 text-sm">取消</button>
          <button type="button" disabled={busy || !entries.length} onClick={confirm}
            className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? '寫入中…' : '確認執行'}</button>
        </footer>
      </section>
    </div>
  );
}
