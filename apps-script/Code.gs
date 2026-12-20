/**
 * 合作型積分平台的 Google Apps Script Web App。
 *
 * 1. 在指定 Google 試算表開啟「擴充功能 → Apps Script」。
 * 2. 以本檔完整取代 Code.gs，然後部署為 Web App。
 * 3. 將 /exec 網址填入平台「設定 → 備份」。
 *
 * 不要把 Firebase Admin 私鑰、教師密碼或任何其他憑證放進這個檔案。
 */
const SPREADSHEET_ID = '1JRGGjf5fGXvxRqDo3aLZjeDMfPhRak_DNgx5GeyIk40';
const CLASS_SHEET_PROPERTY_PREFIX = 'class_sheet_';
const CLASS_FIELDS = [
  ['班級名稱'], ['班級代碼'], ['Firestore 班級 ID'], ['分組數量'], ['教師 ID'], ['最後備份時間']
];
const STUDENT_HEADERS = [
  '座號', '學生姓名', '性別', '目前積分', '小組', '最後加扣分原因', '最後更新時間', '學生文件 ID'
];
const LOG_HEADERS = [
  '操作時間', '類型', '班級', '座號', '學生姓名',
  '變動分數', '原因', '小組', '教師 ID', '學生文件 ID'
];
const STUDENT_HEADER_ROW = 8;
const STUDENT_DATA_ROW = STUDENT_HEADER_ROW + 1;
const LOG_START_COLUMN = 9;
const CLASS_SCORE_SUMMARY_START_COLUMN = 20;
const CLASS_SCORE_SUMMARY_FIELDS = [
  ['全班累積總分'], ['連動倍率 N'], ['倍率十分位'], ['備份日期'],
  ['缺席學生 ID'], ['缺席座號'], ['全班同步時間']
];
const ROUTINE_TEMPLATE_START_COLUMN = 23;
const ROUTINE_TEMPLATE_HEADERS = [
  '項目 ID', '項目名稱', '預設分數', '預設勾選', '啟用', '排序', '適用範圍', '有效日期'
];
const CLASS_DAY_START_COLUMN = 32;
const CLASS_DAY_HEADERS = [
  '日期', '項目 ID', '項目名稱', '已打卡', '打卡分數', '臨時加減合計'
];
const CLASS_BATCH_START_COLUMN = 39;
const CLASS_BATCH_HEADERS = [
  '操作時間', '動作', '批次 ID', '日期', '批次類型', '項目明細',
  '全班差額', '倍率 N', '連動人數', '排除學生 ID', '排除座號', '已復原'
];

function doPost(e) {
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!payload.classId || !payload.className) {
      return json_({ ok: false, error: '缺少班級資料' });
    }

    if (payload.action === 'reading_backup') return json_(writeReadingBackup_(payload));
    const sheet = getOrCreateClassSheet_(payload);
    ensureClassLayout_(sheet, payload);
    if (payload.action === 'score_log') {
      appendScoreLogs_(sheet, payload);
    } else if (payload.action === 'snapshot') {
      writeSnapshot_(sheet, payload);
      if (payload.classScore) {
        writeClassScoreSnapshot_(sheet, payload);
      }
    } else if (payload.action === 'class_score_snapshot') {
      writeClassScoreSnapshot_(sheet, payload);
    } else if (payload.action === 'class_score_batch' || payload.action === 'class_score_undo') {
      appendClassScoreBatch_(sheet, payload);
      if (payload.classScore) {
        writeClassScoreSnapshot_(sheet, payload);
      }
    }
    // class_created 只需確保該班有獨立分頁與欄位列。
    return json_({ ok: true, sheet: sheet.getName() });
  } catch (error) {
    console.error(error);
    return json_({ ok: false, error: String(error) });
  }
}

const READING_BLOCKS = {
  settings: ['閱讀設定 ID','座號','學生 ID','組別','權重','活動 ID','有效輪次'],
  events: ['閱讀事件 ID','日期時間','活動 ID','輪次','批次 ID','座號','學生 ID','組別','基礎分數','當時權重','換算分數','撤銷狀態'],
  settlements: ['閱讀結算列 ID','結算時間','活動 ID','輪次','結算 ID','組別','組員快照','集點總分','名次','每人獎勵','結算狀態']
};

function writeReadingBackup_(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const block = payload.block;
    const headers = Object.prototype.hasOwnProperty.call(READING_BLOCKS, block) && READING_BLOCKS[block];
    const jobId = payload.jobId;
    const revision = payload.revision;
    if (!headers || typeof jobId !== 'string' || !/^[A-Za-z0-9_:-]{1,400}$/.test(jobId) ||
        typeof revision !== 'string' || !/^\d{12}\.\d{9}$/.test(revision) ||
        !Array.isArray(payload.rows) || payload.rows.length > 150 ||
        payload.rows.some(row => !Array.isArray(row) || row.length !== headers.length ||
          typeof row[0] !== 'string' || !/^[A-Za-z0-9_-]{1,250}$/.test(row[0]))) throw new Error('閱讀備份資料格式錯誤');
    const sheet = getOrCreateClassSheet_(payload);
    const properties = PropertiesService.getScriptProperties();
    const prefix = 'reading:' + sheet.getSheetId() + ':' + block + ':';
    const revisionKey = prefix + 'revision:' + jobId;
    const previousRevision = properties.getProperty(revisionKey);
    const receipt = { ok: true, count: payload.rows.length, jobId: jobId, revision: revision };
    if (previousRevision && previousRevision > revision) return receipt;
    let state = JSON.parse(properties.getProperty(prefix + 'layout') || 'null');
    if (!state) {
      const col = Math.max(51, sheet.getLastColumn() + 2);
      const needed = col + headers.length - 1 - sheet.getMaxColumns();
      if (needed > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), needed);
      state = { col: col, next: 2 };
      properties.setProperty(prefix + 'layout', JSON.stringify(state));
    }
    const heading = sheet.getRange(1, state.col, 1, headers.length);
    const existing = heading.getValues()[0];
    if (existing.some((cell, index) => cell !== '' && cell !== headers[index])) throw new Error('閱讀備份欄位已被占用');
    // Reserve the revision before writes so delayed requests cannot roll back a partial update.
    properties.setProperty(revisionKey, revision);
    heading.setValues([headers]);
    payload.rows.forEach(row => {
      const key = prefix + row[0];
      let index = Number(properties.getProperty(key));
      if (!index) {
        index = state.next++;
        properties.setProperty(prefix + 'layout', JSON.stringify(state));
        properties.setProperty(key, String(index));
      }
      if (index > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), index - sheet.getMaxRows());
      const range = sheet.getRange(index, state.col, 1, headers.length);
      range.setNumberFormat('@');
      range.setValues([row.map(value => typeof value === 'string' && /^[=+\-@]/.test(value) ? "'" + value : value ?? '')]);
    });
    SpreadsheetApp.flush();
    return receipt;
  } finally { lock.releaseLock(); }
}

function getOrCreateClassSheet_(payload) {
  const spreadsheet = SpreadsheetApp.openById(SPREADSHEET_ID);
  const properties = PropertiesService.getDocumentProperties();
  const propertyKey = CLASS_SHEET_PROPERTY_PREFIX + payload.classId;
  const storedSheetId = properties.getProperty(propertyKey);

  if (storedSheetId) {
    const existing = spreadsheet.getSheets().find(sheet => String(sheet.getSheetId()) === storedSheetId);
    if (existing) return existing;
  }

  const baseName = safeSheetName_(payload.className);
  const sheetName = uniqueSheetName_(spreadsheet, baseName, payload.classId);
  const sheet = spreadsheet.insertSheet(sheetName);
  properties.setProperty(propertyKey, String(sheet.getSheetId()));
  return sheet;
}

function ensureClassLayout_(sheet, payload) {
  // 首次版本把加扣分表頭放在 A1:J1；將其既有紀錄搬到右側，避免遺失資料。
  const oldHeaders = sheet.getRange(1, 1, 1, LOG_HEADERS.length).getValues()[0];
  if (oldHeaders.join('|') === LOG_HEADERS.join('|')) {
    const oldLastRow = sheet.getLastRow();
    const oldRows = oldLastRow > 1
      ? sheet.getRange(2, 1, oldLastRow - 1, LOG_HEADERS.length).getValues()
      : [];
    sheet.getRange(1, 1, Math.max(oldLastRow, 1), LOG_HEADERS.length).clearContent();
    if (oldRows.length) {
      sheet.getRange(2, LOG_START_COLUMN, oldRows.length, LOG_HEADERS.length).setValues(oldRows);
    }
  }

  const currentDetails = sheet.getRange(1, 2, CLASS_FIELDS.length, 1).getValues();
  sheet.getRange(1, 1, CLASS_FIELDS.length, 1).setValues(CLASS_FIELDS);
  sheet.getRange(1, 2, CLASS_FIELDS.length, 1).setValues([[
    payload.className || currentDetails[0][0] || ''
  ], [
    payload.classCode || currentDetails[1][0] || ''
  ], [
    payload.classId || currentDetails[2][0] || ''
  ], [
    payload.totalGroups || currentDetails[3][0] || ''
  ], [
    payload.teacherId || currentDetails[4][0] || ''
  ], [
    payload.occurredAt || new Date().toISOString()
  ]]);
  sheet.getRange(STUDENT_HEADER_ROW, 1, 1, STUDENT_HEADERS.length).setValues([STUDENT_HEADERS]);
  sheet.getRange(1, LOG_START_COLUMN, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, CLASS_FIELDS.length, 1).setFontWeight('bold').setBackground('#e0e7ff');
  sheet.getRange(STUDENT_HEADER_ROW, 1, 1, STUDENT_HEADERS.length).setFontWeight('bold').setBackground('#e0e7ff');
  sheet.getRange(1, LOG_START_COLUMN, 1, LOG_HEADERS.length).setFontWeight('bold').setBackground('#e0e7ff');
  sheet.autoResizeColumns(1, STUDENT_HEADERS.length);
  sheet.autoResizeColumns(LOG_START_COLUMN, LOG_HEADERS.length);
}

function writeSnapshot_(sheet, payload) {
  const students = Array.isArray(payload.students) ? payload.students : [];
  const clearRows = Math.max(sheet.getLastRow() - STUDENT_HEADER_ROW, 1);
  sheet.getRange(STUDENT_DATA_ROW, 1, clearRows, STUDENT_HEADERS.length).clearContent();
  if (!students.length) return;

  const rows = students.map(student => [
    student.number || '',
    student.name || '',
    student.gender === 'male' ? '男生' : student.gender === 'female' ? '女生' : '',
    Number(student.points) || 0,
    student.groupId === undefined || student.groupId === null ? '' : student.groupId,
    student.lastReason || '',
    student.lastUpdate || '',
    student.id || ''
  ]);
  sheet.getRange(STUDENT_DATA_ROW, 1, rows.length, STUDENT_HEADERS.length).setValues(rows);
}

function appendScoreLogs_(sheet, payload) {
  const records = Array.isArray(payload.records) ? payload.records : [];
  if (!records.length) return;

  const occurredAt = payload.occurredAt || new Date().toISOString();
  const rows = records.map(record => [
    occurredAt,
    record.type || '學生加扣分',
    payload.className,
    record.studentNumber || '',
    record.studentName || '',
    Number(record.change) || 0,
    record.reason || '',
    record.groupId === undefined || record.groupId === null ? '' : record.groupId,
    payload.teacherId || '',
    record.studentId || ''
  ]);
  const logLastRow = lastNonEmptyRow_(sheet, LOG_START_COLUMN);
  sheet.getRange(Math.max(logLastRow + 1, 2), LOG_START_COLUMN, rows.length, LOG_HEADERS.length).setValues(rows);
}

function ensureClassScoreLayout_(sheet) {
  sheet.getRange(1, CLASS_SCORE_SUMMARY_START_COLUMN, CLASS_SCORE_SUMMARY_FIELDS.length, 1)
    .setValues(CLASS_SCORE_SUMMARY_FIELDS)
    .setFontWeight('bold')
    .setBackground('#e0e7ff');
  sheet.getRange(1, ROUTINE_TEMPLATE_START_COLUMN, 1, ROUTINE_TEMPLATE_HEADERS.length)
    .setValues([ROUTINE_TEMPLATE_HEADERS])
    .setFontWeight('bold')
    .setBackground('#e0e7ff');
  sheet.getRange(1, CLASS_DAY_START_COLUMN, 1, CLASS_DAY_HEADERS.length)
    .setValues([CLASS_DAY_HEADERS])
    .setFontWeight('bold')
    .setBackground('#e0e7ff');
  sheet.getRange(1, CLASS_BATCH_START_COLUMN, 1, CLASS_BATCH_HEADERS.length)
    .setValues([CLASS_BATCH_HEADERS])
    .setFontWeight('bold')
    .setBackground('#e0e7ff');
}

function writeClassScoreSnapshot_(sheet, payload) {
  ensureClassScoreLayout_(sheet);
  const cs = payload.classScore || payload;
  const multiplierTenths = Number(cs.multiplierTenths) || 0;
  const multiplier = cs.multiplier !== undefined && cs.multiplier !== null
    ? Number(cs.multiplier) || 0
    : multiplierTenths / 10;

  sheet.getRange(1, CLASS_SCORE_SUMMARY_START_COLUMN + 1, CLASS_SCORE_SUMMARY_FIELDS.length, 1).setValues([
    [Number(cs.total) || 0],
    [multiplier],
    [multiplierTenths],
    [cs.date || ''],
    [joinList_(cs.absentStudentIds, ', ')],
    [joinList_(cs.absentSeats, '、')],
    [payload.occurredAt || new Date().toISOString()]
  ]);

  if (Array.isArray(cs.templates)) {
    clearDynamicTable_(sheet, ROUTINE_TEMPLATE_START_COLUMN, ROUTINE_TEMPLATE_HEADERS.length);
    if (cs.templates.length) {
      const templateRows = cs.templates.map(item => [
        item.id || '',
        item.title || '',
        Number(item.defaultDelta) || 0,
        item.defaultSelected ? '是' : '否',
        item.enabled !== false ? '啟用' : '停用',
        Number(item.order) || 0,
        item.scope === 'today' ? '僅今日有效' : '每日固定',
        item.effectiveDate || ''
      ]);
      sheet.getRange(2, ROUTINE_TEMPLATE_START_COLUMN, templateRows.length, ROUTINE_TEMPLATE_HEADERS.length)
        .setValues(templateRows);
    }
  }

  if (cs.day && Array.isArray(cs.day.items)) {
    clearDynamicTable_(sheet, CLASS_DAY_START_COLUMN, CLASS_DAY_HEADERS.length);
    if (cs.day.items.length) {
      const dayDate = cs.day.date || cs.date || '';
      const dayRows = cs.day.items.map(item => [
        dayDate,
        item.itemId || '',
        item.title || '',
        item.committed ? '已打卡' : '未打卡',
        Number(item.committedDelta) || 0,
        Number(item.adjustmentDelta) || 0
      ]);
      sheet.getRange(2, CLASS_DAY_START_COLUMN, dayRows.length, CLASS_DAY_HEADERS.length)
        .setValues(dayRows);
    }
  }

  if (Array.isArray(cs.batches) && cs.batches.length && lastNonEmptyRow_(sheet, CLASS_BATCH_START_COLUMN) <= 1) {
    const batchRows = cs.batches.map(batch =>
      formatClassScoreBatchRow_(payload.occurredAt || new Date().toISOString(), batch.reverted ? 'class_score_undo' : 'class_score_batch', batch)
    );
    sheet.getRange(2, CLASS_BATCH_START_COLUMN, batchRows.length, CLASS_BATCH_HEADERS.length)
      .setValues(batchRows);
  }
}

function appendClassScoreBatch_(sheet, payload) {
  ensureClassScoreLayout_(sheet);
  const batch = payload.batch || {};
  const row = formatClassScoreBatchRow_(
    payload.occurredAt || new Date().toISOString(),
    payload.action || 'class_score_batch',
    batch
  );
  const batchLastRow = lastNonEmptyRow_(sheet, CLASS_BATCH_START_COLUMN);
  sheet.getRange(Math.max(batchLastRow + 1, 2), CLASS_BATCH_START_COLUMN, 1, CLASS_BATCH_HEADERS.length)
    .setValues([row]);
}

function formatClassScoreBatchRow_(occurredAt, action, batch) {
  const multiplierTenths = Number(batch.multiplierTenths) || 0;
  const multiplier = batch.multiplier !== undefined && batch.multiplier !== null
    ? Number(batch.multiplier) || 0
    : multiplierTenths / 10;
  const items = Array.isArray(batch.routineItems)
    ? batch.routineItems.map(item => {
      const delta = Number(item.delta) || 0;
      return (item.title || item.itemId || '') + '(' + (delta > 0 ? '+' : '') + delta + ')';
    }).join('、')
    : '';
  return [
    occurredAt,
    action === 'class_score_undo' ? '復原全班異動' : '全班異動入帳',
    batch.batchId || batch.id || '',
    batch.date || '',
    batch.kind === 'routine_adjust' ? '臨時加減' : '打卡入帳',
    items,
    Number(batch.classDelta) || 0,
    multiplier,
    Number(batch.appliedCount) || 0,
    joinList_(batch.excludedStudentIds, ', '),
    joinList_(batch.excludedSeats, '、'),
    batch.reverted ? '是' : '否'
  ];
}

function clearDynamicTable_(sheet, startColumn, columnCount) {
  const lastRow = lastNonEmptyRow_(sheet, startColumn);
  if (lastRow > 1) {
    sheet.getRange(2, startColumn, lastRow - 1, columnCount).clearContent();
  }
}

function joinList_(value, separator) {
  if (!Array.isArray(value)) return '';
  return value.map(item => String(item || '').trim()).filter(Boolean).join(separator);
}

function lastNonEmptyRow_(sheet, column) {
  const maxRows = sheet.getMaxRows();
  if (maxRows <= 0) return 0;
  const values = sheet.getRange(1, column, maxRows, 1).getValues();
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i][0] !== '') return i + 1;
  }
  return 0;
}

function safeSheetName_(value) {
  const cleaned = String(value || '未命名班級')
    .replace(/[\[\]*?:\/\\]/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || '未命名班級';
}

function uniqueSheetName_(spreadsheet, baseName, classId) {
  const names = new Set(spreadsheet.getSheets().map(sheet => sheet.getName()));
  if (!names.has(baseName)) return baseName;
  const suffix = ' (' + String(classId).slice(-6) + ')';
  return (baseName.slice(0, 100 - suffix.length) + suffix).slice(0, 100);
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
