import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Award, CheckCircle2, Gift, Loader2, RotateCcw, X } from 'lucide-react';
import type { Firestore } from 'firebase/firestore';
import {
  evaluateWeeklyEligibility,
  nextConfigAfterSave,
  normalizeWeeklyRewardConfig,
  splitWeeklyEligibilityColumns,
  taiwanWeekWindow,
  weekWindowFromId,
  type WeeklyEligibilityRow,
  type WeeklyHistoryLike,
  type WeeklyRewardConfig,
  type WeeklyRewardMode,
  type WeeklyRewardRun,
  type WeeklyStudentLike
} from './weeklyRewardModel';
import { createWeeklyRewardStore } from './weeklyRewardStore';

const formatTimestamp = (value: unknown) => {
  if (!value) return '—';
  const maybe = value as { toMillis?: () => number; seconds?: number };
  const ms = typeof maybe.toMillis === 'function'
    ? maybe.toMillis()
    : typeof maybe.seconds === 'number'
      ? maybe.seconds * 1000
      : typeof value === 'number'
        ? value
        : Date.parse(String(value));
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' });
};

const statusLabel = (status: WeeklyRewardRun['status']) => {
  if (status === 'issued') return { text: '已發放', className: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
  if (status === 'reversed') return { text: '已撤銷', className: 'bg-slate-200 text-slate-700 border-slate-300' };
  return { text: '待發放', className: 'bg-amber-100 text-amber-900 border-amber-300' };
};

export function WeeklyRewardPreviewModal({
  run,
  issuing,
  onConfirm,
  onClose
}: {
  run: WeeklyRewardRun;
  issuing: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const weekWindow = weekWindowFromId(run.weekId);
  const recipients = Array.isArray(run.recipients) ? run.recipients : [];
  const totalAwarded = recipients.length * run.points;

  return createPortal(
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="每週零扣分獎勵發放預覽"
    >
      <div className="forest-modal w-full max-w-xl overflow-hidden rounded-2xl bg-[#fffef9] shadow-2xl animate-fade-in-up">
        <div className="forest-score-modal-titlebar flex items-center justify-between px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs font-bold tracking-[.12em] text-white/75">每週零扣分獎勵</p>
            <h3 className="truncate text-lg font-bold text-white">發放名單預覽（{weekWindow.label}）</h3>
          </div>
          <button
            type="button"
            disabled={issuing}
            onClick={onClose}
            className="rounded-full p-2 text-white/85 hover:bg-white/15 hover:text-white disabled:opacity-40"
            aria-label="關閉預覽視窗"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="space-y-4 p-5">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
              <p className="text-xs font-bold text-emerald-700">獲獎人數</p>
              <p className="mt-1 text-2xl font-black text-emerald-900 tabular-nums">{recipients.length} 人</p>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
              <p className="text-xs font-bold text-amber-700">每人獎勵</p>
              <p className="mt-1 text-2xl font-black text-amber-900 tabular-nums">+{run.points} 分</p>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3">
              <p className="text-xs font-bold text-indigo-700">總加分額</p>
              <p className="mt-1 text-2xl font-black text-indigo-900 tabular-nums">+{totalAwarded} 分</p>
            </div>
          </div>

          <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white">
            {recipients.length === 0 ? (
              <p className="p-4 text-center text-sm text-slate-500">本週沒有符合零扣分資格的學生（確認後仍會標記為已結算）。</p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                  <tr>
                    <th className="px-3 py-2">座號</th>
                    <th className="px-3 py-2">姓名</th>
                    <th className="px-3 py-2 text-right">獎勵分數</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recipients.map(row => (
                    <tr key={row.studentId}>
                      <td className="px-3 py-2 font-mono text-slate-700">{row.seat || '—'}</td>
                      <td className="px-3 py-2 font-bold text-slate-800">{row.name}</td>
                      <td className="px-3 py-2 text-right font-bold text-emerald-700">+{row.amount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <p className="text-xs text-slate-500">
            獎勵將同步計入「個人可兌換積分」、「累積積分」與個人加分歷程（原因：每週零扣分獎勵），不計入小組、全班或閱讀積分。
          </p>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={issuing}
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              disabled={issuing}
              onClick={onConfirm}
              className="flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2 text-sm font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-50"
            >
              {issuing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
              確認發放
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function WeeklyRewardSettingsPanel({
  db,
  namespace,
  classId,
  className,
  students,
  config,
  runs,
  onSaveConfig,
  onPreviewRun,
  onReverseRun,
  notify
}: {
  db: Firestore;
  namespace: string;
  classId: string;
  className: string;
  students: WeeklyStudentLike[];
  config: WeeklyRewardConfig;
  runs: WeeklyRewardRun[];
  onSaveConfig: (next: WeeklyRewardConfig) => Promise<void>;
  onPreviewRun: (run: WeeklyRewardRun) => void;
  onReverseRun: (run: WeeklyRewardRun) => void | Promise<void>;
  notify: (msg: string, type?: string) => void;
}) {
  const store = useMemo(() => createWeeklyRewardStore(db, namespace, classId), [db, namespace, classId]);
  const [enabled, setEnabled] = useState(config.enabled);
  const [pointsText, setPointsText] = useState(String(config.points));
  const [mode, setMode] = useState<WeeklyRewardMode>(config.mode);
  const [saving, setSaving] = useState(false);
  const [reversingWeekId, setReversingWeekId] = useState('');
  const [histories, setHistories] = useState<WeeklyHistoryLike[]>([]);
  const [loadingHistories, setLoadingHistories] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [showOlderRuns, setShowOlderRuns] = useState(false);

  useEffect(() => {
    setEnabled(config.enabled);
    setPointsText(String(config.points));
    setMode(config.mode);
  }, [config.enabled, config.points, config.mode]);

  useEffect(() => {
    if (!classId) return;
    let active = true;
    setLoadingHistories(true);
    setLoadError('');
    store.loadClassHistories()
      .then(rows => { if (active) setHistories(rows); })
      .catch(err => {
        console.error('載入本週扣分紀錄失敗', err);
        if (active) setLoadError('無法讀取本週扣分紀錄，請稍後再試。');
      })
      .finally(() => { if (active) setLoadingHistories(false); });
    return () => { active = false; };
  }, [store, classId, runs.length]);

  const currentWeek = useMemo(() => taiwanWeekWindow(), []);
  const previewPoints = Number.isInteger(Number(pointsText)) && Number(pointsText) >= 1
    ? Number(pointsText)
    : config.points;

  const currentEvaluation = useMemo(
    () => evaluateWeeklyEligibility(students, histories, classId, currentWeek, previewPoints),
    [students, histories, classId, currentWeek, previewPoints]
  );

  const sortedRuns = useMemo(
    () => [...runs].sort((a, b) => b.weekId.localeCompare(a.weekId)),
    [runs]
  );

  const pendingRuns = useMemo(
    () => sortedRuns.filter(run => run.status === 'pending'),
    [sortedRuns]
  );
  const settledRuns = useMemo(
    () => sortedRuns.filter(run => run.status !== 'pending'),
    [sortedRuns]
  );
  const recentRuns = useMemo(
    () => [...pendingRuns, ...settledRuns.slice(0, 4)],
    [pendingRuns, settledRuns]
  );
  const olderRunsBySemester = useMemo(() => {
    const older = settledRuns.slice(4);
    const grouped = new Map<string, WeeklyRewardRun[]>();
    for (const run of older) {
      const key = run.semesterKey || '其他';
      grouped.set(key, [...(grouped.get(key) ?? []), run]);
    }
    return [...grouped.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [settledRuns]);
  const olderRunCount = Math.max(0, settledRuns.length - 4);
  const eligibilityColumns = useMemo(
    () => splitWeeklyEligibilityColumns(currentEvaluation.rows),
    [currentEvaluation.rows]
  );

  const renderEligibilityTable = (title: string, rows: WeeklyEligibilityRow[]) => (
    <div className="overflow-hidden rounded-lg border border-slate-200">
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700">
        <span>{title}</span>
        <span>{rows.filter(row => row.eligible).length}/{rows.length} 人符合</span>
      </div>
      {rows.length === 0 ? (
        <p className="px-3 py-3 text-center text-xs text-slate-400">無名單</p>
      ) : (
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="px-2.5 py-1.5">座號</th>
              <th className="px-2.5 py-1.5">姓名</th>
              <th className="px-2.5 py-1.5 text-right">目前資格</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {rows.map(row => (
              <tr key={row.studentId}>
                <td className="px-2.5 py-1.5 font-mono text-slate-700">{row.seat || '—'}</td>
                <td className="px-2.5 py-1.5 font-bold text-slate-800">{row.name}</td>
                <td className="px-2.5 py-1.5 text-right">
                  {row.eligible ? (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800">
                      <CheckCircle2 className="h-3 w-3" /> 符合資格
                    </span>
                  ) : (
                    <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[11px] font-bold text-rose-800">
                      扣分 {row.deductionCount} 次（{row.deductionTotal}）
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );

  const renderRunItem = (run: WeeklyRewardRun) => {
    const week = weekWindowFromId(run.weekId);
    const badge = statusLabel(run.status);
    const recipients = Array.isArray(run.recipients) ? run.recipients : [];
    return (
      <details
        key={run.weekId}
        open={run.status === 'pending'}
        className="group rounded-xl border border-slate-200 bg-slate-50/60 text-xs sm:text-sm"
      >
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2.5 font-bold text-slate-800 hover:bg-slate-100/80">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-400 transition-transform group-open:rotate-90">▸</span>
            <span>{week.label}</span>
            <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-mono text-slate-700">{run.semesterKey}</span>
            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${badge.className}`}>{badge.text}</span>
          </div>
          <span className="text-xs font-medium text-slate-500">{recipients.length} 人 ・ +{run.points} 分</span>
        </summary>
        <div className="space-y-2 border-t border-slate-200 bg-white/80 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-600">
              每人 <strong>+{run.points} 分</strong> ・ 獲獎 <strong>{recipients.length} 人</strong>（共 +{recipients.length * run.points} 分）・
              方式：<strong>{run.mode === 'auto' ? '開啟網站後自動補發' : '手動發放'}</strong>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {run.status === 'pending' && (
                <button
                  type="button"
                  onClick={() => onPreviewRun(run)}
                  className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-bold text-amber-950 hover:bg-amber-400"
                >
                  預覽並發放（{recipients.length} 人）
                </button>
              )}
              {run.status === 'issued' && (
                <button
                  type="button"
                  disabled={reversingWeekId === run.weekId}
                  onClick={async () => {
                    setReversingWeekId(run.weekId);
                    try {
                      await onReverseRun(run);
                    } finally {
                      setReversingWeekId('');
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {reversingWeekId === run.weekId ? '撤銷中…' : '撤銷發放'}
                </button>
              )}
            </div>
          </div>
          <p className="text-xs text-slate-600">
            獲獎名單：{recipients.length ? recipients.map(r => `${r.seat} ${r.name}`).join('、') : '—'}
          </p>
          <p className="text-[11px] text-slate-500">
            {run.status === 'issued' ? `發放時間：${formatTimestamp(run.issuedAt)}` : ''}
            {run.status === 'reversed' ? `發放時間：${formatTimestamp(run.issuedAt)} ｜ 撤銷時間：${formatTimestamp(run.reversedAt)}` : ''}
            {run.status === 'pending' ? '尚未發放，點擊上方按鈕即可預覽並批次發放。' : ''}
          </p>
        </div>
      </details>
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!classId) return;
    const points = Number(pointsText);
    if (!Number.isInteger(points) || points < 1 || points > 10000) {
      notify('獎勵分數須為 1～10000 的正整數。', 'error');
      return;
    }
    setSaving(true);
    try {
      const next = nextConfigAfterSave(config, { enabled, points, mode });
      await onSaveConfig(next);
      notify(next.enabled
        ? `已儲存每週獎勵設定，將於下一個完整統計週（${next.effectiveFromWeek}）起生效。`
        : '已停用每週零扣分獎勵（已結算紀錄仍會保留）。');
    } catch (err: any) {
      console.error(err);
      notify(err?.message || '儲存每週獎勵設定失敗', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!classId) {
    return <p className="py-6 text-center text-sm text-slate-500">請先選擇班級再設定每週零扣分獎勵。</p>;
  }

  const normalized = normalizeWeeklyRewardConfig(config);

  return (
    <div className="space-y-5">
      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="flex items-center gap-2 text-base font-bold text-slate-800">
              <Award className="h-5 w-5 text-emerald-700" />
              每週零扣分獎勵（{className || '目前班級'}）
            </h4>
            <p className="mt-0.5 text-xs text-slate-500">
              統計週期固定為台灣時間每週一 00:00 至下週一 00:00（不含）；僅計算個人有效扣分紀錄，獎卡兌換與已撤銷扣分不算扣分。
            </p>
          </div>
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${normalized.enabled ? 'border-emerald-200 bg-emerald-100 text-emerald-800' : 'border-slate-300 bg-slate-200 text-slate-700'}`}>
            {normalized.enabled ? '已啟用' : '已停用'}
          </span>
        </div>

        <label className="flex items-center gap-2 text-sm font-bold text-slate-800">
          <input
            type="checkbox"
            checked={enabled}
            onChange={e => setEnabled(e.target.checked)}
            className="h-4 w-4 accent-emerald-700"
          />
          啟用每週零扣分獎勵
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            獎勵分數（正整數）
            <input
              type="number"
              min={1}
              max={10000}
              step={1}
              required
              value={pointsText}
              onChange={e => setPointsText(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800"
            />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            發放方式
            <select
              value={mode}
              onChange={e => setMode(e.target.value as WeeklyRewardMode)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800"
            >
              <option value="manual">手動發放（預設）</option>
              <option value="auto">自動發放 — 開啟網站後自動補發</option>
            </select>
          </label>
        </div>

        {mode === 'auto' && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <p>
              <strong>開啟網站後自動補發（非背景排程）：</strong>目前系統為免額外費用的純前端架構，將於下週一或之後老師開啟網站登入時自動判定並補發上週獎勵；不會在無人開啟網站時於背景自動執行。
            </p>
          </div>
        )}

        <p className="text-xs text-slate-500">
          生效規則：停用期間不產生新獎勵；重新啟用、修改獎勵分數或切換發放方式，將從<strong>下一個完整統計週</strong>生效，不會追溯發放或更改已結算紀錄。
          {normalized.enabled && normalized.effectiveFromWeek && (
            <span className="ml-1 font-bold text-emerald-700">目前設定生效起點：{normalized.effectiveFromWeek}</span>
          )}
        </p>

        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white shadow hover:bg-emerald-800 disabled:opacity-50"
        >
          {saving ? '儲存中…' : '儲存每週獎勵設定'}
        </button>
      </form>

      {/* 本週符合資格名單（尚未結算） */}
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="text-sm font-bold text-slate-800">本週符合資格名單</h5>
            <p className="text-xs text-slate-500">
              統計期間：{currentWeek.label}（{currentWeek.semesterKey}）
            </p>
          </div>
          <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-900">
            尚未結算・目前符合 {currentEvaluation.eligibleRecipients.length}/{currentEvaluation.rows.length} 人
          </span>
        </div>

        {loadError && (
          <p role="alert" className="mb-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700">
            {loadError}
          </p>
        )}

        {loadingHistories ? (
          <p className="py-4 text-center text-xs text-slate-500">讀取本週紀錄中…</p>
        ) : currentEvaluation.rows.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">目前沒有有效的班級學生名單。</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {renderEligibilityTable(eligibilityColumns.leftTitle, eligibilityColumns.left)}
            {renderEligibilityTable(eligibilityColumns.rightTitle, eligibilityColumns.right)}
          </div>
        )}
      </section>

      {/* 歷週發放紀錄 */}
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h5 className="text-sm font-bold text-slate-800">歷週發放紀錄</h5>
          <span className="text-[11px] text-slate-500">預設顯示待發放 ＋ 最近 4 週（點選日期列展開）</span>
        </div>
        {sortedRuns.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">尚無已結算或待發放的歷週紀錄。</p>
        ) : (
          <div className="space-y-2">
            {recentRuns.map(renderRunItem)}
            {olderRunCount > 0 && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setShowOlderRuns(prev => !prev)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  {showOlderRuns ? '收合更早歷史紀錄' : `查看更多歷史紀錄（${olderRunCount} 週）`}
                </button>
                {showOlderRuns && (
                  <div className="mt-3 space-y-2">
                    {olderRunsBySemester.map(([semesterKey, semesterRuns]) => (
                      <details key={semesterKey} className="rounded-xl border border-slate-200 bg-white p-2">
                        <summary className="cursor-pointer px-2 py-1 text-xs font-bold text-slate-700">
                          學期 {semesterKey}（{semesterRuns.length} 週）
                        </summary>
                        <div className="mt-2 space-y-2">{semesterRuns.map(renderRunItem)}</div>
                      </details>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
