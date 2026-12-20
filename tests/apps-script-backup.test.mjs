import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { buildClassScoreBatchPayload, buildClassScoreSnapshotData } from '../src/classScoreBackup.ts';

function createMockSpreadsheetHarness() {
  const code = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');
  const properties = new Map();
  let nextSheetId = 100;

  const createSheet = (name) => {
    const id = nextSheetId++;
    const cells = new Map();
    let maxRow = 20;
    let maxCol = 60;

    const key = (r, c) => `${r}:${c}`;
    const getCell = (r, c) => (cells.has(key(r, c)) ? cells.get(key(r, c)) : '');
    const setCell = (r, c, value) => {
      if (value === '' || value === null || value === undefined) {
        cells.delete(key(r, c));
      } else {
        cells.set(key(r, c), value);
        if (r > maxRow) maxRow = r;
        if (c > maxCol) maxCol = c;
      }
    };

    const sheet = {
      getSheetId: () => id,
      getName: () => name,
      getMaxRows: () => maxRow,
      getMaxColumns: () => maxCol,
      insertColumnsAfter: (after, count) => { maxCol = after + count; },
      insertRowsAfter: (after, count) => { maxRow = after + count; },
      getLastColumn: () => sheet.getMaxFilledColumn(),
      getLastRow: () => {
        let highest = 0;
        for (const k of cells.keys()) {
          const row = Number(k.split(':')[0]);
          if (row > highest) highest = row;
        }
        return highest;
      },
      getMaxFilledColumn: () => {
        let highest = 0;
        for (const k of cells.keys()) {
          const col = Number(k.split(':')[1]);
          if (col > highest) highest = col;
        }
        return highest;
      },
      getCell,
      clear: () => { cells.clear(); },
      setFrozenRows: () => {},
      autoResizeColumns: () => {},
      getRange: (startRow, startCol, numRows, numCols) => {
        const range = {
          getValues: () => {
            const out = [];
            for (let r = 0; r < numRows; r += 1) {
              const row = [];
              for (let c = 0; c < numCols; c += 1) {
                row.push(getCell(startRow + r, startCol + c));
              }
              out.push(row);
            }
            return out;
          },
          setValues: (values) => {
            for (let r = 0; r < numRows; r += 1) {
              for (let c = 0; c < numCols; c += 1) {
                setCell(startRow + r, startCol + c, values[r][c]);
              }
            }
            return range;
          },
          clearContent: () => {
            for (let r = 0; r < numRows; r += 1) {
              for (let c = 0; c < numCols; c += 1) {
                setCell(startRow + r, startCol + c, '');
              }
            }
            return range;
          },
          setNumberFormat: () => range,
          setFontWeight: () => range,
          setBackground: () => range
        };
        return range;
      }
    };
    return sheet;
  };

  const sheets = [createSheet('工作表1')];

  const context = {
    SpreadsheetApp: {
      flush: () => {},
      openById: () => ({
        getSheets: () => sheets,
        insertSheet: (name) => {
          const sheet = createSheet(name);
          sheets.push(sheet);
          return sheet;
        }
      })
    },
    PropertiesService: {
      getScriptProperties: () => context.PropertiesService.getDocumentProperties(),
      getDocumentProperties: () => ({
        getProperty: (k) => properties.get(k) ?? null,
        setProperty: (k, v) => { properties.set(k, v); }
      })
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({
        setMimeType: () => ({ text, json: () => JSON.parse(text) })
      })
    },
    console
  };

  vm.createContext(context);
  vm.runInContext(code, context);

  const post = (payload) =>
    context.doPost({ postData: { contents: JSON.stringify(payload) } }).json();

  return { post, sheets };
}

test('閱讀備份分區保留既有欄位，復原與重送更新原列', () => {
  const { post, sheets } = createMockSpreadsheetHarness();
  const base = { classId: 'class-reading', className: '閱讀班' };
  assert.equal(post({ ...base, action: 'snapshot', students: [{ number: '01', name: '甲', points: 12 }] }).ok, true);
  const sheet = sheets[1];
  sheet.getRange(1, 52, 1, 1).setValues([['教師自訂欄位']]);
  const payload = { ...base, action: 'reading_backup', block: 'events' };
  const row = ['event-a', '2026-01-01', 'reading', 1, 'batch-a', '01', 'student-a', '=第一組', 2, 5, 10, '有效'];
  const older = { ...payload, rows: [row], jobId: 'reading:events__round__batch-a', revision: '063900000000.000000001' };
  const newer = { ...older, rows: [[...row.slice(0, -1), '已撤銷']], revision: '063900000000.000000002' };
  for (const request of [older, newer, newer, older]) {
    assert.deepEqual(post(request), { ok: true, count: 1, jobId: request.jobId, revision: request.revision });
  }
  assert.equal(sheet.getCell(1, 52), '教師自訂欄位');
  assert.equal(sheet.getCell(9, 4), 12);
  assert.equal(sheet.getCell(2, 54), 'event-a');
  assert.equal(sheet.getCell(2, 59), '01');
  assert.equal(sheet.getCell(2, 61), "'=第一組");
  assert.equal(sheet.getCell(2, 65), '已撤銷');
  assert.equal(sheet.getCell(3, 54), '');
});

test('Code.gs 缺少班級資料時回傳失敗且既有動作不寫入第 20 欄之後', () => {
  const { post, sheets } = createMockSpreadsheetHarness();

  assert.equal(post({ action: 'snapshot' }).ok, false);

  const created = post({
    action: 'class_created',
    classId: 'c1',
    className: '五年甲班',
    classCode: 'ABC123',
    totalGroups: 6,
    teacherId: 't1',
    occurredAt: '2026-12-18T01:00:00Z'
  });
  assert.equal(created.ok, true);

  const snap = post({
    action: 'snapshot',
    classId: 'c1',
    className: '五年甲班',
    occurredAt: '2026-12-18T01:01:00Z',
    students: [
      { id: 's1', number: '1', name: '王小明', gender: 'male', points: 10, groupId: 1, lastReason: '舉手', lastUpdate: '' }
    ]
  });
  assert.equal(snap.ok, true);

  const log = post({
    action: 'score_log',
    classId: 'c1',
    className: '五年甲班',
    occurredAt: '2026-12-18T01:02:00Z',
    records: [
      { type: '學生加扣分', studentNumber: '1', studentName: '王小明', change: 1, reason: '表現佳', groupId: 1, studentId: 's1' }
    ]
  });
  assert.equal(log.ok, true);

  const sheet = sheets.find(s => s.getName() === '五年甲班');
  assert.ok(sheet);
  assert.equal(sheet.getCell(9, 2), '王小明');
  assert.equal(sheet.getCell(2, 14), 1);
  assert.equal(sheet.getCell(2, 15), '表現佳');
  assert.ok(sheet.getMaxFilledColumn() <= 18);
});

test('Code.gs 正確寫入全班計分快照、模板清除重寫、每日進度與批次／復原 append', () => {
  const { post, sheets } = createMockSpreadsheetHarness();

  const res1 = post({
    action: 'class_score_snapshot',
    classId: 'c2',
    className: '六年乙班',
    occurredAt: '2026-12-18T02:00:00Z',
    classScore: {
      date: '2026-12-18',
      total: 12.5,
      multiplierTenths: 5,
      multiplier: 0.5,
      absentStudentIds: ['s2', 's5'],
      absentSeats: ['2', '5'],
      templates: [
        { id: 'tpl-1', title: '早自習安靜', defaultDelta: 1, defaultSelected: true, enabled: true, order: 0, scope: 'daily', effectiveDate: '' },
        { id: 'tpl-2', title: '今日清掃', defaultDelta: 2, defaultSelected: false, enabled: false, order: 1, scope: 'today', effectiveDate: '2026-12-18' }
      ],
      day: {
        date: '2026-12-18',
        items: [
          { itemId: 'tpl-1', title: '早自習安靜', committed: true, committedDelta: 1, adjustmentDelta: 1 }
        ]
      }
    }
  });
  assert.equal(res1.ok, true);

  const sheet = sheets.find(s => s.getName() === '六年乙班');
  assert.equal(sheet.getCell(1, 21), 12.5);
  assert.equal(sheet.getCell(2, 21), 0.5);
  assert.equal(sheet.getCell(3, 21), 5);
  assert.equal(sheet.getCell(4, 21), '2026-12-18');
  assert.equal(sheet.getCell(5, 21), 's2, s5');
  assert.equal(sheet.getCell(6, 21), '2、5');
  assert.equal(sheet.getCell(2, 24), '早自習安靜');
  assert.equal(sheet.getCell(3, 27), '停用');
  assert.equal(sheet.getCell(2, 34), '早自習安靜');
  assert.equal(sheet.getCell(2, 37), 1);

  // 減少模板為 1 筆時，第 3 列舊模板應被清除，不殘留舊值
  post({
    action: 'class_score_snapshot',
    classId: 'c2',
    className: '六年乙班',
    occurredAt: '2026-12-18T02:05:00Z',
    classScore: {
      date: '2026-12-18',
      total: 12.5,
      multiplierTenths: 5,
      absentStudentIds: [],
      absentSeats: [],
      templates: [
        { id: 'tpl-1', title: '早自習安靜', defaultDelta: 1, defaultSelected: true, enabled: true, order: 0, scope: 'daily', effectiveDate: '' }
      ],
      day: { date: '2026-12-18', items: [] }
    }
  });
  assert.equal(sheet.getCell(3, 24), '');
  assert.equal(sheet.getCell(2, 34), '');

  // 寫入批次與復原（append-only），同時帶 snapshot 含 classScore 檢查不覆蓋批次紀錄
  post({
    action: 'class_score_batch',
    classId: 'c2',
    className: '六年乙班',
    occurredAt: '2026-12-18T02:10:00Z',
    batch: {
      batchId: 'b1',
      date: '2026-12-18',
      kind: 'routine_commit',
      routineItems: [{ itemId: 'tpl-1', title: '早自習安靜', delta: 1 }],
      classDelta: 1,
      multiplierTenths: 5,
      appliedCount: 20,
      excludedStudentIds: ['s2'],
      excludedSeats: ['2'],
      reverted: false
    }
  });
  post({
    action: 'class_score_undo',
    classId: 'c2',
    className: '六年乙班',
    occurredAt: '2026-12-18T02:11:00Z',
    batch: {
      batchId: 'b1',
      date: '2026-12-18',
      kind: 'routine_commit',
      routineItems: [{ itemId: 'tpl-1', title: '早自習安靜', delta: 1 }],
      classDelta: 1,
      multiplierTenths: 5,
      appliedCount: 20,
      excludedStudentIds: ['s2'],
      excludedSeats: ['2'],
      reverted: true
    }
  });

  assert.equal(sheet.getCell(2, 40), '全班異動入帳');
  assert.equal(sheet.getCell(2, 41), 'b1');
  assert.equal(sheet.getCell(2, 44), '早自習安靜(+1)');
  assert.equal(sheet.getCell(2, 48), 's2');
  assert.equal(sheet.getCell(2, 49), '2');
  assert.equal(sheet.getCell(2, 50), '否');
  assert.equal(sheet.getCell(3, 40), '復原全班異動');
  assert.equal(sheet.getCell(3, 50), '是');

  // 學生與全班混合 snapshot
  const mixed = post({
    action: 'snapshot',
    classId: 'c2',
    className: '六年乙班',
    occurredAt: '2026-12-18T02:15:00Z',
    students: [{ id: 's1', number: '1', name: '陳小華', gender: 'female', points: 8, groupId: 2 }],
    classScore: {
      date: '2026-12-18',
      total: 15,
      multiplierTenths: 10,
      absentStudentIds: ['s2'],
      absentSeats: ['2'],
      templates: [],
      day: { date: '2026-12-18', items: [] }
    }
  });
  assert.equal(mixed.ok, true);
  assert.equal(sheet.getCell(9, 2), '陳小華');
  assert.equal(sheet.getCell(1, 21), 15);
  assert.equal(sheet.getCell(3, 41), 'b1');
});

test('classScoreBackup 純函式正確組裝快照與批次備份資料', () => {
  const snapshot = buildClassScoreSnapshotData({
    date: '2026-12-18',
    state: { classId: 'c1', total: 20, multiplierTenths: 5 },
    templates: [
      { id: 't2', title: '午休', defaultDelta: 2, defaultSelected: false, enabled: true, order: 2, scope: 'daily' },
      { id: 't1', title: '早自習', defaultDelta: 1, defaultSelected: true, enabled: true, order: 1, scope: 'today', effectiveDate: '2026-12-18' }
    ],
    day: {
      classId: 'c1',
      date: '2026-12-18',
      items: [{ itemId: 't1', title: '早自習', committed: true, committedDelta: 1, adjustmentDelta: 0 }]
    },
    attendance: { classId: 'c1', date: '2026-12-18', absentStudentIds: ['s2', 's2', 's1'] },
    students: [{ id: 's1', studentNumber: '1' }, { id: 's2', studentNumber: '2' }]
  });

  assert.equal(snapshot.multiplier, 0.5);
  assert.deepEqual(snapshot.absentStudentIds, ['s2', 's1']);
  assert.deepEqual(snapshot.absentSeats, ['2', '1']);
  assert.deepEqual(snapshot.templates.map(t => t.id), ['t1', 't2']);

  const batchPayload = buildClassScoreBatchPayload({
    action: 'class_score_batch',
    batch: {
      batchId: 'batch-1',
      classId: 'c1',
      date: '2026-12-18',
      kind: 'routine_adjust',
      routineItems: [{ itemId: 't1', title: '早自習', delta: -1 }],
      classDelta: -1,
      multiplierTenths: 5,
      excludedStudentIds: ['s2'],
      excludedSeats: ['2'],
      appliedCount: 24,
      studentChanges: [],
      reverted: false
    },
    classScore: snapshot
  });

  assert.equal(batchPayload.action, 'class_score_batch');
  assert.equal(batchPayload.batch.batchId, 'batch-1');
  assert.equal(batchPayload.batch.multiplier, 0.5);
  assert.equal(batchPayload.classScore?.total, 20);
});
