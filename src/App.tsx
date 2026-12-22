import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import ClassScorePage from './ClassScorePage';
import ReadingPage from './ReadingPage';
import ClassBoardView from './ClassBoardView';
import { WeeklyRewardPreviewModal, WeeklyRewardSettingsPanel } from './WeeklyRewardModal';
import {
  completedWeekWindowsSince,
  DEFAULT_WEEKLY_REWARD_CONFIG,
  normalizeWeeklyRewardConfig,
  WEEKLY_REWARD_REASON,
  WEEKLY_REWARD_TYPE,
  weekWindowFromId,
  type WeeklyRewardConfig,
  type WeeklyRewardRun
} from './weeklyRewardModel';
import { createWeeklyRewardStore, weeklyRewardRefs } from './weeklyRewardStore';
import { addScore, formatClassScore, taiwanDateKey, toTenths, fromTenths } from './classScoreMath';
import { buildClassScoreBatchPayload, buildClassScoreSnapshotData, readClassScoreBackupSnapshot } from './classScoreBackup';
import { autoBatchIdForDate, evaluateAutoSchedule, normalizeAutoSchedule, selectAutoCommitItems } from './classScoreAuto';
import { classScoreRefs, createClassScoreStore } from './classScoreStore';
import type { ClassScoreAttendance, ClassScoreDay, ClassScoreState, RoutineItem } from './classScoreTypes';
import { ScoreImportModal } from './ScoreImportModal';
import { commitScoreChunk, scoreBatchChunks, undoScoreChunk, type ScoreEntry, type ScoreUndoItem } from './scoreBatches';
import { BulkStudentCodes } from './BulkStudentCodes';
import { IssueStudentCode, requestStudentApi, StudentLookup, studentApiUrl } from './StudentLookup';
import {
  DEFAULT_GROWTH_STAGE_STEPS, DEFAULT_GROWTH_THRESHOLDS, GROWTH_STAGE_SEGMENTS,
  growthStageFor, growthThresholdsFromSteps, normalizeGrowthThresholds
} from '../server/growth-stages.mjs';
import { initializeApp } from 'firebase/app';
import { 
  connectAuthEmulator,
  getAuth, 
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  reauthenticateWithCredential,
  EmailAuthProvider,
  updatePassword,
  sendPasswordResetEmail
} from 'firebase/auth';
import { 
  connectFirestoreEmulator,
  getFirestore, 
  collection, 
  addDoc, 
  updateDoc, 
  deleteDoc, 
  doc, 
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  onSnapshot, 
  serverTimestamp,
  query,
  where,
  increment,
  runTransaction,
  writeBatch
} from 'firebase/firestore';
import { 
  User, 
  Lock, 
  Plus, 
  Minus,
  Trash2, 
  Award, 
  LogOut, 
  UserPlus, 
  History,
  ArrowRight,
  CheckCircle,
  Settings,
  X,
  Users,
  List,
  Zap,
  Edit3,
  BarChart3,
  Download,
  Mail,
  AtSign,
  CloudUpload,
  Globe,
  Loader2,
  Crown,
  ChevronDown,
  PlusCircle,
  School,
  Copy,
  Pencil,
  Search,
  ArrowLeft,
  Hash,
  LayoutGrid, 
  Upload,
  FileInput,
  AlertCircle,
  Info,
  Sprout,
  BookOpen,
  RotateCcw,
  Gift
} from 'lucide-react';

// --- Firebase Configuration & Initialization ---
// 從環境變數讀取 Firebase 設定，並提供安全預設值以防編譯錯誤
// Firebase 網頁應用程式設定。請在根目錄的 .env 填入 Firebase Console 提供的值。
// 注意：Firebase 的網頁設定本來就會包含在前端檔案中；真正的資料保護必須依靠 Firestore 規則。
const useLocalFirebase = import.meta.env.DEV && import.meta.env.VITE_USE_LOCAL_FIREBASE === 'true';
const firebaseConfig = useLocalFirebase ? {
  apiKey: 'demo-api-key', authDomain: 'demo-studentpoints.firebaseapp.com',
  projectId: 'demo-studentpoints', appId: 'demo-studentpoints'
} : {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || undefined,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || undefined,
};
if (!firebaseConfig.apiKey || !firebaseConfig.authDomain || !firebaseConfig.projectId || !firebaseConfig.appId) {
  throw new Error('請先建立 .env 並填寫 VITE_FIREBASE_* 設定；參考 README.md');
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
if (useLocalFirebase) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}
// 這是 Firestore 資料路徑中的命名空間，並非 Firebase Web App ID。
// 沿用舊專案資料時，務必與原本的 __app_id 完全相同。
const appId = useLocalFirebase ? 'default-app-id' : import.meta.env.VITE_DATA_NAMESPACE || 'default-app-id';

// Firestore 一個 batch 最多可寫入 500 筆。保留餘裕，避免大型班級匯入時失敗。
const MAX_BATCH_WRITES = 450;
// 僅保存使用者主動選擇記住的教師 Email；絕不保存密碼或 Firebase 憑證。
const REMEMBERED_TEACHER_EMAIL_KEY = 'remembered_teacher_email';
const AUTO_LOGOUT_MINUTES_OPTIONS = [5, 15, 20, 30, 40, 60] as const;
const DEFAULT_AUTO_LOGOUT_MINUTES = 5;
const normalizeAutoLogoutMinutes = (value) => {
  if (value === null || value === undefined || value === '') return DEFAULT_AUTO_LOGOUT_MINUTES;
  const minutes = Number(value);
  return minutes === 0 || AUTO_LOGOUT_MINUTES_OPTIONS.includes(minutes as typeof AUTO_LOGOUT_MINUTES_OPTIONS[number])
    ? minutes
    : DEFAULT_AUTO_LOGOUT_MINUTES;
};
// 此信箱是唯一可在網站內審核教師申請的主要管理者。Firebase Auth
// 的 email 不可被其他帳號冒用，規則亦會再次限制此權限。
const PRIMARY_ADMIN_EMAIL = 'wantery@gmail.com';

const BUILT_IN_PRESETS = [
  { presetKey: 'positive', label: '優良', value: 1 },
  { presetKey: 'negative', label: '違規', value: -1 }
];

const DRAW_CARD_DEFAULTS = [
  ['class_applause', '全班讚賞卡', '全班給你 10 秒鐘的熱烈掌聲鼓勵。', 8, '#BCE0E6'],
  ['dj_song', '點歌 DJ 卡', '下課或潔牙後，挑選 2 首正向歌曲播放給全班聽。', 7, '#FFE58F'],
  ['class_bonus', '全班加分卡', '老師幫全班加上 5 個榮譽點數。', 7, '#BCE2CE'],
  ['self_bonus', '自己加分卡', '老師幫你加上 10 個榮譽點數。', 7, '#F7C699'],
  ['snack_1', '活力補給卡', '可以兌換 1 包餅乾。', 7, '#FAD199'],
  ['snack_2', '活力加倍卡', '可以兌換 2 包餅乾。', 7, '#FAD199'],
  ['drink_1', '精力補給卡', '可以兌換一瓶飲料。', 7, '#BCE2F7'],
  ['less_homework', '作業少寫卡', '課文寫前面一半，另一半用唸的。', 7, '#BCE2F7'],
  ['exam_hint', '考試有神卡', '小考時，老師可以提示一題不會的題目。', 7, '#BCE2CE'],
  ['stationery', '文具兌換卡', '可以兌換紅筆、藍筆或橡皮擦。', 7, '#F7C6CC'],
  ['nap_free', '午休自由卡', '午休時間可安靜做自己的事或寫功課。', 7, '#BCE2E6'],
  ['show_toy', '今日炫寶卡', '今天可以帶一個玩具到校並於下課使用。', 7, '#D6C4E8'],
  ['recess_free', '下課自由卡', '可以自由下課。', 7, '#FAD199'],
  ['super_lucky', '超級幸運卡', '可以再抽兩張卡片！', 2, '#FFE066'],
  ['double_points', '加分加倍卡', '老師幫你加上 20 個榮譽點數。', 2, '#F7C6D0'],
  ['teacher_help', '老師代勞卡', '老師幫你抄一天的聯絡簿。', 2, '#D6C4E8'],
  ['warm_card', '溫馨卡片卡', '獲得老師寫的一張鼓勵小卡。', 2, '#F7C6CC']
].map(([id, name, desc, weight, borderColor]) => ({ id, name, desc, weight, borderColor, enabled: true }));

const CARD_IMAGE_FILE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,80}\.(jpg|jpeg|png|webp)$/i;
const cardImageUrl = (cardOrImageKey) => {
  const imageFile = typeof cardOrImageKey === 'object' ? cardOrImageKey?.imageFile : '';
  if (imageFile && CARD_IMAGE_FILE_PATTERN.test(imageFile)) return `${import.meta.env.BASE_URL}reward-cards/${imageFile}`;
  const imageKey = typeof cardOrImageKey === 'object' ? cardOrImageKey?.imageKey : cardOrImageKey;
  return `${import.meta.env.BASE_URL}reward-cards/${imageKey || 'class_applause'}.jpg`;
};
const withCardImages = (cards) => cards.map(card => ({ ...card, imageKey: card.imageKey || card.id || 'class_applause' }));
const CARD_IMAGE_OPTIONS = DRAW_CARD_DEFAULTS.map(card => ({ id: String(card.id), name: String(card.name), file: `${card.id}.jpg` }));
const drawCardStorageKey = (teacherId) => `studentpoints_draw_cards_${teacherId}`;
const DRAW_HISTORY_TYPE = '兌點抽卡';

type StudentDrawSession = {
  id: string;
  classId: string;
  studentId: string;
  presetId: string;
  cost: number;
};

type StudentDrawCard = {
  id: string;
  name: string;
  desc: string;
  imageFile: string;
  borderColor: string;
};

type StudentDrawRecord = {
  classId: string;
  studentId: string;
  presetId: string;
  cost: number;
  card: StudentDrawCard;
};

const isDrawPreset = (preset) => preset?.drawCard === true && preset.isRedemption === true &&
  Number.isSafeInteger(preset.value) && preset.value < 0;
const studentDraws = (classId: string) => collection(db, 'artifacts', appId, 'public', 'data', 'classes', classId, 'student_draws');

function readDrawSession(key: string): StudentDrawSession | null {
  try {
    return JSON.parse(sessionStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

function saveDrawSession(key: string, session: StudentDrawSession | null) {
  try {
    if (session) sessionStorage.setItem(key, JSON.stringify(session));
    else sessionStorage.removeItem(key);
  } catch { /* Session remains available until this page closes. */ }
}

function selectStudentDrawCard(cards, random: number): StudentDrawCard {
  const eligible = cards.filter(card => card && card.enabled !== false && Number.isFinite(Number(card.weight)) && Number(card.weight) > 0);
  const totalWeight = eligible.reduce((sum, card) => sum + Number(card.weight), 0);
  if (!eligible.length || !Number.isFinite(totalWeight)) throw new Error('班級目前沒有可抽出的獎卡。');
  let remaining = random * totalWeight;
  const card = eligible.find(item => {
    remaining -= Number(item.weight);
    return remaining < 0;
  }) ?? eligible[eligible.length - 1];
  const defaultFile = `${card.imageKey || card.id}.jpg`;
  return {
    id: String(card.id || 'custom').slice(0, 120),
    name: (String(card.name || '').trim() || '自訂獎卡').slice(0, 120),
    desc: String(card.desc ?? '').slice(0, 2000),
    imageFile: CARD_IMAGE_FILE_PATTERN.test(card.imageFile || '') ? card.imageFile
      : CARD_IMAGE_FILE_PATTERN.test(defaultFile) ? defaultFile : 'class_applause.jpg',
    borderColor: /^#[0-9a-f]{6}$/i.test(card.borderColor) ? card.borderColor : '#BCE2F7'
  };
}
const teacherDashboardBackgroundUrl = `${import.meta.env.BASE_URL}forest-assets/teacher-dashboard-paper-forest.png`;
const teacherTopbarOverlayUrl = `${import.meta.env.BASE_URL}forest-assets/teacher-topbar-forest-overlay.png`;
const honorBoardFrameUrl = `${import.meta.env.BASE_URL}forest-assets/honor-board-frame.png`;
const honorGoldMedalUrl = `${import.meta.env.BASE_URL}forest-assets/honor-medal-gold.png`;
const honorSilverMedalUrl = `${import.meta.env.BASE_URL}forest-assets/honor-medal-silver.png`;
const honorBronzeMedalUrl = `${import.meta.env.BASE_URL}forest-assets/honor-medal-bronze.png`;

const resolveActionPresets = (storedPresets) => {
  const defaults = BUILT_IN_PRESETS.map(fallback =>
    storedPresets.find(preset => preset.presetKey === fallback.presetKey) || fallback
  );
  return [...defaults, ...storedPresets.filter(preset => !preset.presetKey)];
};

const growthStepsFromThresholds = (configuredThresholds = DEFAULT_GROWTH_THRESHOLDS) => {
  const thresholds = normalizeGrowthThresholds(configuredThresholds);
  return GROWTH_STAGE_SEGMENTS.map(({ stageCount }, index) => {
    const prev = index === 0 ? 0 : thresholds[index - 1];
    const span = Math.max(1, thresholds[index] - prev);
    return Math.max(1, Math.round(span / stageCount));
  });
};

const groupContribution = (student, groupPoints, divisor, includeInPersonalTotal = true) => {
  if (!includeInPersonalTotal || student.groupId == null) return 0;
  return Number(groupPoints[student.groupId] || 0) / (Number(divisor) || 1);
};
const groupLabelFor = (groupNames: Record<string, string> | undefined | null, groupId: number | string) => {
  const custom = String(groupNames?.[String(groupId)] || '').trim();
  return custom || `第 ${groupId} 組`;
};

const pointValue = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
// points 是可兌換的基礎點數；舊資料尚未建立 performancePoints 時，先以既有 points 作為累積表現的基準。
const performanceBasePointsFor = (student) =>
  typeof student.performancePoints === 'number' ? student.performancePoints : pointValue(student.points);
const availablePointsFor = (student, groupPoints = {}, divisor = 1, includeInPersonalTotal = true) =>
  pointValue(student.points) + groupContribution(student, groupPoints, divisor, includeInPersonalTotal);
const performancePointsFor = (student, groupPoints = {}, divisor = 1, includeInPersonalTotal = true) =>
  performanceBasePointsFor(student) + groupContribution(student, groupPoints, divisor, includeInPersonalTotal);

const formatPoints = (value) => formatClassScore(Number(value));
const writeNewStudents = async (write: (fields: { joinedDate?: string }) => Promise<unknown>) => {
  try {
    await write({ joinedDate: taiwanDateKey() });
  } catch (error: any) {
    if (error?.code !== 'permission-denied') throw error;
    // Older production rules still accept createdAt, which records the same enrollment event.
    await write({});
  }
};
const formatStudentCardPoints = (value) => {
  const rounded = Math.round(Number(value || 0) * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};
const isThreeCharacterName = (name) => Array.from(String(name || '').trim()).length === 3;
const GROWTH_STAGE_LABELS = [
  '破土小捲芽', '雙葉小精靈', '四葉幸運苗', '展枝小樹苗',
  '陽光綠蔭樹', '藍鳥築巢樹', '春櫻花語樹', '黃金豐收樹',
  '松鼠螢火樹', '金葉兔兔樹', '秘密基地樹', '藍晶星光樹',
  '烈焰楓紅樹', '彩虹奇遇樹', '雪狐冬夢樹', '星空貓頭鷹',
  '光之秘境樹', '夢幻樹屋王國'
];
const GROWTH_CODEX_CHAPTERS = [
  { id: 'sprout', title: '萌芽幼苗期', range: [0, 3] },
  { id: 'bloom', title: '成樹花果期', range: [4, 7] },
  { id: 'habitat', title: '生態樹屋期', range: [8, 11] },
  { id: 'fantasy', title: '四季奇幻期・最終滿級', range: [12, 17], sealed: true },
];
const GROWTH_SEALED_START_INDEX = 12; // 第 13～18 階未解鎖前以神秘種子封印卡呈現
const growthStageImageUrl = (stageIndex: number) =>
  `${import.meta.env.BASE_URL}forest-assets/growth-stages-18/student-growth-stage-${String(Math.max(0, Math.min(17, stageIndex)) + 1).padStart(2, '0')}.png`;
const timestampToMillis = (value: any) => {
  if (!value) return Number.POSITIVE_INFINITY;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?.seconds === 'number') return value.seconds * 1000;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
};
const growthStageMilestonesFor = (configuredThresholds = DEFAULT_GROWTH_THRESHOLDS) => {
  const [phase2, phase3, phase4, maxStage] = normalizeGrowthThresholds(configuredThresholds);
  const bounds = [0, phase2, phase3, phase4, maxStage];
  const starts: number[] = [];
  GROWTH_STAGE_SEGMENTS.forEach(({ stageCount }, segmentIndex) => {
    const start = bounds[segmentIndex];
    const span = Math.max(1, bounds[segmentIndex + 1] - start);
    for (let offset = 0; offset < stageCount; offset += 1) {
      starts.push(Math.round((start + (span * offset) / stageCount) * 10) / 10);
    }
  });
  starts.push(maxStage);
  return starts;
};
const OCEAN_STAGE_LABELS = [
  '海底起點', '珊瑚初芽', '珊瑚分枝', '粉紅珊瑚', '雙色珊瑚', '藍魚初訪',
  '小丑魚家', '銀魚成群', '沙地海星', '礁縫小蝦', '海草藏馬', '海龜來訪',
  '珊瑚花園', '魟魚掠影', '日照礁谷', '夜海微光', '礁門巡遊', '萬魚歸礁',
];
const SPACE_STAGE_LABELS = [
  '火箭藍圖', '引擎組裝', '火箭成形', '發射待命', '點火升空', '環繞地球',
  '飛向月球', '月面著陸', '月車巡遊', '月面基地', '衛星入軌', '抵達火星',
  '火星探谷', '初見土環', '星雲探秘', '艙體對接', '環站組裝', '星際家園',
];
const SPACE_CARD_SKIES = [
  '#d7f0fd', '#b6e5fe', '#b9e7fd', '#b7e3fd', '#b9e7fd', '#b4e4fe',
  '#b2ddfd', '#b4cffd', '#afd5fd', '#b2e1fd', '#b4e3fd', '#f9c8a8',
  '#fbcdae', '#d9bdfd', '#d1c2fc', '#cebffd', '#d3c0fd', '#d3c0fd',
];
const SPACE_CODEX_CHAPTERS = ['火箭準備期', '升空登月期', '基地探測期', '深空探索期・最終滿級'];
const BAKERY_STAGE_LABELS = [
  '麵粉雞蛋', '揉捏麵團', '手工餅乾', '紙杯蛋糕', '草莓鬆餅', '甜甜圈塔',
  '焦糖布丁', '格紋果派', '雙層蛋糕', '馬卡龍盒', '麵包小攤', '甜點餐車',
  '森林咖啡', '花房甜點', '木馬甜屋', '午茶洋房', '糖果廣場', '糖果城堡',
];
const BAKERY_CODEX_CHAPTERS = ['烘焙入門', '甜點出爐', '開店試營運', '夢幻甜點街・最終滿級'];
const BAKERY_CARD_SKIES = [
  '#fceae2', '#fbe8e2', '#fceae2', '#fbeae3', '#fceae2', '#fcebe3',
  '#fceae4', '#fbe9e2', '#fdebe2', '#fceae1', '#fceae3', '#fbeae4',
  '#fce8e1', '#fbe8e3', '#fce7e2', '#fce9e3', '#f1dae7', '#fce9e2',
];
const MAGIC_STAGE_LABELS = [
  '金羽筆記', '翠玉魔藥', '星願魔杖', '符文寶典', '紫晶魔環', '紫帽梟鳥',
  '飛天掃帚', '煉金魔釜', '星花溫室', '鐘樓書院', '星象儀台', '紫晶靈樹',
  '幻彩角獸', '熾焰鳳凰', '冰晶雪殿', '抱月星龍', '浮空聖塔', '天空學園',
];
const MAGIC_CARD_SKIES = [
  '#f3ecfe', '#e3f5f3', '#f1e8fe', '#faf0e1', '#ebe3fe', '#e6f0fc',
  '#eee6fc', '#f5e7fa', '#e4f4ec', '#e4ecfb', '#e2ebfa', '#ece3fc',
  '#f8e9f6', '#fcebd8', '#dff1fe', '#d8defb', '#dfd9fb', '#eae0fc',
];
const MAGIC_CODEX_CHAPTERS = ['見習準備期', '法術修煉期', '學院探索期', '傳說幻獸期・最終滿級'];
const illustratedGrowthImageUrl = (style: 'space' | 'bakery' | 'magic', stageIndex: number) =>
  `${import.meta.env.BASE_URL}${style}-theme/${style}-growth-${String(stageIndex + 1).padStart(2, '0')}.png`;
const magicThemeCssVars = {
  '--magic-dashboard': `url("${import.meta.env.BASE_URL}magic-theme/dashboard.png")`,
  '--magic-topbar': `url("${import.meta.env.BASE_URL}magic-theme/topbar.png")`,
  '--magic-honor-board': `url("${import.meta.env.BASE_URL}magic-theme/honor.png")`,
  '--magic-medal-gold': `url("${import.meta.env.BASE_URL}magic-theme/honor-medal-gold.png")`,
  '--magic-medal-silver': `url("${import.meta.env.BASE_URL}magic-theme/honor-medal-silver.png")`,
  '--magic-medal-bronze': `url("${import.meta.env.BASE_URL}magic-theme/honor-medal-bronze.png")`,
  '--magic-card-corner': `url("${import.meta.env.BASE_URL}magic-theme/student-card-star-top-right.png")`,
} as React.CSSProperties;

const QUOTA_HOLD_KEY = 'studentpoints_quota_hold';

const readQuotaHold = () => {
  try {
    const raw = readLocal(QUOTA_HOLD_KEY);
    if (!raw) return null;
    const hold = JSON.parse(raw);
    return hold?.expiresAt > Date.now() ? hold : null;
  } catch { return null; }
};

const pacificReset = () => {
  const zone = 'America/Los_Angeles';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date()).reduce((result, part) => ({ ...result, [part.type]: part.value }), {} as Record<string, string>);
  const nextDay = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1));
  let timestamp = nextDay.getTime();
  // 以 IANA 時區反覆校正，正確處理夏令時間的 UTC 位移。
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const offsetLabel = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(timestamp)).find(part => part.type === 'timeZoneName')?.value || 'GMT-08:00';
    const offset = offsetLabel.match(/^GMT([+-])(\d{2}):(\d{2})$/);
    const minutes = offset ? (Number(offset[2]) * 60 + Number(offset[3])) * (offset[1] === '+' ? 1 : -1) : -480;
    timestamp = nextDay.getTime() - minutes * 60 * 1000;
  }
  return timestamp;
};

const isQuotaError = (error) => {
  const message = `${error?.code || ''} ${error?.message || error || ''}`.toLowerCase();
  return /resource-exhausted|quota|rate.?limit|too many requests|limit exceeded/.test(message);
};

const normalizeSeatNumber = (value) => {
  const trimmed = String(value ?? '').trim();
  return /^\d+$/.test(trimmed) ? String(Number(trimmed)) : trimmed;
};

const normalizeGender = (value) => {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === '男' || normalized === 'male' || normalized === 'm') return 'male';
  if (normalized === '女' || normalized === 'female' || normalized === 'f') return 'female';
  return '';
};

const parseBatchStudents = (input) => input
  .split(/\r?\n/)
  .map((rawLine, index) => {
    const line = rawLine.trim();
    if (!line) return null;

    // 支援「01 王小明 男」、「01,王小明,女」、「01. 王小明」與僅輸入姓名。
    const numbered = line.match(/^(\d+)\s*[,.、，\t ]+(.+?)(?:\s*[,.、，\t ]+(男|女|male|female|m|f))?$/i);
    if (numbered) {
      return { studentNumber: numbered[1], name: numbered[2].trim(), gender: normalizeGender(numbered[3]), line: index + 1 };
    }
    if (/^\d+$/.test(line)) return { studentNumber: '', name: '', gender: '', line: index + 1 };
    return { studentNumber: '', name: line, gender: '', line: index + 1 };
  })
  .filter(Boolean);

// Apps Script Web App 的 no-cors 回應不可讀取；記錄失敗不得影響 Firestore 正式加扣分。
const postSheetEvent = (url, payload) => {
  if (!url) return;
  fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(payload)
  }).catch((error) => console.error('Google 試算表記錄請求失敗', error));
};

// 儲存空間可能在無痕瀏覽、瀏覽器限制或 iframe 中不可用；不可因此讓畫面崩潰。
const readLocal = (key) => {
  try { return typeof window !== 'undefined' ? window.localStorage.getItem(key) || '' : ''; }
  catch { return ''; }
};
const writeLocal = (key, value) => {
  try { window.localStorage.setItem(key, value); } catch { /* 不支援儲存時僅保留當前分頁狀態 */ }
};
const removeLocal = (key) => {
  try { window.localStorage.removeItem(key); } catch { /* ignore */ }
};
const initialStudentClass = () => {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  return params.get('mode') === 'student';
};

// 只更新 Firestore 文件有改變的學生，維持其他學生物件參照，減少卡片重繪。
const applyStudentChanges = (byId: Map<string, any>, snapshot: any) => {
  snapshot.docChanges().forEach((change) => {
    if (change.type === 'removed') byId.delete(change.doc.id);
    else byId.set(change.doc.id, { id: change.doc.id, ...change.doc.data() });
  });
  return Array.from(byId.values()).sort((a, b) =>
    (parseInt(a.studentNumber, 10) || 0) - (parseInt(b.studentNumber, 10) || 0)
  );
};


// --- UI Feedback Context (取代原生 alert 與 confirm，提供更佳的使用者體驗) ---
const UIContext = createContext(null);
const WEBSITE_STYLES = [
  { id: 'forest', label: '生命成長' },
  { id: 'ocean', label: '海洋復育' },
  { id: 'space', label: '星際探索' },
  { id: 'bakery', label: '甜點烘焙坊' },
  { id: 'magic', label: '魔法學院' },
] as const;
type WebsiteStyle = typeof WEBSITE_STYLES[number]['id'];
const stageLabels = {
  forest: GROWTH_STAGE_LABELS,
  ocean: OCEAN_STAGE_LABELS,
  space: SPACE_STAGE_LABELS,
  bakery: BAKERY_STAGE_LABELS,
  magic: MAGIC_STAGE_LABELS,
};

function illustratedCardStyle(style: WebsiteStyle, stage: number, availableScore: number, performanceScore: number, fontScale = 1): React.CSSProperties | undefined {
  if (style !== 'space' && style !== 'bakery' && style !== 'magic') return undefined;
  const skies = style === 'bakery' ? BAKERY_CARD_SKIES : style === 'magic' ? MAGIC_CARD_SKIES : SPACE_CARD_SKIES;
  const scoreCharacters = formatStudentCardPoints(availableScore).length + formatStudentCardPoints(performanceScore).length;
  const artUrl = `url("${illustratedGrowthImageUrl(style, stage)}")`;
  const scoreFit = `${165 / (scoreCharacters + 2)}cqi`;
  if (style === 'magic') {
    return {
      '--space-card-sky': skies[stage],
      '--space-card-art': artUrl,
      '--space-card-font-scale': fontScale,
      '--space-score-fit': scoreFit,
    } as React.CSSProperties;
  }
  return {
    '--growth-card-sky': skies[stage],
    '--growth-card-art': artUrl,
    '--growth-card-font-scale': fontScale,
    '--growth-score-fit': scoreFit,
  } as React.CSSProperties;
}
const WebsiteStyleContext = createContext({
  style: 'forest' as WebsiteStyle,
  changeStyle: (_value: string) => {},
});

function useUI() {
  return useContext(UIContext);
}

// --- Main Application Component ---
export default function App() {
  const [websiteStyle, setWebsiteStyle] = useState<WebsiteStyle>(() =>
    WEBSITE_STYLES.find(({ id }) => id === readLocal('studentpoints_website_style'))?.id ?? 'forest'
  );
  const changeStyle = (value: string) => {
    const selected = WEBSITE_STYLES.find(({ id }) => id === value);
    if (!selected) return;
    setWebsiteStyle(selected.id);
    writeLocal('studentpoints_website_style', selected.id);
  };
  const [user, setUser] = useState(null);
  const [teacherProfile, setTeacherProfile] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  // 教師授權必須來自 Firebase Auth UID + 伺服器可驗證的教師設定，不採用 localStorage。
  const teacherId = (user && !user.isAnonymous && teacherProfile) ? teacherProfile.teacherId : '';
  const isLoggedIn = Boolean(teacherId);
  // 既有學生網址轉到個人查詢，班級代碼只作為班級識別。
  const [viewMode, setViewMode] = useState(() => initialStudentClass() ? 'student-personal' : 'teacher');

  // 全域提示訊息 (Toast) 與確認對話框 (Confirm Modal) 狀態
  const [toast, setToast] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [quotaHold, setQuotaHold] = useState(readQuotaHold);

  // 顯示非阻斷式通知訊息
  const notify = useCallback((message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
  }, []);

  // 自動關閉 Toast
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  // 顯示自訂確認視窗
  const askConfirm = useCallback((title, message, onConfirm, isDanger = false) => {
    setConfirmDialog({ title, message, onConfirm, isDanger });
  }, []);
  const reportQuotaError = useCallback((error, service = 'Firestore') => {
    if (!isQuotaError(error)) return false;
    const expiresAt = pacificReset();
    const resetAt = new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'short'
    }).format(new Date(expiresAt));
    const hold = { service, expiresAt, resetAt };
    writeLocal(QUOTA_HOLD_KEY, JSON.stringify(hold));
    setQuotaHold(hold);
    return true;
  }, []);
  const uiValue = useMemo(() => ({ notify, askConfirm, reportQuotaError }), [notify, askConfirm, reportQuotaError]);

  useEffect(() => {
    if (!quotaHold) return undefined;
    const clearWhenReset = () => {
      if (quotaHold.expiresAt <= Date.now()) {
        removeLocal(QUOTA_HOLD_KEY);
        setQuotaHold(null);
      }
    };
    clearWhenReset();
    const timer = window.setInterval(clearWhenReset, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [quotaHold]);

  // 初次啟動時恢復 Firebase 本機 session，不會因縮小或切換分頁主動登出。
  useEffect(() => {
    removeLocal('teacher_id'); // 清理舊版不具權限效力的教師登入旗標。
    let active = true;
    let unsubscribeProfile = () => {};
    let unsubscribeAuth = () => {};
    const observeAuth = async (currentUser) => {
      unsubscribeProfile();
      unsubscribeProfile = () => {};
      if (!active) return;
      setUser(currentUser);
      setTeacherProfile(null);
      setAuthError('');
      if (currentUser && !currentUser.isAnonymous) {
        const profileRef = doc(db, 'artifacts', appId, 'public', 'data', 'teachers', currentUser.uid);
        unsubscribeProfile = onSnapshot(profileRef, snap => {
          if (!active || auth.currentUser?.uid !== currentUser.uid) return;
          setTeacherProfile(snap.exists() ? snap.data() : null);
          setAuthReady(true);
        }, err => {
          console.error('讀取教師權限失敗', err);
          if (active) {
            setTeacherProfile(null);
            setAuthError('無法讀取教師授權，請檢查 Firestore 安全規則。');
            setAuthReady(true);
          }
        });
        return;
      }
      setAuthReady(true);
    };

    // 先指定 local persistence，再開始觀察恢復中的 Firebase session；不以 localStorage 判斷教師身分。
    const startAuthObserver = async () => {
      try {
        await setPersistence(auth, browserLocalPersistence);
      } catch (err) {
        // 無痕模式或瀏覽器儲存空間政策可能拒絕持久化，仍讓 Firebase 以可用的 session 繼續運作。
        console.warn('無法設定本機登入持久化', err);
      }
      if (active) unsubscribeAuth = onAuthStateChanged(auth, observeAuth);
    };
    void startAuthObserver();
    return () => { active = false; unsubscribeAuth(); unsubscribeProfile(); };
  }, []);

  useEffect(() => {
    const updateConnection = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', updateConnection);
    window.addEventListener('offline', updateConnection);
    return () => {
      window.removeEventListener('online', updateConnection);
      window.removeEventListener('offline', updateConnection);
    };
  }, []);

  const handleLogout = useCallback(async () => {
    // 確實從 Firebase 登出，不能只清除前端的教師 ID。
    await signOut(auth);
  }, []);

  const boardParams = new URLSearchParams(window.location.search);
  if (boardParams.get('view') === 'class-board') {
    const classId = boardParams.get('classId') || '';
    if (!authReady) return <p role="status" className="p-8 text-center">正在恢復登入狀態…</p>;
    if (!isLoggedIn || !/^[\w-]{1,128}$/.test(classId)) return <p className="p-8 text-center">請先登入教師帳戶，並從全班頁開啟投影。</p>;
    return <div className="forest-app min-h-screen font-sans" data-website-style={websiteStyle} style={websiteStyle === 'magic' ? magicThemeCssVars : undefined}>
      <div className="forest-dashboard min-h-screen" style={{ '--teacher-forest-background': `url("${teacherDashboardBackgroundUrl}")` } as React.CSSProperties}>
        <ClassBoardView db={db} namespace={appId} classId={classId} />
      </div>
    </div>;
  }

  // 連線載入畫面
  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-slate-500 flex flex-col items-center animate-pulse">
          <Award className="w-12 h-12 mb-4 text-indigo-500" />
          <p className="font-medium">正在恢復登入狀態...</p>
        </div>
      </div>
    );
  }
  if (authError) {
    return <div className="min-h-screen flex flex-col gap-4 items-center justify-center p-5 bg-slate-50">
      <AlertCircle className="w-10 h-10 text-red-500" />
      <p className="text-sm text-red-700 text-center">{authError}</p>
      <button className="bg-indigo-600 text-white rounded-lg px-4 py-2" onClick={() => window.location.reload()}>重新連線</button>
    </div>;
  }

  return (
    <UIContext.Provider value={uiValue}>
      <WebsiteStyleContext.Provider value={{ style: websiteStyle, changeStyle }}>
      <div
        data-website-style={websiteStyle}
        style={websiteStyle === 'magic' ? magicThemeCssVars : undefined}
        className="forest-app min-h-screen bg-slate-100 font-sans text-slate-800 relative"
      >
        {!isOnline && (
          <div className="sticky top-0 z-[110] bg-amber-500 px-4 py-2 text-center text-sm font-medium text-amber-950">
            目前離線：資料會在重新連線後同步；請勿關閉尚未完成的操作。
          </div>
        )}
        {quotaHold && <QuotaHoldModal hold={quotaHold} />}
        
        {/* 全域 Toast 提示元件 */}
        {toast && (
          <div className="fixed bottom-6 right-6 z-[100] animate-bounce">
            <div className={`flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-xl border text-sm font-medium ${
              toast.type === 'error' 
                ? 'bg-red-600 text-white border-red-700' 
                : toast.type === 'info'
                ? 'bg-slate-800 text-white border-slate-700'
                : 'bg-emerald-600 text-white border-emerald-700'
            }`}>
              {toast.type === 'error' ? <AlertCircle className="w-4 h-4 flex-shrink-0" /> : <CheckCircle className="w-4 h-4 flex-shrink-0" />}
              <span>{toast.message}</span>
            </div>
          </div>
        )}

        {/* 全域確認對話框 (Confirm Modal) */}
        {confirmDialog && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-[90] backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 animate-fade-in-up">
              <h3 className="text-lg font-bold text-slate-800 mb-2">{confirmDialog.title}</h3>
              <p className="text-sm text-slate-600 whitespace-pre-line mb-6">{confirmDialog.message}</p>
              <div className="flex justify-end gap-3">
                <button
                  onClick={() => setConfirmDialog(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition"
                >
                  取消
                </button>
                <button
                  onClick={() => {
                    const action = confirmDialog.onConfirm;
                    setConfirmDialog(null);
                    if (action) action();
                  }}
                  className={`px-4 py-2 text-sm font-bold text-white rounded-lg shadow-md transition ${
                    confirmDialog.isDanger ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'
                  }`}
                >
                  確定執行
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 路由切換：學生查分系統 vs 教師系統 */}
        {viewMode === 'student-personal' ? (
          <StudentLookup
            onBack={() => {
              if (new URLSearchParams(window.location.search).get('mode') === 'student') {
                window.history.replaceState(null, '', window.location.pathname);
              }
              setViewMode('teacher');
            }}
            growthFor={standing => {
              const stage = growthStageFor(standing.performanceTotal, standing.growthThresholds);
              return { name: GROWTH_STAGE_LABELS[stage], image: growthStageImageUrl(stage) };
            }}
            renderGrowth={(standing, onBack) => <StudentGrowthCodex performanceTotal={standing.performanceTotal}
              growthThresholds={standing.growthThresholds} onBack={onBack} />}
            renderRewards={(cards, onBack) => <StudentRewardGuide cards={cards} onBack={onBack} />}
            renderRecords={(token, standing, onOpen, selected) => <PersonalRecords token={token} student={standing} onOpen={onOpen} selected={selected} />} />
        ) : user && !user.isAnonymous && !isLoggedIn ? (
          <PendingTeacherApproval
            user={user}
            onLogout={handleLogout}
          />
        ) : !isLoggedIn ? (
          <LoginPage
            onGoToStudent={() => setViewMode('student-personal')}
          />
        ) : (
          <Dashboard 
            user={user} 
            teacherId={teacherId} 
            onLogout={handleLogout} 
          />
        )}
      </div>
      </WebsiteStyleContext.Provider>
    </UIContext.Provider>
  );
}

function QuotaHoldModal({ hold }) {
  return (
    <div className="fixed inset-0 z-[130] bg-slate-950/70 flex items-center justify-center p-4 backdrop-blur-sm" role="alertdialog" aria-modal="true" aria-labelledby="quota-hold-title">
      <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl overflow-hidden animate-fade-in-up">
        <div className="bg-amber-500 p-5 text-amber-950 flex items-start gap-3"><AlertCircle className="w-7 h-7 shrink-0" /><div><h2 id="quota-hold-title" className="font-bold text-lg">免費用量暫停保護已啟動</h2><p className="text-sm mt-1">{hold.service} 回報配額或速率限制，網站已暫停操作以避免持續失敗。</p></div></div>
        <div className="p-5 space-y-3 text-sm text-slate-600"><p>預計重新計算時間：<strong className="text-slate-900">{hold.resetAt}（台灣時間）</strong></p><p>此時間依 Firestore 每日免費額度的美國太平洋時間午夜推算。時間到後此瀏覽器會自動解除暫停；若雲端仍拒絕請求，請至 Firebase Console 確認用量。</p><p className="rounded-lg bg-slate-100 p-3 text-xs">Google Apps Script 的 no-cors 回應無法由瀏覽器讀取配額狀態；GitHub Pages 若用量超限可能直接無法載入頁面，因此兩者無法在頁內預先偵測。</p></div>
      </div>
    </div>
  );
}

// --- 教師登入與註冊頁面 ---
function LoginPage({ onGoToStudent }) {
  const { notify } = useUI();
  const [isRegistering, setIsRegistering] = useState(false);
  const [inputId, setInputId] = useState(() => readLocal(REMEMBERED_TEACHER_EMAIL_KEY));
  const [inputPassword, setInputPassword] = useState('');
  const [rememberEmail, setRememberEmail] = useState(() => Boolean(readLocal(REMEMBERED_TEACHER_EMAIL_KEY)));
  const [applicantName, setApplicantName] = useState('');
  const [organization, setOrganization] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const email = inputId.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) { setError('請輸入有效的電子郵件地址'); return; }
    if (inputPassword.length < 8) { setError('密碼至少需要 8 個字元'); return; }
    if (isRegistering && (!applicantName.trim() || !organization.trim())) {
      setError('請填寫姓名與學校／單位，供主要管理者審核'); return;
    }
    setLoading(true);
    try {
      await setPersistence(auth, browserLocalPersistence);
      if (isRegistering) {
        const credential = await createUserWithEmailAndPassword(auth, email, inputPassword);
        if (email === PRIMARY_ADMIN_EMAIL) {
          // 主要管理者可自助建立自己的教師設定，其他帳號一律只能提出申請。
          await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'teachers', credential.user.uid), {
            teacherId: credential.user.uid,
            email, backupUrl: '', autoLogoutMinutes: DEFAULT_AUTO_LOGOUT_MINUTES, createdAt: serverTimestamp()
          });
          notify('主要管理者帳號建立成功，已登入。');
        } else {
          await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'teacher_requests', credential.user.uid), {
            uid: credential.user.uid,
            email,
            name: applicantName.trim(),
            organization: organization.trim(),
            status: 'pending',
            createdAt: serverTimestamp()
          });
          notify('教師申請已送出，請等待主要管理者審核。', 'info');
        }
      } else {
        await signInWithEmailAndPassword(auth, email, inputPassword);
        // 只有成功登入後才記住帳號；密碼與 Firebase 憑證一律不寫入 localStorage。
        if (rememberEmail) writeLocal(REMEMBERED_TEACHER_EMAIL_KEY, email);
        else removeLocal(REMEMBERED_TEACHER_EMAIL_KEY);
      }
      setInputPassword('');
    } catch (err) {
      console.error('Firebase 教師驗證失敗', err);
      const code = err?.code || '';
      setError(code === 'auth/email-already-in-use' ? '此信箱已註冊，請直接登入' :
        code === 'auth/weak-password' ? '密碼強度不足' :
        code === 'auth/invalid-credential' ? '電子郵件或密碼不正確' :
        '驗證失敗，請確認電子郵件、密碼及網路連線');
    } finally { setLoading(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-indigo-500 to-purple-600 p-4">
      <div className="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-md transition-all duration-300">
        <div className="text-center mb-8">
          <div className="bg-indigo-100 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
            <Award className="w-8 h-8 text-indigo-600" />
          </div>
          <h1 className="text-2xl font-bold text-slate-800">
            {isRegistering ? '註冊教師帳號' : '教師登入系統'}
          </h1>
          <p className="text-slate-500 text-sm mt-2">學生優良點數管理平台</p>
          {!isRegistering && (
            <button
              type="button"
              onClick={onGoToStudent}
              className="mt-4 inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-50 px-4 py-2.5 text-sm font-bold text-emerald-700 transition hover:bg-emerald-100 focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <Search className="w-4 h-4" aria-hidden="true" /> 學生個人查詢
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              教師電子郵件
            </label>
            <div className="relative">
              <User className="absolute left-3 top-3 w-5 h-5 text-slate-400" />
              <input
                type="email"
                autoComplete="username"
                value={inputId}
                onChange={(e) => setInputId(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition"
                placeholder="例如：teacher@example.com"
              />
            </div>
            {isRegistering && (
              <p className="text-xs text-slate-400 mt-1">帳號建立後需由主要管理者審核；密碼不會存入 Firestore</p>
            )}
          </div>

          {!isRegistering && (
            <div className="flex items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberEmail}
                  onChange={(e) => setRememberEmail(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                記住這台裝置的帳號
              </label>
              {readLocal(REMEMBERED_TEACHER_EMAIL_KEY) && (
                <button type="button" onClick={() => {
                  removeLocal(REMEMBERED_TEACHER_EMAIL_KEY);
                  setInputId('');
                  setRememberEmail(false);
                  notify('已清除這台裝置記住的教師帳號。', 'info');
                }} className="text-xs text-slate-500 hover:text-indigo-700 hover:underline">
                  清除已記住帳號
                </button>
              )}
            </div>
          )}

          {isRegistering && (
            <>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">申請者姓名</label>
                <input type="text" value={applicantName} onChange={(e) => setApplicantName(e.target.value)} className="w-full px-4 py-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition" placeholder="請填寫真實姓名" maxLength={80} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">學校／單位</label>
                <input type="text" value={organization} onChange={(e) => setOrganization(e.target.value)} className="w-full px-4 py-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition" placeholder="例如：○○國小" maxLength={120} />
              </div>
            </>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              {isRegistering ? '設定密碼（至少 8 碼）' : '密碼'}
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-3 w-5 h-5 text-slate-400" />
              <input
                type="password"
                value={inputPassword}
                onChange={(e) => setInputPassword(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition"
                autoComplete={isRegistering ? 'new-password' : 'current-password'}
                placeholder="輸入密碼 (至少 8 碼)"
              />
            </div>
          </div>

          {error && (
            <div className="text-red-500 text-sm bg-red-50 p-3 rounded-lg border border-red-100 flex items-center gap-2">
              <span className="font-bold">!</span> {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className={`w-full text-white font-bold py-3 rounded-lg transition duration-200 transform hover:scale-[1.02] shadow-lg flex items-center justify-center gap-2
              ${loading ? 'bg-slate-400 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-700'}`}
          >
            {loading ? '處理中...' : (isRegistering ? '送出教師申請' : '進入系統')}
            {!loading && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>

        <div className="mt-3 text-center">
          <button type="button" onClick={async () => {
            const email = inputId.trim().toLowerCase();
            if (!email) { setError('請先輸入教師電子郵件'); return; }
            try { await sendPasswordResetEmail(auth, email); notify('如果這個信箱有帳號，Firebase 已受理密碼重設信。', 'info'); }
            catch (err) { console.error(err); setError('無法傳送重設信，請稍後再試'); }
          }} className="text-xs text-indigo-600 hover:underline">忘記密碼？寄送重設連結</button>
        </div>

        <div className="mt-6 pt-6 border-t border-slate-100 text-center">
          <button
            onClick={() => {
              const nextIsRegistering = !isRegistering;
              setIsRegistering(nextIsRegistering);
              setError('');
              const savedEmail = readLocal(REMEMBERED_TEACHER_EMAIL_KEY);
              setInputId(nextIsRegistering ? '' : savedEmail);
              setInputPassword('');
              setRememberEmail(nextIsRegistering ? false : Boolean(savedEmail));
            }}
            className="text-indigo-600 hover:text-indigo-800 font-medium text-sm hover:underline transition block w-full"
          >
            {isRegistering ? '返回登入' : '申請教師帳號'}
          </button>
        </div>
      </div>
    </div>
  );
}

// 尚未獲得 teachers/{UID} 授權的帳號，絕不能進入教師主控台。
function PendingTeacherApproval({ user, onLogout }) {
  const { notify } = useUI();
  const [request, setRequest] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const requestRef = doc(db, 'artifacts', appId, 'public', 'data', 'teacher_requests', user.uid);
    return onSnapshot(requestRef, snap => {
      setRequest(snap.exists() ? snap.data() : null);
      setLoading(false);
    }, () => setLoading(false));
  }, [user.uid]);

  const submitRequest = async (e) => {
    e.preventDefault();
    if (!name.trim() || !organization.trim()) {
      notify('請填寫姓名與學校／單位', 'error'); return;
    }
    setSubmitting(true);
    try {
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'teacher_requests', user.uid), {
        uid: user.uid,
        email: (user.email || '').toLowerCase(),
        name: name.trim(),
        organization: organization.trim(),
        status: 'pending',
        createdAt: serverTimestamp()
      });
      notify('教師申請已送出，請等待主要管理者審核。', 'info');
    } catch (err) {
      console.error('送出教師申請失敗', err);
      notify('申請送出失敗，請確認已發布最新 Firestore Rules。', 'error');
    } finally { setSubmitting(false); }
  };

  const statusMessage = request?.status === 'rejected'
    ? '此申請未獲核准。若需要協助，請聯絡主要管理者。'
    : '申請已送出，主要管理者核對資料後才會開通教師權限。';

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-indigo-500 to-purple-600 p-4">
      <div className="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-md">
        <div className="text-center mb-6"><div className="bg-amber-100 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4"><AlertCircle className="w-8 h-8 text-amber-600" /></div><h1 className="text-2xl font-bold text-slate-800">教師帳號待審核</h1><p className="text-slate-500 text-sm mt-2">{user.email}</p></div>
        {loading ? <p className="text-center text-sm text-slate-500">讀取申請狀態中…</p>
          : request ? <div className={`rounded-lg border p-4 text-sm ${request.status === 'rejected' ? 'bg-red-50 border-red-100 text-red-700' : 'bg-amber-50 border-amber-100 text-amber-800'}`}>{statusMessage}</div>
          : <form onSubmit={submitRequest} className="space-y-4"><p className="text-sm text-slate-600">此帳號尚未送出教師申請。填寫資料後將交由主要管理者審核。</p><input type="text" value={name} onChange={e => setName(e.target.value)} className="w-full px-3 py-2 border rounded-lg" placeholder="申請者姓名" maxLength={80}/><input type="text" value={organization} onChange={e => setOrganization(e.target.value)} className="w-full px-3 py-2 border rounded-lg" placeholder="學校／單位" maxLength={120}/><button disabled={submitting} className="w-full bg-indigo-600 text-white font-bold py-2.5 rounded-lg disabled:bg-slate-400">{submitting ? '送出中…' : '送出教師申請'}</button></form>}
        <button type="button" onClick={onLogout} className="w-full mt-5 text-sm text-indigo-600 hover:underline">登出</button>
      </div>
    </div>
  );
}

// --- 教師管理主控台 (Dashboard) ---
function TeacherHonorBoard({ topStudents, honorFontScale }) {
  return (
    <aside className="forest-honor-section forest-honor-sidebar" style={{
      '--forest-honor-frame': `url("${honorBoardFrameUrl}")`,
      '--forest-honor-gold': `url("${honorGoldMedalUrl}")`,
      '--forest-honor-silver': `url("${honorSilverMedalUrl}")`,
      '--forest-honor-bronze': `url("${honorBronzeMedalUrl}")`,
      '--honor-font-scale': honorFontScale,
    } as React.CSSProperties}>
      <h3 className="forest-honor-heading text-sm font-bold text-slate-500 uppercase mb-3 flex items-center justify-center gap-2">
        累積表現榜
      </h3>
      <div className="forest-honor-list grid grid-cols-1 gap-2">
        {topStudents.length === 0 ? (
          <div className="col-span-full text-center py-6 text-slate-400 bg-white rounded-xl border border-dashed border-slate-300">
            此班級尚無學生資料
          </div>
        ) : (
          topStudents.map((s, index) => (
            <div
              key={s.id}
              className={`forest-honor-card relative p-1.5 rounded-lg border shadow-sm flex flex-col items-center justify-center text-center overflow-hidden transition hover:shadow-md
                ${index === 0 ? 'bg-gradient-to-br from-yellow-50 to-white border-yellow-200 ring-1 ring-yellow-200' :
                  index === 1 ? 'bg-gradient-to-br from-slate-50 to-white border-slate-200' :
                  index === 2 ? 'bg-gradient-to-br from-orange-50 to-white border-orange-200' : 'bg-white border-slate-100'}`}
              style={{ height: '5rem' }}
            >
              <div className={`absolute top-0 left-0 px-1.5 py-0.5 font-bold rounded-br z-10 leading-none shadow-sm
                ${index === 0 ? 'bg-yellow-400 text-yellow-900' :
                  index === 1 ? 'bg-slate-300 text-slate-700' :
                  index === 2 ? 'bg-orange-300 text-orange-800' : 'bg-slate-100 text-slate-500'}`}>
                <span style={{ fontSize: `${0.5625 * honorFontScale}rem` }}>{index + 1}</span>
              </div>
              <div className="mt-3 mb-0.5 font-bold text-slate-800 truncate w-full px-0.5" style={{ fontSize: `${0.75 * honorFontScale}rem` }}>
                {s.name}
              </div>
              <div className={`font-black leading-none ${s.performanceTotal >= 0 ? 'text-indigo-600' : 'text-red-500'}`} style={{ fontSize: `${1 * honorFontScale}rem` }}>
                {formatStudentCardPoints(s.performanceTotal)}
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}

function Dashboard({ user, teacherId, onLogout }) {
  const { notify, askConfirm, reportQuotaError } = useUI();

  const [classes, setClasses] = useState([]);
  const [selectedClassId, setSelectedClassId] = useState(() => readLocal(`last_selected_class_${teacherId}`));
  const [students, setStudents] = useState([]);
  const [studentsLoadedClassId, setStudentsLoadedClassId] = useState('');
  const [weeklyConfig, setWeeklyConfig] = useState<WeeklyRewardConfig>(DEFAULT_WEEKLY_REWARD_CONFIG);
  const [weeklyRuns, setWeeklyRuns] = useState<WeeklyRewardRun[]>([]);
  const [previewWeeklyRun, setPreviewWeeklyRun] = useState<WeeklyRewardRun | null>(null);
  const [issuingWeeklyReward, setIssuingWeeklyReward] = useState(false);
  const weeklySyncGuardRef = useRef(new Set<string>());
  const [groupPoints, setGroupPoints] = useState({});
  const [presets, setPresets] = useState([]);
  const migratedPerformanceStudentIdsRef = useRef(new Set<string>());
  const [loading, setLoading] = useState(true);
  const [teacherEmail, setTeacherEmail] = useState('');
  const [backupUrl, setBackupUrl] = useState('');
  const [autoLogoutMinutes, setAutoLogoutMinutes] = useState(DEFAULT_AUTO_LOGOUT_MINUTES);
  
  // 視圖切換：'list' (列表模式) | 'group' (小組模式)
  const [dashboardView, setDashboardView] = useState('list');
  const [drawOnlyMode, setDrawOnlyMode] = useState(false);
  
  // Modal 開關狀態
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutNotice, setLogoutNotice] = useState('正在將最新資料備份至試算表並安全登出...');
  const autoLogoutStartedRef = useRef(false);
  const resetIdleTimerRef = useRef<(() => void) | null>(null);
  const logoutWithBackupRef = useRef<((automatic?: boolean) => Promise<void>) | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showCreateClassModal, setShowCreateClassModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showBatchActionModal, setShowBatchActionModal] = useState(false);
  const [showScoreImportModal, setShowScoreImportModal] = useState(false);
  const scoreBatchBusy = useRef(false);
  const [showStatsModal, setShowStatsModal] = useState(false);
  const [showDailyPrompt, setShowDailyPrompt] = useState(false);
  const [historyStudent, setHistoryStudent] = useState<any>(null);
  const [historyGroupId, setHistoryGroupId] = useState<number | null>(null);
  const [selectedScoreStudent, setSelectedScoreStudent] = useState<any>(null);
  const drawSessionKey = `studentpoints_draw_session_${app.options.projectId}_${appId}_${user.uid}`;
  const [drawSession, setDrawSession] = useState(() => readDrawSession(drawSessionKey));
  const [lastAction, setLastAction] = useState<any>(null);
  const [undoingAction, setUndoingAction] = useState(false);
  const [honorFontScale, setHonorFontScale] = useState(() => {
    const stored = Number(readLocal(`honor_font_scale_${teacherId}`));
    return Number.isFinite(stored) && stored >= 0.8 && stored <= 1.6 ? stored : 1;
  });
  const [studentFontScale, setStudentFontScale] = useState(() => {
    const stored = Number(readLocal(`student_card_font_scale_${teacherId}`));
    return Number.isFinite(stored) && stored >= 0.8 && stored <= 1.6 ? stored : 1;
  });

  // 浮動視窗開啟時，背景頁面不能跟著捲動或撐出額外捲軸。
  useEffect(() => {
    const modalOpen = showAddModal || showBatchActionModal || showScoreImportModal || showStatsModal || showSettingsModal;
    if (!modalOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const previousPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) document.body.style.paddingRight = `${scrollbarWidth}px`;
    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPaddingRight;
    };
  }, [showAddModal, showBatchActionModal, showScoreImportModal, showStatsModal, showSettingsModal]);
  
  // 學生管理視窗：單筆新增、批次新增、名單編輯。
  const [addTab, setAddTab] = useState('single');
  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentNum, setNewStudentNum] = useState('');
  const [newStudentGender, setNewStudentGender] = useState('');
  const [batchInput, setBatchInput] = useState('');
  const [managedStudentEdits, setManagedStudentEdits] = useState({});
  const [selectedManagedStudentIds, setSelectedManagedStudentIds] = useState<string[]>([]);
  const [savingManagedStudents, setSavingManagedStudents] = useState(false);

  const selectedClass = useMemo(
    () => classes.find(c => c.id === selectedClassId), [classes, selectedClassId]
  );
  const actionPresets = useMemo(() => resolveActionPresets(presets), [presets]);

  const sendScoreLog = useCallback((records) => {
    if (!backupUrl || !selectedClassId || !selectedClass) return;
    postSheetEvent(backupUrl.trim(), {
      action: 'score_log',
      occurredAt: new Date().toISOString(),
      teacherId,
      teacherEmail,
      classId: selectedClassId,
      className: selectedClass.name || '未命名班級',
      records
    });
  }, [backupUrl, selectedClass, selectedClassId, teacherEmail, teacherId]);

  const sendClassScoreBackup = useCallback((event: Record<string, unknown>) => {
    if (!backupUrl || !selectedClassId || !selectedClass) return;
    postSheetEvent(backupUrl.trim(), {
      occurredAt: new Date().toISOString(),
      teacherId,
      teacherEmail,
      classId: selectedClassId,
      className: selectedClass.name || '未命名班級',
      classCode: selectedClass.classCode || '',
      totalGroups: selectedClass.totalGroups || 0,
      ...event
    });
  }, [backupUrl, selectedClass, selectedClassId, teacherEmail, teacherId]);

  const handleClassCreated = useCallback((newClass) => {
    if (!backupUrl) return;
    postSheetEvent(backupUrl.trim(), {
      action: 'class_created',
      occurredAt: new Date().toISOString(),
      teacherId,
      teacherEmail,
      classId: newClass.id,
      className: newClass.name,
      classCode: newClass.classCode,
      totalGroups: 6
    });
  }, [backupUrl, teacherEmail, teacherId]);

  // 備份與瀏覽器恢復時一律使用最新班級、學生、信箱及網址，防止舊閉包資料錯置。
  const backupStateRef = useRef(null);
  backupStateRef.current = {
    students, backupUrl, teacherId, teacherEmail,
    currentClass: selectedClass ? {
      id: selectedClass.id,
      name: selectedClass.name || '未命名班級',
      classCode: selectedClass.classCode || '',
      totalGroups: selectedClass.totalGroups || 0
    } : null
  };

  const autoCommitStudentsRef = useRef<any[]>([]);
  autoCommitStudentsRef.current = students;
  const autoCommitBackupRef = useRef(sendClassScoreBackup);
  autoCommitBackupRef.current = sendClassScoreBackup;
  const autoCommitGuardRef = useRef(new Set<string>());
  const weeklyScoreLogRef = useRef(sendScoreLog);
  weeklyScoreLogRef.current = sendScoreLog;
  const weeklyBackupUrlRef = useRef(backupUrl);
  weeklyBackupUrlRef.current = backupUrl;

  // 1. 讀取教師帳號設定 (信箱、GAS 備份網址)
  useEffect(() => {
    if (!user || !teacherId) return;
    const docRef = doc(db, 'artifacts', appId, 'public', 'data', 'teachers', user.uid);
    const unsubscribe = onSnapshot(docRef, (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        setTeacherEmail(data.email || '');
        setBackupUrl(data.backupUrl || '');
        setAutoLogoutMinutes(normalizeAutoLogoutMinutes(data.autoLogoutMinutes));
      }
    });
    return () => unsubscribe();
  }, [user, teacherId]);

  // 2. 讀取教師旗下的所有班級
  useEffect(() => {
    if (!user || !teacherId) return;
    const classesQuery = query(
      collection(db, 'artifacts', appId, 'public', 'data', 'classes'),
      where('teacherId', '==', teacherId)
    );
    const unsubscribe = onSnapshot(classesQuery, (snapshot) => {
      const myClasses = (snapshot.docs
        .map(d => ({ id: d.id, ...d.data() })) as any[])
        .sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
      setClasses(myClasses);
      setSelectedClassId(previousId => {
        if (myClasses.length === 0) return '';
        if (myClasses.some(c => c.id === previousId)) return previousId;
        const nextId = myClasses[0].id;
        writeLocal(`last_selected_class_${teacherId}`, nextId);
        return nextId;
      });
      setLoading(false);
    }, (err) => {
      console.error('讀取班級失敗', err);
      notify('班級讀取失敗，請檢查網路或資料存取權限', 'error');
      setLoading(false);
    });
    return () => unsubscribe();
  }, [user, teacherId, notify]);

  // 3. 讀取當前選定班級的學生資料
  useEffect(() => {
    if (!user || !selectedClassId) { 
      setStudents([]); 
      setStudentsLoadedClassId('');
      return; 
    }
    const studentById = new Map();
    setStudents([]);
    setStudentsLoadedClassId('');
    const classStudentsQuery = query(
      collection(db, 'artifacts', appId, 'public', 'data', 'student_points'),
      where('classId', '==', selectedClassId)
    );
    const unsubscribe = onSnapshot(classStudentsQuery, (snapshot) => {
      setStudents(applyStudentChanges(studentById, snapshot));
      setStudentsLoadedClassId(selectedClassId);
    }, (err) => {
      console.error('讀取班級學生失敗', err);
      notify('學生資料載入失敗', 'error');
    });
    return () => unsubscribe();
  }, [user, selectedClassId, notify]);

  // 3b. 登入且達到設定時間後，自動入帳「每日固定」全班計分項目（同日僅入帳一次）。
  useEffect(() => {
    if (!user || !teacherId || !selectedClassId || studentsLoadedClassId !== selectedClassId) return;
    let cancelled = false;

    const checkAutoCommit = async () => {
      let guardKey = '';
      try {
        const refs = classScoreRefs(db, appId, selectedClassId);
        const stateSnap = await getDoc(refs.state);
        if (cancelled || !stateSnap.exists()) return;
        const stateData = stateSnap.data() as Partial<ClassScoreState> | undefined;
        if (!stateData?.autoSchedule?.enabled) return;

        const schedule = normalizeAutoSchedule(stateData.autoSchedule);
        const evalResult = evaluateAutoSchedule(schedule);
        if (!evalResult.shouldRun) return;

        guardKey = `${selectedClassId}:${evalResult.date}`;
        if (autoCommitGuardRef.current.has(guardKey)) return;
        autoCommitGuardRef.current.add(guardKey);

        const batchId = autoBatchIdForDate(evalResult.date);
        const existingBatchSnap = await getDoc(doc(refs.batches, batchId));
        if (cancelled || existingBatchSnap.exists()) return;

        const [daySnap, templatesSnap, attendanceSnap] = await Promise.all([
          getDoc(doc(refs.days, evalResult.date)),
          getDocs(refs.templates),
          getDoc(doc(refs.attendance, evalResult.date))
        ]);
        if (cancelled) {
          autoCommitGuardRef.current.delete(guardKey);
          return;
        }

        const templates = templatesSnap.docs.map(item => ({ ...item.data(), id: item.id }) as RoutineItem);
        const day = daySnap.data() as ClassScoreDay | undefined;
        const attendance = attendanceSnap.data() as ClassScoreAttendance | undefined;
        const autoItems = selectAutoCommitItems(templates, day, evalResult.date);
        if (autoItems.length === 0) {
          autoCommitGuardRef.current.delete(guardKey);
          return;
        }

        const currentStudents = autoCommitStudentsRef.current || [];
        const roster = currentStudents.filter(
          (student: any) =>
            student.classId === selectedClassId &&
            student.active !== false &&
            !['inactive', 'transferred'].includes(student.status || '') &&
            (!student.joinedDate || student.joinedDate <= evalResult.date)
        );

        const store = createClassScoreStore(db, appId, selectedClassId);
        const batch = await store.post({
          batchId,
          date: evalResult.date,
          kind: 'routine_commit',
          items: autoItems.map(item => ({ itemId: item.id, delta: item.defaultDelta })),
          studentIds: roster.map((student: any) => student.id),
          ignoreAbsences: false
        });
        if (cancelled) return;

        const deltaLabel = `${batch.classDelta > 0 ? '+' : ''}${batch.classDelta}`;
        notify(`已自動入帳今日全班項目（${deltaLabel}，連動 ${batch.appliedCount} 人）`, 'success');

        const baseItems = day?.date === evalResult.date ? day.items.map(row => ({ ...row })) : [];
        const byId = new Map(baseItems.map(row => [row.itemId, row]));
        for (const item of batch.routineItems) {
          const existing = byId.get(item.itemId) ?? {
            itemId: item.itemId,
            title: item.title,
            committed: false,
            committedDelta: 0,
            adjustmentDelta: 0
          };
          existing.committed = true;
          existing.committedDelta = item.delta;
          byId.set(item.itemId, existing);
        }
        autoCommitBackupRef.current(buildClassScoreBatchPayload({
          action: 'class_score_batch',
          batch: { ...batch, batchId },
          classScore: buildClassScoreSnapshotData({
            date: evalResult.date,
            state: {
              ...stateData,
              total: addScore(typeof stateData.total === 'number' ? stateData.total : 0, batch.classDelta)
            },
            templates,
            day: { date: evalResult.date, items: [...byId.values()] },
            attendance,
            students: currentStudents
          })
        }));
      } catch (err) {
        console.error('全班自動入帳檢查失敗', err);
        if (guardKey) autoCommitGuardRef.current.delete(guardKey);
      }
    };

    void checkAutoCommit();
    const timer = window.setInterval(() => { void checkAutoCommit(); }, 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [user, teacherId, selectedClassId, studentsLoadedClassId, notify]);

  // 3c. 每週零扣分獎勵：監聽該班設定與歷週紀錄（依 classId 隔離）。
  useEffect(() => {
    if (!user || !selectedClassId) {
      setWeeklyConfig(DEFAULT_WEEKLY_REWARD_CONFIG);
      setWeeklyRuns([]);
      return;
    }
    const refs = weeklyRewardRefs(db, appId, selectedClassId);
    const unsubConfig = onSnapshot(refs.config, (snap) => {
      setWeeklyConfig(snap.exists() ? normalizeWeeklyRewardConfig(snap.data() as Partial<WeeklyRewardConfig>) : DEFAULT_WEEKLY_REWARD_CONFIG);
    }, (err) => {
      console.error('讀取每週零扣分獎勵設定失敗', err);
    });
    const unsubRuns = onSnapshot(refs.runs, (snap) => {
      setWeeklyRuns(snap.docs.map(item => ({ ...(item.data() as WeeklyRewardRun), weekId: item.id })));
    }, (err) => {
      console.error('讀取每週零扣分獎勵紀錄失敗', err);
    });
    return () => {
      unsubConfig();
      unsubRuns();
    };
  }, [user, selectedClassId]);

  const handleSaveWeeklyConfig = useCallback(async (nextConfig: WeeklyRewardConfig) => {
    if (!selectedClassId) return;
    const store = createWeeklyRewardStore(db, appId, selectedClassId);
    await store.saveConfig(nextConfig);
  }, [selectedClassId]);

  const handleIssueWeeklyRun = useCallback(async (run: WeeklyRewardRun) => {
    if (!selectedClassId || !teacherId || issuingWeeklyReward) return;
    setIssuingWeeklyReward(true);
    try {
      const store = createWeeklyRewardStore(db, appId, selectedClassId);
      const histories = await store.loadClassHistories();
      const weekWindow = weekWindowFromId(run.weekId);
      const result = await store.issueWeekReward({
        weekWindow,
        points: run.points,
        mode: 'manual',
        teacherId,
        students: autoCommitStudentsRef.current || [],
        histories
      });
      if (!result.issued) {
        notify('該週獎勵已發放或已撤銷，不會重複發放。', 'info');
        setPreviewWeeklyRun(null);
        return;
      }
      if (!result.run.backupSyncedAt && weeklyBackupUrlRef.current && result.run.recipients.length > 0) {
        weeklyScoreLogRef.current(result.run.recipients.map(row => ({
          type: WEEKLY_REWARD_TYPE,
          studentId: row.studentId,
          studentNumber: row.seat,
          studentName: row.name,
          change: row.amount,
          reason: `${WEEKLY_REWARD_REASON}（${weekWindow.label}）`,
          groupId: ''
        })));
        await store.markBackupSynced(run.weekId).catch(() => {});
      }
      notify(`已發放 ${weekWindow.label} 每週零扣分獎勵（${result.run.recipients.length} 人，共 +${result.run.totalAwarded} 分）`);
      setPreviewWeeklyRun(null);
    } catch (err: any) {
      console.error('發放每週零扣分獎勵失敗', err);
      notify(err?.message || '發放每週零扣分獎勵失敗，請稍後重試', 'error');
    } finally {
      setIssuingWeeklyReward(false);
    }
  }, [selectedClassId, teacherId, issuingWeeklyReward, notify]);

  const handleReverseWeeklyRun = useCallback((run: WeeklyRewardRun) => {
    if (!selectedClassId || !teacherId) return;
    const weekWindow = weekWindowFromId(run.weekId);
    askConfirm(
      '撤銷每週零扣分獎勵',
      `確定要撤銷「${weekWindow.label}」的每週零扣分獎勵嗎？\n將扣回 ${run.recipients.length} 位學生各 ${run.points} 分並保留撤銷紀錄。`,
      async () => {
        try {
          const store = createWeeklyRewardStore(db, appId, selectedClassId);
          const result = await store.reverseWeekReward({ weekId: run.weekId, teacherId });
          if (!result.reversed) {
            notify('該週獎勵已撤銷。', 'info');
            return;
          }
          if (weeklyBackupUrlRef.current && result.run.recipients.length > 0) {
            weeklyScoreLogRef.current(result.run.recipients.map(row => ({
              type: `撤銷${WEEKLY_REWARD_TYPE}`,
              studentId: row.studentId,
              studentNumber: row.seat,
              studentName: row.name,
              change: -row.amount,
              reason: `撤銷：${WEEKLY_REWARD_REASON}（${weekWindow.label}）`,
              groupId: ''
            })));
          }
          notify(`已撤銷 ${weekWindow.label} 的每週零扣分獎勵。`);
        } catch (err: any) {
          console.error('撤銷每週零扣分獎勵失敗', err);
          notify(err?.message || '撤銷失敗，請確認獲獎學生與歷程狀態。', 'error');
        }
      },
      true
    );
  }, [selectedClassId, teacherId, askConfirm, notify]);

  // 3d. 檢查已結束的完整統計週：手動模式建立待發放名單；自動模式（開啟網站後自動補發）直接發放。
  useEffect(() => {
    if (!user || !teacherId || !selectedClassId || studentsLoadedClassId !== selectedClassId) return;
    if (!weeklyConfig.enabled || !weeklyConfig.effectiveFromWeek) return;
    const completed = completedWeekWindowsSince(weeklyConfig.effectiveFromWeek, Date.now(), weeklyConfig.disabledAtWeek);
    if (completed.length === 0) return;

    let cancelled = false;
    const syncCompletedWeeks = async () => {
      try {
        const store = createWeeklyRewardStore(db, appId, selectedClassId);
        let cachedHistories: any[] | null = null;
        for (const weekWindow of completed) {
          if (cancelled) return;
          const existingRun = weeklyRuns.find(row => row.weekId === weekWindow.weekId);
          if (existingRun && (existingRun.status === 'issued' || existingRun.status === 'reversed')) continue;
          if (weeklyConfig.mode === 'manual' && existingRun?.status === 'pending') continue;

          const guardKey = `${selectedClassId}:${weekWindow.weekId}:${weeklyConfig.mode}`;
          if (weeklySyncGuardRef.current.has(guardKey)) continue;
          weeklySyncGuardRef.current.add(guardKey);

          try {
            if (!cachedHistories) cachedHistories = await store.loadClassHistories();
            if (weeklyConfig.mode === 'auto') {
              const result = await store.issueWeekReward({
                weekWindow,
                points: weeklyConfig.points,
                mode: 'auto',
                teacherId,
                students: autoCommitStudentsRef.current || [],
                histories: cachedHistories
              });
              if (result.issued && !cancelled) {
                if (!result.run.backupSyncedAt && weeklyBackupUrlRef.current && result.run.recipients.length > 0) {
                  weeklyScoreLogRef.current(result.run.recipients.map(row => ({
                    type: WEEKLY_REWARD_TYPE,
                    studentId: row.studentId,
                    studentNumber: row.seat,
                    studentName: row.name,
                    change: row.amount,
                    reason: `${WEEKLY_REWARD_REASON}（${weekWindow.label}）`,
                    groupId: ''
                  })));
                  await store.markBackupSynced(weekWindow.weekId).catch(() => {});
                }
                notify(`已自動補發 ${weekWindow.label} 每週零扣分獎勵（${result.run.recipients.length} 人，共 +${result.run.totalAwarded} 分）`);
              }
            } else {
              await store.ensurePendingRun({
                weekWindow,
                config: weeklyConfig,
                students: autoCommitStudentsRef.current || [],
                histories: cachedHistories
              });
            }
          } catch (weekErr) {
            weeklySyncGuardRef.current.delete(guardKey);
            console.error(`處理統計週 ${weekWindow.weekId} 每週獎勵失敗`, weekErr);
          }
        }
      } catch (err) {
        console.error('同步每週零扣分獎勵失敗', err);
      }
    };
    void syncCompletedWeeks();
    return () => { cancelled = true; };
  }, [user, teacherId, selectedClassId, studentsLoadedClassId, weeklyConfig, weeklyRuns, notify]);

  const pendingWeeklyRuns = useMemo(
    () => weeklyRuns.filter(row => row.status === 'pending').sort((a, b) => a.weekId.localeCompare(b.weekId)),
    [weeklyRuns]
  );

  // 舊版只有 points。教師首次開啟班級時，以當下 points 建立累積表現的起點；
  // 使用 transaction 可避免同步加扣分時寫入過時的基準值。
  useEffect(() => {
    if (!user || !selectedClassId || students.length === 0) return;
    const legacyStudents = students.filter(student =>
      typeof student.performancePoints !== 'number' && !migratedPerformanceStudentIdsRef.current.has(student.id)
    );
    if (!legacyStudents.length) return;

    legacyStudents.forEach(student => migratedPerformanceStudentIdsRef.current.add(student.id));
    let active = true;
    void Promise.all(legacyStudents.map(student => runTransaction(db, async transaction => {
      const studentRef = doc(db, 'artifacts', appId, 'public', 'data', 'student_points', student.id);
      const current = await transaction.get(studentRef);
      if (!current.exists() || typeof current.data().performancePoints === 'number') return;
      transaction.update(studentRef, { performancePoints: pointValue(current.data().points) });
    }))).then(() => {
      if (active) notify(`已為 ${legacyStudents.length} 位既有學生建立累積表現起點。`, 'info');
    }).catch(error => {
      legacyStudents.forEach(student => migratedPerformanceStudentIdsRef.current.delete(student.id));
      console.error('初始化累積表現失敗', error);
      if (active) notify('累積表現初始化失敗，請重新整理後再試。', 'error');
    });
    return () => { active = false; };
  }, [user, selectedClassId, students, notify]);

  useEffect(() => {
    if (!user || !selectedClassId) { setGroupPoints({}); return; }
    const groupQuery = query(
      collection(db, 'artifacts', appId, 'public', 'data', 'group_points'),
      where('classId', '==', selectedClassId)
    );
    return onSnapshot(groupQuery, snapshot => {
      const next = {};
      snapshot.docs.forEach(item => { next[item.data().groupId] = Number(item.data().points || 0); });
      setGroupPoints(next);
    }, err => {
      console.error('讀取小組分數失敗', err);
      notify('小組分數載入失敗', 'error');
    });
  }, [user, selectedClassId, notify]);

  // 4. 讀取教師自訂的獎勵項目 (全班級共用)
  useEffect(() => {
    if (!user || !teacherId) return;
    const presetsQuery = query(
      collection(db, 'artifacts', appId, 'public', 'data', 'reward_presets'),
      where('classId', '==', teacherId)
    );
    const unsubscribe = onSnapshot(presetsQuery, (snapshot) => {
      setPresets(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
    }, (err) => console.error('獎勵項目讀取失敗', err));
    return () => unsubscribe();
  }, [user, teacherId]);

  // 計算積分最高的前 8 名學生
  const groupPointDivisor = Number(selectedClass?.groupPointDivisor) || 1;
  const includeGroupPointsInIndividualTotal = selectedClass?.includeGroupPointsInIndividualTotal !== false;
  const growthThresholds = normalizeGrowthThresholds(selectedClass?.growthThresholds);
  const [localGroupNamesByClass, setLocalGroupNamesByClass] = useState<Record<string, Record<string, string>>>({});
  const groupNames = useMemo<Record<string, string>>(() => {
    const remote = selectedClass?.groupNames && typeof selectedClass.groupNames === 'object' ? selectedClass.groupNames : {};
    if (!selectedClassId) return remote;
    let cached: Record<string, string> = {};
    try {
      const raw = readLocal(`group_names_${selectedClassId}`);
      if (raw) cached = JSON.parse(raw);
    } catch {}
    return { ...cached, ...remote, ...(localGroupNamesByClass[selectedClassId] || {}) };
  }, [localGroupNamesByClass, selectedClass?.groupNames, selectedClassId]);
  const displayedStudents = useMemo(() => students.map(student => ({
    ...student,
    availablePoints: availablePointsFor(student, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal),
    performanceTotal: performancePointsFor(student, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal),
    // 保留舊元件使用的欄位名稱，代表可兌換點數。
    totalPoints: availablePointsFor(student, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal)
  })), [students, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal]);
  const topStudents = useMemo(() => {
    return [...displayedStudents].sort((a, b) => b.performanceTotal - a.performanceTotal).slice(0, 9);
  }, [displayedStudents]);
  const drawStudent = drawSession?.classId === selectedClassId && displayedStudents.find(student =>
    student.id === drawSession.studentId && student.classId === drawSession.classId);

  // 切換班級
  const handleClassChange = (e) => {
    if (scoreBatchBusy.current) return;
    const newId = e.target.value;
    setSelectedClassId(newId);
    setLastAction(null);
    setHistoryStudent(null);
    setSelectedScoreStudent(null);
    setStudentDrawSession(null);
    writeLocal(`last_selected_class_${teacherId}`, newId);
  };

  const changeHonorFontScale = (change) => {
    setHonorFontScale(current => {
      const next = Math.min(1.6, Math.max(0.8, Number((current + change).toFixed(2))));
      writeLocal(`honor_font_scale_${teacherId}`, String(next));
      return next;
    });
  };
  const changeStudentFontScale = (change) => {
    setStudentFontScale(current => {
      const next = Math.min(1.6, Math.max(0.8, Number((current + change).toFixed(2))));
      writeLocal(`student_card_font_scale_${teacherId}`, String(next));
      return next;
    });
  };

  const openDrawCards = () => {
    const destination = `${import.meta.env.BASE_URL}draw-card.html?teacher=${encodeURIComponent(teacherId)}`;
    window.open(destination, '_blank', 'noopener');
  };

  const setStudentDrawSession = (session: StudentDrawSession | null) => {
    saveDrawSession(drawSessionKey, session);
    setDrawSession(session);
  };

  const openStudentDraw = (student, preset) => {
    if (student.classId !== selectedClassId || !isDrawPreset(preset)) return;
    setStudentDrawSession({
      id: doc(studentDraws(selectedClassId)).id,
      classId: selectedClassId,
      studentId: student.id,
      presetId: preset.id,
      cost: -preset.value
    });
    setSelectedScoreStudent(null);
  };

  const saveStudentDraw = async (session: StudentDrawSession) => {
    const { id, classId, studentId, presetId, cost } = session;
    const drawRef = doc(studentDraws(classId), id);
    const studentRef = doc(db, 'artifacts', appId, 'public', 'data', 'student_points', studentId);
    const classRef = doc(db, 'artifacts', appId, 'public', 'data', 'classes', classId);
    const presetRef = doc(db, 'artifacts', appId, 'public', 'data', 'reward_presets', presetId);
    const cardsRef = doc(db, 'artifacts', appId, 'public', 'data', 'reward_cards', classId);
    const historyRef = doc(db, 'artifacts', appId, 'public', 'data', 'point_history', id);
    const random = Math.random();

    const result = await runTransaction(db, async transaction => {
      const saved = await transaction.get(drawRef);
      if (saved.exists()) {
        const result = saved.data() as StudentDrawRecord;
        if (result.studentId !== studentId || result.presetId !== presetId || result.cost !== cost) {
          throw new Error('此抽卡紀錄與目前的兌獎項目不符。');
        }
        return { card: result.card };
      }
      const [studentSnap, classSnap, presetSnap, cardsSnap] = await Promise.all([
        transaction.get(studentRef), transaction.get(classRef), transaction.get(presetRef), transaction.get(cardsRef)
      ]);
      const student = studentSnap.data();
      const currentClass = classSnap.data();
      const preset = presetSnap.data();
      if (student?.classId !== classId || currentClass?.teacherId !== teacherId) {
        throw new Error('找不到這個班級的學生。');
      }
      if (!isDrawPreset(preset) || preset.classId !== teacherId || preset.value !== -cost) {
        throw new Error('兌點抽卡項目已變更，請關閉後重新選擇。');
      }
      const groupPoints = {};
      const includeGroup = currentClass.includeGroupPointsInIndividualTotal !== false;
      if (includeGroup && student.groupId != null) {
        const groupRef = doc(db, 'artifacts', appId, 'public', 'data', 'group_points', `${classId}_${student.groupId}`);
        const group = await transaction.get(groupRef);
        groupPoints[student.groupId] = group.data()?.points ?? 0;
      }
      if (availablePointsFor(student, groupPoints, currentClass.groupPointDivisor, includeGroup) < cost) {
        throw new Error('可兌換點數不足，無法抽卡。');
      }
      const configuredCards = cardsSnap.data()?.cards;
      const card = selectStudentDrawCard(Array.isArray(configuredCards) ? configuredCards : DRAW_CARD_DEFAULTS, random);
      const reason = `${DRAW_HISTORY_TYPE}：${card.name}`;
      const groupId = student.groupId ?? null;
      transaction.update(studentRef, {
        points: pointValue(student.points) - cost,
        performancePoints: performanceBasePointsFor(student),
        lastReason: reason,
        lastUpdate: serverTimestamp(),
        lastDrawId: id
      });
      transaction.set(historyRef, {
        classId, studentId, teacherId, change: -cost, reason, groupId,
        type: DRAW_HISTORY_TYPE, eventId: id, createdAt: serverTimestamp()
      });
      transaction.set(drawRef, { classId, studentId, presetId, cost, card, createdAt: serverTimestamp() });
      return { card, log: {
        type: DRAW_HISTORY_TYPE, studentId, studentNumber: student.studentNumber || '',
        studentName: student.name, change: -cost, reason, groupId: groupId ?? ''
      } };
    });
    if (result.log) sendScoreLog([result.log]);
    return result.card;
  };

  // 更新班級分組數量
  const updateGroupCount = async (count) => {
    if (!selectedClassId || count < 1 || count > 20) return;
    try {
      const classRef = doc(db, 'artifacts', appId, 'public', 'data', 'classes', selectedClassId);
      await updateDoc(classRef, { totalGroups: count });
      notify(`已設定為 ${count} 組`);
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return;
      notify('更新組數失敗', 'error');
    }
  };

  // --- 備份與自動提醒 ---

  // no-cors 的回應無法驗證 GAS 是否真正寫入，僅能確認瀏覽器送出請求。
  const handleCloudUpload = useCallback(async (silent = false) => {
    const { backupUrl: url, students: currentStudents, teacherId: currentTeacherId,
      teacherEmail: currentEmail, currentClass } = backupStateRef.current || {};
    if (!url) {
      if (!silent) notify('請先至「設定 → 備份」設定 Webhook 網址', 'error');
      return false;
    }
    if (!currentStudents?.length) {
      if (!silent) notify('目前沒有可備份的學生資料', 'info');
      return false;
    }
    const classScore = currentClass?.id
      ? await readClassScoreBackupSnapshot(db, appId, currentClass.id, taiwanDateKey(), currentStudents)
      : null;
    const payload = {
      action: 'snapshot',
      occurredAt: new Date().toISOString(),
      teacherId: currentTeacherId,
      teacherEmail: currentEmail,
      classId: currentClass?.id,
      className: currentClass?.name,
      classCode: currentClass?.classCode,
      totalGroups: currentClass?.totalGroups,
      students: currentStudents.map(s => ({
        id: s.id,
        number: s.studentNumber,
        name: s.name,
        gender: s.gender || '',
        points: availablePointsFor(s, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal),
        availablePoints: availablePointsFor(s, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal),
        performancePoints: performancePointsFor(s, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal),
        individualPoints: s.points,
        individualPerformancePoints: performanceBasePointsFor(s),
        groupId: s.groupId ?? null,
        lastReason: s.lastReason,
        lastUpdate: s.lastUpdate?.seconds
          ? new Date(s.lastUpdate.seconds * 1000).toISOString() : null
      })),
      ...(classScore ? { classScore } : {})
    };
    try {
      await fetch(url.trim(), {
        method: 'POST',
        mode: 'no-cors',
        // 避免在 no-cors 模式傳送未被允許的 application/json header。
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(payload)
      });
      if (!silent) {
        notify('備份上傳請求已送出；請到 Google 試算表確認結果。', 'info');
        setShowDailyPrompt(false);
      }
      return true;
    } catch (err) {
      console.error('雲端備份失敗', err);
      if (!silent) notify('備份請求失敗，請檢查網路或 Webhook 網址', 'error');
      return false;
    }
  }, [notify, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal]);

  const checkAndPromptDailyReport = useCallback((automatic = false) => {
    if (students.length === 0) {
      if (!automatic) notify('目前尚無學生資料可產生報表', 'info');
      return;
    }
    if (automatic) {
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const dayKey = `${teacherId}:${selectedClassId}:${now.toLocaleDateString('en-CA')}`;
      if (readLocal('daily_prompt_day') === dayKey) return;
      // 只在今天有加扣分變動時自動提醒；手動點按「日報表」不受限。
      const hasChanges = students.some(s => s.lastUpdate?.seconds &&
        s.lastUpdate.seconds * 1000 >= today.getTime());
      if (!hasChanges) return;
      writeLocal('daily_prompt_day', dayKey);
    }
    setShowDailyPrompt(true);
  }, [students, teacherId, selectedClassId, notify]);

  // 從背景分頁返回後補做檢查，避免背景分頁的計時器被瀏覽器節流而錯過 17:00。
  useEffect(() => {
    const maybePrompt = () => {
      if (document.visibilityState === 'hidden') return;
      const hour = new Date().getHours();
      if (hour >= 17 && hour <= 23) checkAndPromptDailyReport(true);
    };
    const timer = window.setInterval(maybePrompt, 60 * 1000);
    document.addEventListener('visibilitychange', maybePrompt);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', maybePrompt);
    };
  }, [checkAndPromptDailyReport]);

  const lastAutoBackupRef = useRef(Date.now());
  const autoBackupBusyRef = useRef(false);
  useEffect(() => {
    const maybeBackup = async () => {
      if (document.visibilityState === 'hidden' || autoBackupBusyRef.current) return;
      if (Date.now() - lastAutoBackupRef.current < 20 * 60 * 1000) return;
      lastAutoBackupRef.current = Date.now();
      const { backupUrl: url, students: currentStudents } = backupStateRef.current || {};
      if (!url || !currentStudents?.length) return;
      autoBackupBusyRef.current = true;
      try { await handleCloudUpload(true); }
      finally { autoBackupBusyRef.current = false; }
    };
    const timer = window.setInterval(maybeBackup, 60 * 1000);
    document.addEventListener('visibilitychange', maybeBackup);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', maybeBackup);
    };
  }, [handleCloudUpload]);

  // 開啟 Gmail 寄送日報表
  const handleSendEmailReport = () => {
    const todayStr = new Date().toLocaleDateString();
    const sortedStudents = [...students].sort((a, b) => parseInt(a.studentNumber || 0) - parseInt(b.studentNumber || 0));
    let body = `[學生優良點數日報表] ${selectedClass?.name || ''} - ${todayStr}\n\n--------------------------------\n`;
    sortedStudents.forEach(s => {
      const available = availablePointsFor(s, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal);
      const performance = performancePointsFor(s, groupPoints, groupPointDivisor, includeGroupPointsInIndividualTotal);
      body += `${s.studentNumber || '無座號'}. ${s.name}：可兌換 ${formatPoints(available)} 分／累積表現 ${formatPoints(performance)} 分 (最新: ${s.lastReason || '無'})\n`;
    });
    body += `--------------------------------\n此郵件由學生優良點數管理系統自動生成。`;
    const subject = encodeURIComponent(`[點數報表] ${selectedClass?.name} ${todayStr}`);
    const bodyEncoded = encodeURIComponent(body);
    const recipient = teacherEmail || '';
    const mailtoLink = `https://mail.google.com/mail/?view=cm&fs=1&to=${recipient}&su=${subject}&body=${bodyEncoded}`;
    window.open(mailtoLink, '_blank');
    setShowDailyPrompt(false);
  };

  // 登出前送出備份，不再為等待固定延遲 1.2 秒而卡住畫面。
  const handleLogoutWithBackup = async (automatic = false) => {
    setLogoutNotice(automatic ? `閒置超過 ${autoLogoutMinutes} 分鐘，正在備份目前分數並安全登出...` : '正在將最新資料備份至試算表並安全登出...');
    setIsLoggingOut(true);
    // 不論手動或自動登出，都先嘗試上傳；未設定網址或尚無學生時會安全略過。
    try { await handleCloudUpload(true); }
    catch (err) { console.error('登出備份錯誤', err); }
    try { await onLogout(); }
    catch (err) {
      console.error('Firebase 登出失敗', err);
      notify('登出失敗，請檢查網路連線', 'error');
      setIsLoggingOut(false);
    }
  };
  logoutWithBackupRef.current = handleLogoutWithBackup;

  // 教師管理頁面逾指定時間未操作，先上傳目前班級快照再登出。
  // 學生查分頁不會掛載 Dashboard，因此不受此計時器影響。
  useEffect(() => {
    if (autoLogoutMinutes === 0) return undefined;
    const IDLE_LIMIT_MS = autoLogoutMinutes * 60 * 1000;
    let timer: number | undefined;
    const resetIdleTimer = () => {
      if (autoLogoutStartedRef.current) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (autoLogoutStartedRef.current) return;
        autoLogoutStartedRef.current = true;
        void logoutWithBackupRef.current?.(true);
      }, IDLE_LIMIT_MS);
    };
    resetIdleTimerRef.current = resetIdleTimer;
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'scroll'];
    events.forEach(eventName => window.addEventListener(eventName, resetIdleTimer, { passive: true }));
    resetIdleTimer();
    return () => {
      resetIdleTimerRef.current = null;
      if (timer) window.clearTimeout(timer);
      events.forEach(eventName => window.removeEventListener(eventName, resetIdleTimer));
    };
  }, [autoLogoutMinutes]);

  // --- 批次匯入 / 資料救援 (貼上文字解析：座號 姓名 性別 分數) ---
  const handleBatchImport = async (textData) => {
    if (!selectedClassId) {
      notify('請先選擇或建立一個班級', 'error');
      return;
    }
    if (!textData.trim()) {
      notify('請輸入要匯入的資料', 'error');
      return;
    }

    askConfirm(
      '確認批次匯入資料',
      `確定要將資料匯入至「${selectedClass?.name}」嗎？\n這將會建立新的學生名單與點數紀錄。`,
      async () => {
        const lines = textData.split(/\r?\n/);
        const records = [];

        for (const line of lines) {
          const cleanLine = line.trim();
          if (!cleanLine) continue;

          // 支援空白、逗號、頓號、Tab 分隔
          const parts = cleanLine.split(/[,，、\t\s]+/).filter(Boolean);
          let num = '';
          let points = 0;
          let gender = '';

          if (parts.length >= 2 && /^\d+$/.test(parts[0])) {
            num = parts.shift()!;
          }

          let foundPoints = false;
          let foundGender = false;
          for (let pass = 0; pass < 2 && parts.length >= 2; pass++) {
            const last = parts[parts.length - 1];
            if (!foundPoints && /^-?\d+(?:\.\d+)?$/.test(last)) {
              points = Number(last);
              foundPoints = true;
              parts.pop();
              continue;
            }
            if (!foundGender) {
              const parsedGender = normalizeGender(last);
              if (parsedGender) {
                gender = parsedGender;
                foundGender = true;
                parts.pop();
                continue;
              }
            }
            break;
          }

          const name = parts.join(' ').trim();
          if (name) {
            records.push({ name, studentNumber: num, gender, points });
          }
        }

        if (records.length === 0) {
          notify('未解析到有效的學生資料，請檢查格式', 'error');
          return;
        }

        try {
          for (let start = 0; start < records.length; start += MAX_BATCH_WRITES) {
            await writeNewStudents(async joined => {
            const batch = writeBatch(db);
            records.slice(start, start + MAX_BATCH_WRITES).forEach(item => {
              const newDocRef = doc(collection(db, 'artifacts', appId, 'public', 'data', 'student_points'));
              batch.set(newDocRef, {
                name: item.name,
                studentNumber: item.studentNumber,
                gender: item.gender,
                points: item.points,
                performancePoints: item.points,
                ...joined,
                classId: selectedClassId,
                createdAt: serverTimestamp(),
                lastReason: '批次匯入'
              });
            });
            await batch.commit();
            });
          }
          notify(`成功匯入 ${records.length} 筆學生資料！`, 'success');
        } catch (e) {
          console.error(e);
          if (reportQuotaError(e)) return;
          notify('匯入失敗，請檢查資料格式', 'error');
        }
      }
    );
  };

  // --- 學生新增、更新分數、刪除操作 ---
  const handleAddStudent = async (e) => {
    e.preventDefault();
    if (!newStudentName.trim() || !selectedClassId) return;
    try {
      await writeNewStudents(joined => addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'student_points'), {
        name: newStudentName.trim(),
        studentNumber: newStudentNum.trim(),
        gender: newStudentGender,
        points: 0,
        performancePoints: 0,
        ...joined,
        classId: selectedClassId,
        createdAt: serverTimestamp(),
        lastReason: '新建立'
      }));
      setNewStudentName('');
      setNewStudentNum('');
      setNewStudentGender('');
      setShowAddModal(false);
      notify(`已新增學生：${newStudentName.trim()}`);
    } catch (err) { 
      console.error(err);
      if (reportQuotaError(err)) return;
      notify('新增學生失敗', 'error');
    }
  };

  const handleBatchAddStudent = async (e) => {
    e.preventDefault();
    if (!batchInput.trim() || !selectedClassId) return;
    const parsedRows = parseBatchStudents(batchInput);
    const validRows = parsedRows.filter(row => row.name);
    const invalidLines = parsedRows.filter(row => !row.name).map(row => row.line);
    if (validRows.length === 0) {
      notify('請每行輸入「座號 姓名」或僅輸入姓名', 'error');
      return;
    }

    let createdCount = 0;
    try {
      // 大量名單拆成多個可安全提交的 batch，避免 500 筆上限造成整批失敗。
      for (let start = 0; start < validRows.length; start += MAX_BATCH_WRITES) {
        const chunk = validRows.slice(start, start + MAX_BATCH_WRITES);
        await writeNewStudents(async joined => {
        const batch = writeBatch(db);
        chunk.forEach(({ name, studentNumber, gender }) => {
          const newRef = doc(collection(db, 'artifacts', appId, 'public', 'data', 'student_points'));
          batch.set(newRef, {
            name,
            studentNumber,
            gender,
            points: 0,
            performancePoints: 0,
            ...joined,
            classId: selectedClassId,
            createdAt: serverTimestamp(),
            lastReason: '新建立'
          });
        });
        await batch.commit();
        });
        createdCount += chunk.length;
      }
      setBatchInput('');
      setShowAddModal(false);
      setAddTab('single');
      const skippedMessage = invalidLines.length ? `；略過第 ${invalidLines.join('、')} 行（只有座號，缺少姓名）` : '';
      notify(`成功建立 ${createdCount} 位學生！${skippedMessage}`);
    } catch (err) { 
      console.error(err); 
      if (reportQuotaError(err)) return;
      notify(createdCount
        ? `已建立 ${createdCount} 位，後續匯入失敗；請修正資料後重新貼上未完成的部分`
        : '批次建立失敗，請檢查網路或 Firestore 存取權限', 'error');
    }
  };

  const beginStudentManagement = () => {
    setManagedStudentEdits(Object.fromEntries(students.map(student => [student.id, {
      studentNumber: student.studentNumber || '',
      name: student.name || '',
      gender: normalizeGender(student.gender)
    }])));
    setSelectedManagedStudentIds([]);
    setAddTab('single');
    setShowAddModal(true);
  };

  const beginManagedStudentEdit = () => {
    setManagedStudentEdits(Object.fromEntries(students.map(student => [student.id, {
      studentNumber: student.studentNumber || '',
      name: student.name || '',
      gender: normalizeGender(student.gender)
    }])));
    setSelectedManagedStudentIds([]);
    setAddTab('edit');
  };

  const toggleManagedStudentSelection = (studentId: string) => {
    setSelectedManagedStudentIds(current => (
      current.includes(studentId) ? current.filter(id => id !== studentId) : [...current, studentId]
    ));
  };

  const applyBulkGenderToSelected = (gender: string) => {
    if (selectedManagedStudentIds.length === 0) return;
    const normalized = normalizeGender(gender);
    const selectedSet = new Set(selectedManagedStudentIds);
    setManagedStudentEdits(current => {
      const next = { ...current };
      students.forEach(student => {
        if (!selectedSet.has(student.id)) return;
        next[student.id] = {
          studentNumber: student.studentNumber || '',
          name: student.name || '',
          ...(next[student.id] || {}),
          gender: normalized
        };
      });
      return next;
    });
  };

  const changeManagedStudent = (student, field, value) => {
    setManagedStudentEdits(current => ({
      ...current,
      [student.id]: {
        studentNumber: student.studentNumber || '',
        name: student.name || '',
        gender: normalizeGender(student.gender),
        ...(current[student.id] || {}),
        [field]: value
      }
    }));
  };

  const saveManagedStudents = async () => {
    const prepared = students.map(student => {
      const edit = managedStudentEdits[student.id] || student;
      return {
        id: student.id,
        name: String(edit.name || '').trim(),
        studentNumber: String(edit.studentNumber || '').trim(),
        gender: normalizeGender(edit.gender),
        unchanged: String(edit.name || '').trim() === (student.name || '') &&
          String(edit.studentNumber || '').trim() === (student.studentNumber || '') &&
          normalizeGender(edit.gender) === normalizeGender(student.gender)
      };
    });
    const missingName = prepared.find(student => !student.name);
    if (missingName) {
      notify('姓名不可留白，請補齊後再儲存。', 'error');
      return;
    }
    const changed = prepared.filter(student => !student.unchanged);
    if (!changed.length) {
      notify('目前沒有需要儲存的變更。', 'info');
      return;
    }

    setSavingManagedStudents(true);
    try {
      for (let start = 0; start < changed.length; start += MAX_BATCH_WRITES) {
        const batch = writeBatch(db);
        changed.slice(start, start + MAX_BATCH_WRITES).forEach(student => {
          batch.update(doc(db, 'artifacts', appId, 'public', 'data', 'student_points', student.id), {
            name: student.name,
            studentNumber: student.studentNumber,
            gender: student.gender
          });
        });
        await batch.commit();
      }
      notify(`已儲存 ${changed.length} 位學生的資料。`);
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return;
      notify('儲存學生資料失敗，請稍後再試。', 'error');
    } finally {
      setSavingManagedStudents(false);
    }
  };

  const updatePoints = useCallback(async (student, change, reason, isRedemption = false, adjustMode: 'both' | 'available' | 'performance' = 'both') => {
    change = fromTenths(toTenths(change));
    if (!Number.isFinite(change) || change === 0 || (isRedemption && change > 0)) return false;
    try {
      const effectiveMode = isRedemption ? 'available' : adjustMode;
      const historyType = isRedemption
        ? '兌獎'
        : effectiveMode === 'available'
          ? '僅調整可用分數'
          : effectiveMode === 'performance'
            ? '僅調整累積分數'
            : '學生加扣分';
      const defaultReason = isRedemption
        ? '兌獎'
        : effectiveMode === 'available'
          ? '僅調整可用分數'
          : effectiveMode === 'performance'
            ? '僅調整累積分數'
            : change > 0 ? '加分' : '扣分';
      const finalReason = reason || defaultReason;
      const studentRef = doc(db, 'artifacts', appId, 'public', 'data', 'student_points', student.id);
      const historyRef = doc(collection(db, 'artifacts', appId, 'public', 'data', 'point_history'));
      await runTransaction(db, async transaction => {
        const snapshot = await transaction.get(studentRef);
        if (!snapshot.exists() || snapshot.data().classId !== selectedClassId) throw new Error('找不到學生資料');
        const current = snapshot.data();
        const availablePoints = pointValue(current.points);
        const performancePoints = performanceBasePointsFor(current);
        if (isRedemption) {
          const room = await transaction.get(doc(db, 'artifacts', appId, 'public', 'data', 'classes', selectedClassId));
          if (!room.exists()) throw new Error('找不到班級資料');
          const settings = room.data();
          const includeGroup = settings.includeGroupPointsInIndividualTotal !== false;
          const currentGroupPoints = {};
          if (includeGroup && current.groupId != null) {
            const group = await transaction.get(doc(db, 'artifacts', appId, 'public', 'data', 'group_points', `${selectedClassId}_${current.groupId}`));
            currentGroupPoints[current.groupId] = group.data()?.points ?? 0;
          }
          const totalAvailable = availablePointsFor(current, currentGroupPoints, settings.groupPointDivisor, includeGroup);
          if (totalAvailable + change < 0) throw new Error('INSUFFICIENT_POINTS');
        }
        const nextPoints = effectiveMode === 'performance' ? availablePoints : addScore(availablePoints, change);
        const nextPerformance = effectiveMode === 'available' ? performancePoints : addScore(performancePoints, change);
        transaction.update(studentRef, {
          points: nextPoints,
          performancePoints: nextPerformance,
          lastReason: finalReason,
          lastUpdate: serverTimestamp()
        });
        transaction.set(historyRef, {
          classId: selectedClassId, studentId: student.id, teacherId, change, reason: finalReason,
          groupId: student.groupId ?? null, type: historyType, eventId: historyRef.id, createdAt: serverTimestamp()
        });
      });
      sendScoreLog([{
        type: historyType, studentId: student.id, studentNumber: student.studentNumber || '',
        studentName: student.name, change, reason: finalReason, groupId: student.groupId ?? ''
      }]);
      setLastAction({
        id: historyRef.id,
        kind: 'student',
        classId: selectedClassId,
        studentId: student.id,
        studentName: student.name,
        change,
        type: historyType,
        historyId: historyRef.id,
        label: `${student.name} ${finalReason} (${change > 0 ? `+${change}` : change})`
      });
      notify(`${student.name}：${finalReason} ${change > 0 ? `+${change}` : change} 分`);
      return true;
    } catch (err: any) {
      console.error(err);
      if (err?.message === 'INSUFFICIENT_POINTS') {
        notify('可兌換點數不足，無法兌獎', 'error');
        return false;
      }
      if (reportQuotaError(err)) return false;
      notify('更新分數失敗', 'error');
      return false;
    }
  }, [notify, reportQuotaError, selectedClassId, sendScoreLog, teacherId]);

  const revertStudentHistoryEntry = useCallback(async (studentId, entry) => {
    const change = Number(entry?.change || 0);
    if (!studentId || !entry?.id || !Number.isFinite(change)) return false;
    const studentRef = doc(db, 'artifacts', appId, 'public', 'data', 'student_points', studentId);
    const historyRef = doc(db, 'artifacts', appId, 'public', 'data', 'point_history', entry.id);
    await runTransaction(db, async transaction => {
      const [studentSnap, historySnap] = await Promise.all([
        transaction.get(studentRef),
        transaction.get(historyRef),
      ]);
      if (!historySnap.exists()) throw new Error('ALREADY_REVERTED');
      if (!studentSnap.exists()) throw new Error('找不到學生資料');
      if (historySnap.data().type === DRAW_HISTORY_TYPE) throw new Error('抽卡扣點與獎卡紀錄必須一併保留');
      if (historySnap.data().source === 'class_sync') throw new Error('請從全班異動紀錄復原');
      const current = studentSnap.data();
      const availablePoints = pointValue(current.points);
      const performancePoints = performanceBasePointsFor(current);
      const entryType = entry.type || '學生加扣分';
      const onlyAvailable = entryType === '兌獎' || entryType === '僅調整可用分數';
      const onlyPerformance = entryType === '僅調整累積分數';
      transaction.update(studentRef, {
        points: onlyPerformance ? availablePoints : addScore(availablePoints, -change),
        performancePoints: onlyAvailable ? performancePoints : addScore(performancePoints, -change),
        lastReason: `撤銷：${entry.reason || entryType}`,
        lastUpdate: serverTimestamp()
      });
      transaction.delete(historyRef);
    });
    return true;
  }, []);

  const handleRevertStudentEntry = useCallback((student, entry) => {
    askConfirm(
      '撤銷加扣分紀錄',
      `確定要撤銷「${student.name}」的這筆紀錄嗎？\n項目：${entry.reason || '未填寫原因'}（${entry.change > 0 ? `+${entry.change}` : entry.change} 分）\n撤銷後將還原對應分數並移除此筆紀錄。`,
      async () => {
        try {
          await revertStudentHistoryEntry(student.id, entry);
          setLastAction(current => current?.historyId === entry.id ? null : current);
          notify(`已撤銷 ${student.name} 的「${entry.reason || '紀錄'}」`);
        } catch (err: any) {
          console.error(err);
          if (err?.message === 'ALREADY_REVERTED') {
            notify('這筆紀錄已被撤銷', 'info');
            return;
          }
          if (reportQuotaError(err)) return;
          notify('撤銷失敗，請稍後再試', 'error');
        }
      },
      true
    );
  }, [askConfirm, notify, reportQuotaError, revertStudentHistoryEntry]);

  const handleUndoLastAction = useCallback(async () => {
    if (!lastAction || undoingAction || scoreBatchBusy.current) return;
    scoreBatchBusy.current = true;
    setUndoingAction(true);
    try {
      if (lastAction.kind === 'student') {
        await revertStudentHistoryEntry(lastAction.studentId, {
          id: lastAction.historyId,
          change: lastAction.change,
          type: lastAction.type,
          reason: lastAction.label
        });
      } else if (lastAction.kind === 'batch') {
        const items: ScoreUndoItem[] = lastAction.items.map(item => ({ ...item, change: item.change ?? lastAction.points }));
        for (const chunk of scoreBatchChunks(items, MAX_BATCH_WRITES)) {
          await undoScoreChunk(db, appId, lastAction.classId, lastAction.id, chunk);
        }
      } else if (lastAction.kind === 'group') {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'group_points', `${lastAction.classId}_${lastAction.groupId}`), {
          classId: lastAction.classId, groupId: lastAction.groupId, points: increment(-lastAction.amount), updatedAt: serverTimestamp()
        }, { merge: true });
        for (let start = 0; start < lastAction.historyIds.length; start += MAX_BATCH_WRITES) {
          const batch = writeBatch(db);
          lastAction.historyIds.slice(start, start + MAX_BATCH_WRITES).forEach(historyId => {
            batch.delete(doc(db, 'artifacts', appId, 'public', 'data', 'point_history', historyId));
          });
          await batch.commit();
        }
      } else if (lastAction.kind === 'settle') {
        for (const groupItem of lastAction.groups) {
          await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'group_points', `${lastAction.classId}_${groupItem.groupId}`), {
            classId: lastAction.classId, groupId: groupItem.groupId, points: groupItem.prevPoints, updatedAt: serverTimestamp()
          }, { merge: true });
        }
        for (let start = 0; start < lastAction.members.length; start += 225) {
          const batch = writeBatch(db);
          lastAction.members.slice(start, start + 225).forEach(member => {
            const studentRef = doc(db, 'artifacts', appId, 'public', 'data', 'student_points', member.studentId);
            const updatePayload: Record<string, any> = { groupId: member.prevGroupId };
            if (member.bonus !== 0) {
              updatePayload.points = increment(-member.bonus);
              updatePayload.performancePoints = increment(-member.bonus);
              updatePayload.lastReason = '復原小組結算';
              updatePayload.lastUpdate = serverTimestamp();
            }
            batch.update(studentRef, updatePayload);
            if (member.historyId) {
              batch.delete(doc(db, 'artifacts', appId, 'public', 'data', 'point_history', member.historyId));
            }
          });
          await batch.commit();
        }
        const markerIds = lastAction.markerHistoryIds || [];
        for (let start = 0; start < markerIds.length; start += MAX_BATCH_WRITES) {
          const batch = writeBatch(db);
          markerIds.slice(start, start + MAX_BATCH_WRITES).forEach(historyId => {
            batch.delete(doc(db, 'artifacts', appId, 'public', 'data', 'point_history', historyId));
          });
          await batch.commit();
        }
      }
      setLastAction(null);
      notify('已復原上一步操作');
    } catch (err: any) {
      console.error(err);
      if (err?.message === 'ALREADY_REVERTED') {
        setLastAction(null);
        notify('該筆紀錄已被撤銷', 'info');
        return;
      }
      if (reportQuotaError(err)) return;
      notify('復原失敗，請稍後再試', 'error');
    } finally {
      scoreBatchBusy.current = false;
      setUndoingAction(false);
    }
  }, [lastAction, notify, reportQuotaError, revertStudentHistoryEntry, undoingAction]);

  const handleVariableBatchPointsUpdate = async (entries: ScoreEntry[], historyType = '匯入加扣分') => {
    if (scoreBatchBusy.current) return false;
    const roster = new Set(students.map(student => student.id));
    const valid = entries
      .map(entry => ({
        ...entry,
        change: fromTenths(toTenths(entry.change)),
        reason: entry.reason?.trim() || (entry.change > 0 ? '匯入加分' : '匯入扣分')
      }))
      .filter(({ studentId, change }) => roster.has(studentId) && Number.isFinite(change) && change !== 0);
    if (!selectedClassId || !valid.length || historyType === DRAW_HISTORY_TYPE || historyType === '兌獎') {
      notify('沒有可執行的加扣分資料', 'error');
      return false;
    }
    scoreBatchBusy.current = true;
    const eventId = doc(collection(db, 'artifacts', appId, 'public', 'data', 'point_history')).id;
    const committed: Awaited<ReturnType<typeof commitScoreChunk>> = [];
    try {
      for (const chunk of scoreBatchChunks(valid, MAX_BATCH_WRITES)) {
        committed.push(...await commitScoreChunk(db, appId, selectedClassId, teacherId, eventId, historyType, chunk));
      }
    } catch (err) {
      console.error(err);
      const quota = reportQuotaError(err);
      if (committed.length) {
        notify(`已儲存 ${committed.length} 筆，另 ${valid.length - committed.length} 筆未寫入。可先復原上一步再重新執行。`, 'error');
      } else if (!quota) {
        notify('加扣分寫入失敗，請稍後再試', 'error');
      }
    } finally {
      scoreBatchBusy.current = false;
    }
    if (!committed.length) return false;
    const items = committed.map(row => row.item);
    const people = new Set(items.map(item => item.studentId)).size;
    const label = `${historyType}（共 ${items.length} 筆／${people} 人）`;
    setLastAction({ id: eventId, kind: 'batch', classId: selectedClassId, items, label });
    sendScoreLog(committed.map(row => row.log));
    // Close the modal even on partial success so the same rows cannot be submitted again by accident.
    setShowScoreImportModal(false);
    setShowBatchActionModal(false);
    if (committed.length === valid.length) notify(`已完成${label}`);
    return committed.length === valid.length;
  };

  const handleBatchPointsUpdate = (points, reason, targetStudentIds: string[]) => {
    const finalReason = reason || (points > 0 ? '多人加分' : '多人扣分');
    return handleVariableBatchPointsUpdate(
      [...new Set(targetStudentIds)].map(studentId => ({ studentId, change: points, reason: finalReason })),
      '多人加扣分'
    );
  };

  const deleteStudent = useCallback((studentId, studentName) => {
    askConfirm(
      '刪除學生確認',
      `確定要刪除「${studentName}」的所有點數紀錄嗎？此動作無法復原。`,
      async () => {
        try {
          await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'student_points', studentId));
          setSelectedScoreStudent(current => current?.id === studentId ? null : current);
          notify(`已刪除 ${studentName}`);
        } catch (err) { 
          console.error(err);
          if (reportQuotaError(err)) return;
          notify('刪除失敗', 'error');
        }
      },
      true
    );
  }, [askConfirm, notify]);

  const updateStudentDetails = useCallback(async (studentId, name, studentNumber, gender) => {
    const nextName = name.trim();
    const nextNumber = studentNumber.trim();
    if (!nextName) {
      notify('學生姓名不可空白', 'error');
      return false;
    }
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'student_points', studentId), {
        name: nextName, studentNumber: nextNumber, gender: normalizeGender(gender)
      });
      notify('學生資料已更新');
      return true;
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return false;
      notify('修改學生資料失敗', 'error');
      return false;
    }
  }, [notify, reportQuotaError]);

  // --- 小組分組與小組連動加扣分邏輯 ---
  const handleAssignGroup = async (seatInput: string, groupId: number) => {
    const requestedNumbers: string[] = [...new Set<string>(seatInput
      .split(/[，,、\s]+/)
      .map(normalizeSeatNumber)
      .filter((number): number is string => Boolean(number)))];
    if (!requestedNumbers.length) return;

    const foundBySeat = new Map(students.map(student => [normalizeSeatNumber(student.studentNumber), student]));
    const matchedStudents = requestedNumbers.map(number => foundBySeat.get(number)).filter(Boolean);
    const missingNumbers = requestedNumbers.filter(number => !foundBySeat.has(number));
    if (!matchedStudents.length) {
      notify(`找不到座號：${missingNumbers.join('、')}`, 'error');
      return;
    }

    try {
      for (let start = 0; start < matchedStudents.length; start += MAX_BATCH_WRITES) {
        const batch = writeBatch(db);
        matchedStudents.slice(start, start + MAX_BATCH_WRITES).forEach(student => {
          batch.update(doc(db, 'artifacts', appId, 'public', 'data', 'student_points', student.id), { groupId });
        });
        await batch.commit();
      }
      const missingMessage = missingNumbers.length ? `；找不到座號：${missingNumbers.join('、')}` : '';
      notify(`已將 ${matchedStudents.length} 位學生加入${groupLabelFor(groupNames, groupId)}${missingMessage}`);
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return;
      notify('批次分組失敗，請檢查網路或 Firestore 存取權限', 'error');
    }
  };

  const handleRenameGroup = async (groupId: number, rawName: string) => {
    if (!selectedClassId) return false;
    const trimmed = String(rawName || '').trim().slice(0, 20);
    const nextGroupNames = { ...groupNames };
    if (trimmed) {
      nextGroupNames[String(groupId)] = trimmed;
    } else {
      delete nextGroupNames[String(groupId)];
    }
    setLocalGroupNamesByClass(prev => ({ ...prev, [selectedClassId]: nextGroupNames }));
    try { writeLocal(`group_names_${selectedClassId}`, JSON.stringify(nextGroupNames)); } catch {}
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'classes', selectedClassId), { groupNames: nextGroupNames });
      notify(trimmed ? `已將第 ${groupId} 組改名為「${trimmed}」` : `已恢復預設名稱「第 ${groupId} 組」`);
      return true;
    } catch (err) {
      console.error('更新小組名稱失敗', err);
      if (reportQuotaError(err)) return false;
      notify(trimmed ? `已在本機將第 ${groupId} 組改名為「${trimmed}」（若需跨裝置同步請發布最新 Firestore Rules）` : `已在本機恢復預設名稱「第 ${groupId} 組」`, 'info');
      return true;
    }
  };

  const handleRemoveFromGroup = async (studentId) => {
    try {
      const studentRef = doc(db, 'artifacts', appId, 'public', 'data', 'student_points', studentId);
      await updateDoc(studentRef, { groupId: null });
    } catch (err) {
      console.error(err);
      reportQuotaError(err);
    }
  };

  const handleGroupPoints = async (groupId, amount, reason) => {
    const groupLabel = groupLabelFor(groupNames, groupId);
    const groupMembers = students.filter(s => s.groupId === groupId);
    if (groupMembers.length === 0) {
      notify(`${groupLabel}目前沒有成員`, 'info');
      return;
    }
    const finalReason = reason || (amount > 0 ? `${groupLabel}加分` : `${groupLabel}扣分`);
    const eventId = doc(collection(db, 'artifacts', appId, 'public', 'data', 'point_history')).id;
    const historyIds: string[] = [];
    try {
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'group_points', `${selectedClassId}_${groupId}`), {
        classId: selectedClassId, groupId, points: increment(amount), updatedAt: serverTimestamp()
      }, { merge: true });
      for (let start = 0; start < groupMembers.length; start += 225) {
        const batch = writeBatch(db);
        groupMembers.slice(start, start + 225).forEach(s => {
          const historyRef = doc(collection(db, 'artifacts', appId, 'public', 'data', 'point_history'));
          historyIds.push(historyRef.id);
          batch.set(historyRef, {
            classId: selectedClassId, studentId: s.id, teacherId, change: amount,
            reason: finalReason, groupId, type: '小組加扣分', eventId, createdAt: serverTimestamp()
          });
        });
        await batch.commit();
      }
      sendScoreLog(groupMembers.map(student => ({
        type: '小組加扣分', studentId: student.id, studentNumber: student.studentNumber || '',
        studentName: student.name, change: amount, reason: finalReason, groupId
      })));
      setLastAction({
        id: eventId,
        kind: 'group',
        classId: selectedClassId,
        groupId,
        amount,
        historyIds,
        label: `${groupLabel} ${amount > 0 ? `+${amount}` : amount} 分`
      });
      notify(`${groupLabel}已${amount > 0 ? `+${amount}` : amount} 分；個人總積分會依 N 自動換算。`);
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return;
      notify('小組加扣分失敗', 'error');
    }
  };

  const executeSettleGroups = async (targetGroupIds: number[]) => {
    const targetSet = new Set(targetGroupIds);
    const targetStudents = students.filter(s => s.groupId != null && targetSet.has(s.groupId));
    const groupSnapshots = targetGroupIds.map(groupId => {
      const prevPoints = Number(groupPoints[groupId] || 0);
      const bonus = includeGroupPointsInIndividualTotal
        ? Math.round((prevPoints / (Number(groupPointDivisor) || 1)) * 10) / 10
        : 0;
      return { groupId, prevPoints, bonus };
    });
    const bonusByGroup = new Map(groupSnapshots.map(item => [item.groupId, item.bonus]));
    const eventId = doc(collection(db, 'artifacts', appId, 'public', 'data', 'point_history')).id;
    const memberSnapshots: Array<{ studentId: string; prevGroupId: number; bonus: number; historyId: string | null }> = [];
    const markerHistoryIds: string[] = [];

    try {
      const markerBatch = writeBatch(db);
      let hasMarkerWrites = false;
      for (const groupItem of groupSnapshots) {
        if (groupItem.prevPoints !== 0) {
          await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'group_points', `${selectedClassId}_${groupItem.groupId}`), {
            classId: selectedClassId, groupId: groupItem.groupId, points: 0, updatedAt: serverTimestamp()
          }, { merge: true });
        }
        const groupHasMembers = targetStudents.some(s => s.groupId === groupItem.groupId);
        // 若該組無組員或入帳為 0 分，仍寫入一筆結算分隔標記，讓小組紀錄能區分本輪與舊紀錄。
        if ((groupHasMembers && groupItem.bonus === 0) || (!groupHasMembers && groupItem.prevPoints !== 0)) {
          const firstMemberId = targetStudents.find(s => s.groupId === groupItem.groupId)?.id || '';
          const markerRef = doc(collection(db, 'artifacts', appId, 'public', 'data', 'point_history'));
          markerHistoryIds.push(markerRef.id);
          markerBatch.set(markerRef, {
            classId: selectedClassId,
            studentId: firstMemberId,
            teacherId,
            change: 0,
            reason: `第 ${groupItem.groupId} 組小組結算`,
            groupId: groupItem.groupId,
            type: '小組結算',
            eventId,
            createdAt: serverTimestamp()
          });
          hasMarkerWrites = true;
        }
      }
      if (hasMarkerWrites) await markerBatch.commit();
      for (let start = 0; start < targetStudents.length; start += 225) {
        const batch = writeBatch(db);
        targetStudents.slice(start, start + 225).forEach(student => {
          const bonus = bonusByGroup.get(student.groupId) || 0;
          const studentRef = doc(db, 'artifacts', appId, 'public', 'data', 'student_points', student.id);
          let historyId: string | null = null;
          if (bonus !== 0) {
            const finalReason = `第 ${student.groupId} 組小組結算`;
            const historyRef = doc(collection(db, 'artifacts', appId, 'public', 'data', 'point_history'));
            historyId = historyRef.id;
            batch.update(studentRef, {
              groupId: null,
              points: increment(bonus),
              performancePoints: typeof student.performancePoints === 'number'
                ? increment(bonus)
                : pointValue(student.points) + bonus,
              lastReason: finalReason,
              lastUpdate: serverTimestamp()
            });
            batch.set(historyRef, {
              classId: selectedClassId, studentId: student.id, teacherId, change: bonus,
              reason: finalReason, groupId: student.groupId, type: '小組結算', eventId, createdAt: serverTimestamp()
            });
          } else {
            batch.update(studentRef, { groupId: null });
          }
          memberSnapshots.push({ studentId: student.id, prevGroupId: student.groupId, bonus, historyId });
        });
        await batch.commit();
      }
      const logItems = targetStudents
        .filter(student => (bonusByGroup.get(student.groupId) || 0) !== 0)
        .map(student => {
          const bonus = bonusByGroup.get(student.groupId) || 0;
          return {
            type: '小組結算',
            studentId: student.id,
            studentNumber: student.studentNumber || '',
            studentName: student.name,
            change: bonus,
            reason: `第 ${student.groupId} 組小組結算`,
            groupId: student.groupId
          };
        });
      if (logItems.length > 0) sendScoreLog(logItems);

      const singleLabel = targetGroupIds.length === 1 ? `結算第 ${targetGroupIds[0]} 組` : '全班小組結算';
      setLastAction({
        id: eventId,
        kind: 'settle',
        classId: selectedClassId,
        groups: groupSnapshots,
        members: memberSnapshots,
        markerHistoryIds,
        label: `${singleLabel}（${targetStudents.length} 人）`
      });
      notify(`${singleLabel}完成！已將分數結算入個人並清空分組名單（可於左下角復原上一步）。`);
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return;
      notify('小組結算失敗，請稍後再試', 'error');
    }
  };

  const requestSettleAllGroups = () => {
    const total = selectedClass?.totalGroups || 6;
    const allGroupIds = Array.from({ length: total }, (_, idx) => idx + 1);
    const hasMembers = students.some(s => s.groupId != null);
    const hasPoints = allGroupIds.some(gid => Number(groupPoints[gid] || 0) !== 0);
    if (!hasMembers && !hasPoints) {
      notify('目前沒有組員或小組積分需要結算', 'info');
      return;
    }
    const summaryLines = allGroupIds
      .map(gid => {
        const count = students.filter(s => s.groupId === gid).length;
        const pts = Number(groupPoints[gid] || 0);
        const bonus = includeGroupPointsInIndividualTotal
          ? Math.round((pts / (Number(groupPointDivisor) || 1)) * 10) / 10
          : 0;
        if (count === 0 && pts === 0) return null;
        return `${groupLabelFor(groupNames, gid)}（${count} 人）：小組 ${formatPoints(pts)} 分 → 每人入帳 ${bonus >= 0 ? `+${formatStudentCardPoints(bonus)}` : formatStudentCardPoints(bonus)} 分`;
      })
      .filter(Boolean);
    const detail = includeGroupPointsInIndividualTotal
      ? `確定執行「全班結算」嗎？\n\n${summaryLines.join('\n')}\n\n執行後會將各組換算分數（取至小數第 1 位）正式加入組員個人可用與累積分數，並將小組積分歸零、清空全班分組名單。完成後可使用左下角「復原上一步」回復。`
      : `確定執行「全班結算」嗎？\n\n本班目前未開啟小組分數併入個人總積分，將直接把所有小組積分歸零並清空全班分組名單。完成後可使用左下角「復原上一步」回復。`;
    askConfirm('全班小組結算確認', detail, () => executeSettleGroups(allGroupIds));
  };

  const requestSettleSingleGroup = (groupId: number) => {
    const groupLabel = groupLabelFor(groupNames, groupId);
    const members = students.filter(s => s.groupId === groupId);
    const pts = Number(groupPoints[groupId] || 0);
    if (members.length === 0 && pts === 0) {
      notify(`${groupLabel}目前沒有成員與積分`, 'info');
      return;
    }
    const bonus = includeGroupPointsInIndividualTotal
      ? Math.round((pts / (Number(groupPointDivisor) || 1)) * 10) / 10
      : 0;
    const detail = includeGroupPointsInIndividualTotal
      ? `確定結算「${groupLabel}」嗎？\n組員人數：${members.length} 人\n目前小組積分：${formatPoints(pts)} 分（÷ ${formatPoints(groupPointDivisor)} = 每人 ${bonus >= 0 ? `+${formatStudentCardPoints(bonus)}` : formatStudentCardPoints(bonus)} 分）\n\n執行後將把換算分數正式加入這 ${members.length} 位組員個人分數，並將${groupLabel}積分歸零、清空組員名單。完成後可使用左下角「復原上一步」回復。`
      : `確定結算「${groupLabel}」嗎？\n本班目前未開啟小組分數併入個人總積分，將直接把${groupLabel}積分歸零並清空組員名單。完成後可使用左下角「復原上一步」回復。`;
    askConfirm(`${groupLabel}結算確認`, detail, () => executeSettleGroups([groupId]));
  };

  if (isLoggingOut) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 flex-col gap-4">
        <Loader2 className="w-12 h-12 text-indigo-600 animate-spin" />
        <p className="text-slate-600 font-medium">{logoutNotice}</p>
      </div>
    );
  }

  return (
    <div className="forest-dashboard max-w-7xl mx-auto p-4 sm:p-6 pb-20" style={{ '--teacher-forest-background': `url("${teacherDashboardBackgroundUrl}")` } as React.CSSProperties}>
      {/* 頂部功能導覽列 */}
      <header className="forest-topbar flex flex-row flex-nowrap justify-between items-center bg-white p-3 sm:p-4 rounded-xl shadow-sm mb-6 gap-3 sticky top-0 z-20 border-b border-slate-100 overflow-x-auto" style={{ '--teacher-topbar-overlay': `url("${teacherTopbarOverlayUrl}")` } as React.CSSProperties}>
        <div className="forest-topbar-identity flex shrink-0 items-center gap-2 sm:gap-3 min-w-0">
          <div className="forest-brand-copy hidden sm:block shrink-0">
            <p className="forest-brand-title">合作型積分平台</p>
            <p className="forest-brand-subtitle">一起累積，每天成長</p>
          </div>
          
          {/* 班級下拉選單與新增班級按鈕 */}
          <div className="flex items-center gap-2 min-w-0 flex-1 xl:flex-none">
            {classes.length > 0 ? (
              <div className="relative group min-w-0 flex-1 xl:flex-none">
                <select 
                  value={selectedClassId}
                  onChange={handleClassChange}
                  className="forest-class-select appearance-none bg-slate-50 border border-slate-300 text-slate-900 text-sm font-bold rounded-lg focus:ring-indigo-500 focus:border-indigo-500 block w-full min-w-0 max-w-full pl-3 pr-8 py-1.5 cursor-pointer hover:bg-slate-100 transition"
                >
                  {classes.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2 text-slate-700">
                  <ChevronDown className="w-4 h-4" />
                </div>
              </div>
            ) : (
              <div className="text-slate-500 font-medium text-sm italic">
                尚無班級，請點擊右側新增
              </div>
            )}
            
            <button 
              onClick={() => setShowCreateClassModal(true)}
              className="p-2 text-indigo-600 hover:bg-indigo-50 rounded-full transition"
              title="建立新班級"
            >
              <PlusCircle className="w-6 h-6" />
            </button>
          </div>
        </div>
        
        {/* 右側操作按鈕區 */}
        <div className="flex flex-nowrap shrink-0 gap-2 justify-end items-center whitespace-nowrap">
          {selectedClassId && (
            <>
              <div className="forest-top-view-switcher flex shrink-0 p-1" role="group" aria-label="積分管理模式">
                <button
                  onClick={() => setDashboardView('list')}
                  className={`flex items-center rounded-md p-2 text-sm font-bold transition ${dashboardView === 'list' ? 'bg-white shadow text-indigo-600' : 'text-slate-500 hover:text-slate-700'}`}
                  title="個人"
                  aria-label="個人積分管理"
                  aria-pressed={dashboardView === 'list'}
                >
                  <User className="h-4 w-4" />
                </button>
                <button
                  onClick={() => setDashboardView('group')}
                  className={`flex items-center rounded-md p-2 text-sm font-bold transition ${dashboardView === 'group' ? 'bg-white shadow text-indigo-600' : 'text-slate-500 hover:text-slate-700'}`}
                  title="小組"
                  aria-label="小組積分管理"
                  aria-pressed={dashboardView === 'group'}
                >
                  <Users className="h-4 w-4" />
                </button>
                <button title="全班" aria-label="全班積分管理" aria-pressed={dashboardView === 'class'}
                  onClick={() => setDashboardView('class')}
                  className={`flex items-center rounded-md p-2 transition ${dashboardView === 'class' ? 'bg-white shadow text-indigo-600' : 'text-slate-500 hover:text-slate-700'}`}>
                  <School className="h-4 w-4" />
                </button>
                <button title="閱讀積分" aria-label="閱讀積分" aria-pressed={dashboardView === 'reading'} onClick={() => setDashboardView('reading')}
                  className={`flex items-center rounded-md p-2 text-sm font-bold ${dashboardView === 'reading' ? 'bg-white text-emerald-800 shadow' : 'text-slate-600'}`}>
                  <BookOpen className="h-4 w-4" />
                </button>
              </div>
              <button onClick={() => setShowBatchActionModal(true)} className="flex items-center gap-2 bg-pink-600 text-white px-3 py-2 rounded-lg hover:bg-pink-700 transition shadow-md text-sm font-medium">
                <Zap className="w-4 h-4" />
                <span>多人加分</span>
              </button>
              <button type="button" onClick={() => setShowScoreImportModal(true)} className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-white px-3 py-2 text-sm font-medium text-emerald-800 hover:bg-emerald-50">
                <Upload className="w-4 h-4" /> 匯入分數
              </button>
              <button onClick={beginStudentManagement} className="flex items-center gap-2 bg-indigo-600 text-white px-3 py-2 rounded-lg hover:bg-indigo-700 transition shadow-md text-sm font-medium">
                <UserPlus className="w-4 h-4" />
                <span>學生管理</span>
              </button>
            </>
          )}

          <div className="w-px h-8 bg-slate-200 mx-1 hidden sm:block"></div>
          
          {selectedClassId && (
            <button
              type="button"
              onClick={() => setDrawOnlyMode(prev => !prev)}
              aria-pressed={drawOnlyMode}
              aria-label="學生抽獎模式"
              title={drawOnlyMode ? '抽獎模式已開啟（點學生只顯示抽獎，再點一次關閉）' : '開啟抽獎模式（點學生只顯示抽獎，隱藏加扣分）'}
              className={`flex items-center justify-center p-2 rounded-lg border transition ${
                drawOnlyMode
                  ? 'bg-amber-500 text-amber-950 border-amber-400 hover:bg-amber-400 shadow-md ring-2 ring-amber-200'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 shadow-sm'
              }`}
            >
              <Gift className="w-4 h-4" />
            </button>
          )}
          {selectedClassId && (
            <button
              type="button"
              onClick={() => setShowStatsModal(true)}
              aria-label="統計"
              title="統計"
              className="flex items-center justify-center bg-white text-slate-600 p-2 rounded-lg hover:bg-slate-50 border border-slate-200 transition shadow-sm"
            >
              <BarChart3 className="w-4 h-4" />
            </button>
          )}
          <button onClick={() => setShowSettingsModal(true)} className="flex items-center gap-2 bg-white text-slate-600 px-3 py-2 rounded-lg hover:bg-slate-50 border border-slate-200 transition shadow-sm text-sm" title="系統設定">
            <Settings className="w-4 h-4" />
          </button>
          <button onClick={() => handleLogoutWithBackup()} className="flex items-center gap-2 bg-slate-100 text-slate-600 px-3 py-2 rounded-lg hover:bg-slate-200 transition text-sm" title="備份並登出">
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 主內容區塊 */}
      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 text-slate-500">
          <Loader2 className="w-10 h-10 animate-spin mb-3 text-indigo-500" />
          <p>載入班級資料中...</p>
        </div>
      ) : !selectedClassId ? (
        <div className="flex flex-col items-center justify-center py-20 text-slate-400">
          <div className="w-20 h-20 bg-white rounded-full flex items-center justify-center mb-4 shadow-sm">
            <School className="w-10 h-10 text-indigo-300" />
          </div>
          <h2 className="text-xl font-bold text-slate-600 mb-2">歡迎使用優良點數管理系統！</h2>
          <p className="mb-6 text-sm">請先建立一個班級開始記錄學生表現。</p>
          <button 
            onClick={() => setShowCreateClassModal(true)}
            className="px-6 py-3 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 shadow-md font-bold flex items-center gap-2"
          >
            <PlusCircle className="w-5 h-5" /> 建立第一個班級
          </button>
        </div>
      ) : dashboardView === 'reading' ? (
        <ReadingPage key={selectedClassId} db={db} namespace={appId} classId={selectedClassId} className={selectedClass?.name || ''} teacherId={teacherId} students={students} backupUrl={backupUrl} />
      ) : dashboardView === 'class' ? (
        <ClassScorePage key={selectedClassId} db={db} namespace={appId} classId={selectedClassId}
          students={students} normalizeSeat={normalizeSeatNumber} onBackupEvent={sendClassScoreBackup} />
      ) : (
        <>
          <div className="forest-workspace animate-fade-in-up">
          {/* 左欄：Top 9 榮譽榜。 */}
          <TeacherHonorBoard topStudents={topStudents} honorFontScale={honorFontScale} />

          <main className="forest-main-workspace min-w-0">
          {/* 切換顯示：列表模式 vs 小組模式 */}
          {dashboardView === 'list' ? (
            <>
              {pendingWeeklyRuns.length > 0 && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50/95 px-4 py-2.5 text-sm text-amber-950 shadow-sm">
                  <div className="flex items-center gap-2 font-bold">
                    <Gift className="h-4 w-4 text-amber-700" />
                    <span>
                      上週獎勵待發放（{pendingWeeklyRuns[0].recipients.length}人）
                      {pendingWeeklyRuns.length > 1 ? `・另有 ${pendingWeeklyRuns.length - 1} 週待發放` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewWeeklyRun(pendingWeeklyRuns[0])}
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-amber-950 shadow-sm transition hover:bg-amber-400"
                  >
                    預覽名單並發放
                  </button>
                </div>
              )}
              {students.length === 0 ? (
              <div className="text-center py-16 bg-white rounded-xl shadow-sm border border-dashed border-slate-300">
                <UserPlus className="w-12 h-12 mx-auto text-slate-300 mb-4" />
                <h3 className="text-lg font-medium text-slate-600">目前沒有學生資料</h3>
                <p className="text-slate-400 text-sm mt-1">點擊上方「學生」按鈕新增名單</p>
              </div>
            ) : (
              <div className="forest-student-grid grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 xl:grid-cols-9 gap-2">
                {displayedStudents.map(student => (
                  <CompactStudentCard
                    key={student.id} 
                    student={student} 
                    selected={selectedScoreStudent?.id === student.id}
                    onSelect={setSelectedScoreStudent}
                    onShowHistory={setHistoryStudent}
                    fontScale={studentFontScale}
                    growthThresholds={growthThresholds}
                  />
                ))}
              </div>
            )}
            </>
          ) : (
            <GroupView 
              students={displayedStudents}
              totalGroups={selectedClass?.totalGroups || 6} 
              groupPoints={groupPoints}
              groupNames={groupNames}
              pointDivisor={groupPointDivisor}
              presets={actionPresets}
              onAssignGroup={handleAssignGroup}
              onRemoveFromGroup={handleRemoveFromGroup}
              onRenameGroup={handleRenameGroup}
              onGroupPointAction={handleGroupPoints}
              onShowGroupHistory={setHistoryGroupId}
              onSettleAllGroups={requestSettleAllGroups}
              onSettleSingleGroup={requestSettleSingleGroup}
            />
          )}
          </main>
          </div>
        </>
      )}

      {/* --- 彈出視窗 (MODALS) --- */}

      {/* 1. 建立新班級視窗 */}
      {showCreateClassModal && (
        <CreateClassModal 
          onClose={() => setShowCreateClassModal(false)}
          teacherId={teacherId}
          onCreated={handleClassCreated}
        />
      )}

      {/* 2. 日報表 / 雲端備份確認視窗 */}
      {showDailyPrompt && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50 animate-fade-in">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-6 text-center">
            <div className="w-16 h-16 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center mx-auto mb-4">
              {backupUrl ? <CloudUpload className="w-8 h-8" /> : <Mail className="w-8 h-8" />}
            </div>
            <h3 className="text-xl font-bold text-slate-800 mb-2">
              {backupUrl ? '雲端試算表備份' : '寄送日報表'}
            </h3>
            <p className="text-slate-600 text-sm mb-6">
              日期：{new Date().toLocaleDateString()}<br/>
              {backupUrl ? '是否立即將全班點數資料上傳至 Google 試算表？' : '是否要將全班點數整理並開啟 Gmail 寄送？'}
            </p>
            <div className="flex gap-3 justify-center">
              <button 
                onClick={() => setShowDailyPrompt(false)} 
                className="px-4 py-2 text-slate-500 hover:bg-slate-100 rounded-lg transition"
              >
                稍後再說
              </button>
              
              {backupUrl ? (
                <button 
                  onClick={() => handleCloudUpload(false)}
                  className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 shadow-md font-bold flex items-center gap-2"
                >
                  <CloudUpload className="w-4 h-4" /> 確認上傳
                </button>
              ) : (
                <button 
                  onClick={handleSendEmailReport}
                  className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 shadow-md font-bold flex items-center gap-2"
                >
                  <Mail className="w-4 h-4" /> 確認寄送
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. 學生管理視窗（單筆新增／批次新增／名單編輯） */}
      {showAddModal && (
        <div className="forest-modal-overlay fixed inset-0 flex items-center justify-center p-4 z-[110] backdrop-blur-sm">
          <div className={`forest-modal bg-white rounded-xl shadow-2xl w-full ${addTab === 'edit' ? 'max-w-3xl' : 'max-w-sm'} flex flex-col overflow-hidden animate-fade-in-up`}>
            <div className="forest-modal-titlebar shrink-0 bg-indigo-600 p-4 flex justify-between items-center">
              <h3 className="text-white font-bold flex items-center gap-2">
                <UserPlus className="w-5 h-5" /> 學生管理 ({selectedClass?.name})
              </h3>
              <button onClick={() => setShowAddModal(false)} className="text-white/80 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="flex shrink-0 border-b border-slate-200">
              <button 
                onClick={() => setAddTab('single')}
                className={`flex-1 py-3 text-sm font-medium transition ${addTab === 'single' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-indigo-50/50' : 'text-slate-500 hover:text-slate-700 hover:bg-slate-50'}`}
              >
                單筆輸入
              </button>
              <button 
                onClick={() => setAddTab('batch')}
                className={`flex-1 py-3 text-sm font-medium transition ${addTab === 'batch' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-indigo-50/50' : 'text-slate-500 hover:text-slate-700 hover:bg-slate-50'}`}
              >
                批次貼上
              </button>
              <button
                onClick={beginManagedStudentEdit}
                className={`flex-1 py-3 text-sm font-medium transition ${addTab === 'edit' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-indigo-50/50' : 'text-slate-500 hover:text-slate-700 hover:bg-slate-50'}`}
              >
                編輯資料
              </button>
              <button type="button" onClick={() => setAddTab('codes')} className="flex-1 py-3 text-sm font-medium text-emerald-800">查詢碼</button>
            </div>

            <div className={`p-5 sm:p-6 ${addTab === 'edit' ? 'flex flex-1 min-h-0 flex-col' : 'overflow-y-auto'}`}>
              {addTab === 'codes' ? (
                <BulkStudentCodes key={selectedClassId} students={students} classId={selectedClassId} className={selectedClass?.name || ''}
                  getToken={() => auth.currentUser.getIdToken()} />
              ) : addTab === 'single' ? (
                <form onSubmit={handleAddStudent}>
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1">座號 (可選)</label>
                      <input
                        type="number"
                        value={newStudentNum}
                        onChange={(e) => setNewStudentNum(e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                        placeholder="例如: 01"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1">姓名</label>
                      <input
                        type="text"
                        required
                        value={newStudentName}
                        onChange={(e) => setNewStudentName(e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                        placeholder="輸入學生姓名"
                        autoFocus
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1">性別</label>
                      <select value={newStudentGender} onChange={(e) => setNewStudentGender(e.target.value)} className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none bg-white">
                        <option value="">未指定</option>
                        <option value="male">男生</option>
                        <option value="female">女生</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex justify-end gap-3 mt-8">
                    <button
                      type="button"
                      onClick={() => setShowAddModal(false)}
                      className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg transition"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition shadow-md"
                    >
                      確認新增
                    </button>
                  </div>
                </form>
              ) : addTab === 'batch' ? (
                <form onSubmit={handleBatchAddStudent}>
                  <div className="space-y-3">
                    <div className="bg-blue-50 p-3 rounded-lg border border-blue-100 text-xs text-blue-700">
                      <p className="font-bold mb-1">使用說明：</p>
                      <ul className="list-disc pl-4 space-y-1">
                        <li>每行輸入一位學生</li>
                        <li>格式：座號 姓名 性別（性別可填男／女），或座號 姓名／僅姓名</li>
                      </ul>
                    </div>
                    <textarea
                      value={batchInput}
                      onChange={(e) => setBatchInput(e.target.value)}
                      className="w-full h-40 px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-sm font-mono leading-relaxed"
                      placeholder={`01 王小明 男\n02 李大華 女\n03 陳小安\n...`}
                      autoFocus
                    />
                  </div>
                  <div className="flex justify-end gap-3 mt-4">
                    <button type="button" onClick={() => setShowAddModal(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg">取消</button>
                    <button type="submit" className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 shadow-md flex items-center gap-2"><Users className="w-4 h-4" /> 批次建立</button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-1 min-h-0 flex-col gap-3">
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-slate-600">可勾選多位學生批次設定性別，或逐筆修改座號、姓名與性別後統一儲存。</p>
                    <span className="text-xs font-medium text-slate-500">共 {students.length} 位學生</span>
                  </div>
                  {students.length > 0 && (
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <button
                          type="button"
                          onClick={() => setSelectedManagedStudentIds(students.map(s => s.id))}
                          className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
                        >
                          全選
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedManagedStudentIds(
                            students.filter(s => !normalizeGender((managedStudentEdits[s.id] || s).gender)).map(s => s.id)
                          )}
                          className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
                        >
                          選未指定
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedManagedStudentIds([])}
                          className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-500 hover:bg-slate-100"
                        >
                          清除
                        </button>
                        <span className="ml-1 font-bold text-indigo-600">已選 {selectedManagedStudentIds.length} 人</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-slate-500 font-medium">批次設性別：</span>
                        <button
                          type="button"
                          disabled={selectedManagedStudentIds.length === 0}
                          onClick={() => applyBulkGenderToSelected('male')}
                          className="rounded border border-sky-200 bg-sky-50 px-2.5 py-1 font-bold text-sky-700 hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          男生
                        </button>
                        <button
                          type="button"
                          disabled={selectedManagedStudentIds.length === 0}
                          onClick={() => applyBulkGenderToSelected('female')}
                          className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1 font-bold text-rose-700 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          女生
                        </button>
                        <button
                          type="button"
                          disabled={selectedManagedStudentIds.length === 0}
                          onClick={() => applyBulkGenderToSelected('')}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 font-bold text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          未指定
                        </button>
                      </div>
                    </div>
                  )}
                  {students.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 py-10 text-center text-sm text-slate-500">目前班級尚無學生資料。</div>
                  ) : (
                    <div className="flex-1 min-h-0 max-h-[380px] overflow-y-auto rounded-lg border border-slate-200">
                      <div className="sticky top-0 z-10 grid grid-cols-[2.25rem_5rem_minmax(0,1fr)_7rem] items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-500">
                        <input
                          type="checkbox"
                          aria-label="全選學生"
                          checked={students.length > 0 && selectedManagedStudentIds.length === students.length}
                          onChange={(e) => setSelectedManagedStudentIds(e.target.checked ? students.map(s => s.id) : [])}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>座號</span><span>姓名</span><span>性別</span>
                      </div>
                      {students.map(student => {
                        const edit = managedStudentEdits[student.id] || {
                          studentNumber: student.studentNumber || '', name: student.name || '', gender: normalizeGender(student.gender)
                        };
                        const isChecked = selectedManagedStudentIds.includes(student.id);
                        return (
                          <div key={student.id} className={`grid grid-cols-[2.25rem_5rem_minmax(0,1fr)_7rem] items-center gap-2 border-b border-slate-100 px-3 py-2 last:border-b-0 ${isChecked ? 'bg-indigo-50/40' : ''}`}>
                            <input
                              type="checkbox"
                              aria-label={`選取 ${student.name}`}
                              checked={isChecked}
                              onChange={() => toggleManagedStudentSelection(student.id)}
                              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                            />
                            <input aria-label={`${student.name} 的座號`} value={edit.studentNumber} onChange={event => changeManagedStudent(student, 'studentNumber', event.target.value)} className="min-w-0 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none" placeholder="座號" />
                            <input aria-label={`${student.name} 的姓名`} value={edit.name} onChange={event => changeManagedStudent(student, 'name', event.target.value)} className="min-w-0 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none" placeholder="姓名" />
                            <select aria-label={`${student.name} 的性別`} value={edit.gender} onChange={event => changeManagedStudent(student, 'gender', event.target.value)} className="min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none"><option value="">未指定</option><option value="male">男生</option><option value="female">女生</option></select>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="flex shrink-0 justify-end gap-3 pt-2 border-t border-slate-100">
                    <button type="button" onClick={() => setShowAddModal(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg transition">取消</button>
                    <button type="button" disabled={savingManagedStudents || students.length === 0} onClick={saveManagedStudents} className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition shadow-md disabled:cursor-not-allowed disabled:bg-slate-400">{savingManagedStudents ? '儲存中…' : '儲存變更'}</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4. 全班批次加扣分視窗 */}
      {showBatchActionModal && (
        <BatchActionModal 
          onClose={() => setShowBatchActionModal(false)}
          onConfirm={handleBatchPointsUpdate}
          presets={actionPresets}
          students={students}
        />
      )}
      {showScoreImportModal && (
        <ScoreImportModal key={selectedClassId} students={students} normalizeSeatNumber={normalizeSeatNumber}
          onConfirm={handleVariableBatchPointsUpdate} onClose={() => setShowScoreImportModal(false)} notify={notify} />
      )}

      {/* 5. 班級分數統計與 CSV 匯出視窗 */}
      {showStatsModal && (
        <StatsModal 
          onClose={() => setShowStatsModal(false)}
          students={displayedStudents}
          classId={selectedClass?.name || teacherId}
        />
      )}

      {selectedScoreStudent && (
        <SharedScoreModal
          student={selectedScoreStudent}
          presets={actionPresets}
          drawOnlyMode={drawOnlyMode}
          onUpdatePoints={updatePoints}
          onOpenDraw={openStudentDraw}
          onClose={() => setSelectedScoreStudent(null)}
        />
      )}

      {drawSession && drawStudent && (
        <StudentDrawModal
          key={drawSession.id}
          student={drawStudent}
          session={drawSession}
          onDraw={saveStudentDraw}
          onActivity={() => resetIdleTimerRef.current?.()}
          onClose={() => setStudentDrawSession(null)}
        />
      )}

      {historyStudent && (
        <StudentHistoryModal
          key={historyStudent.id}
          student={historyStudent}
          classId={selectedClassId}
          onRevertEntry={(entry) => handleRevertStudentEntry(historyStudent, entry)}
          onClose={() => setHistoryStudent(null)}
        />
      )}

      {lastAction && lastAction.classId === selectedClassId && (
        <div className="fixed bottom-6 left-6 z-[95] flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50/95 px-3.5 py-2.5 text-sm font-medium text-amber-950 shadow-lg backdrop-blur-sm animate-fade-in-up">
          <span className="max-w-[14rem] truncate text-xs font-bold text-amber-900 sm:max-w-xs" title={lastAction.label}>
            剛剛：{lastAction.label}
          </span>
          <button
            type="button"
            disabled={undoingAction}
            onClick={handleUndoLastAction}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-bold text-white transition hover:bg-amber-700 disabled:opacity-50"
          >
            {undoingAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
            <span>復原上一步</span>
          </button>
          <button
            type="button"
            onClick={() => setLastAction(null)}
            className="rounded-full p-1 text-amber-700 hover:bg-amber-200/70 hover:text-amber-950"
            aria-label="關閉復原提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {historyGroupId !== null && (
        <GroupHistoryModal
          groupId={historyGroupId}
          groupName={groupLabelFor(groupNames, historyGroupId)}
          classId={selectedClassId}
          onClose={() => setHistoryGroupId(null)}
        />
      )}

      {/* 6. 系統設定視窗 (一般 / 班級管理 / 獎勵設定 / 備份與匯入 / 帳號安全) */}
      {previewWeeklyRun && (
        <WeeklyRewardPreviewModal
          run={previewWeeklyRun}
          issuing={issuingWeeklyReward}
          onConfirm={() => void handleIssueWeeklyRun(previewWeeklyRun)}
          onClose={() => setPreviewWeeklyRun(null)}
        />
      )}

      {showSettingsModal && (
        <SettingsModal 
          onClose={() => setShowSettingsModal(false)} 
          classId={teacherId}
          teacherUid={user.uid}
          currentEmail={teacherEmail}
          currentBackupUrl={backupUrl}
          currentAutoLogoutMinutes={autoLogoutMinutes}
          classes={classes}
          selectedClassId={selectedClassId}
          selectedClassName={selectedClass?.name || ''}
          students={students}
          onUpdateStudent={updateStudentDetails}
          onDeleteStudent={deleteStudent}
          onBatchImport={handleBatchImport}
          isPrimaryAdmin={(user.email || '').toLowerCase() === PRIMARY_ADMIN_EMAIL}
          honorFontScale={honorFontScale}
          onHonorFontScaleChange={changeHonorFontScale}
          studentFontScale={studentFontScale}
          onStudentFontScaleChange={changeStudentFontScale}
          drawCardTeacherId={teacherId}
          presets={actionPresets}
          presetTeacherId={teacherId}
          weeklyConfig={weeklyConfig}
          weeklyRuns={weeklyRuns}
          onSaveWeeklyConfig={handleSaveWeeklyConfig}
          onPreviewWeeklyRun={setPreviewWeeklyRun}
          onReverseWeeklyRun={handleReverseWeeklyRun}
        />
      )}
    </div>
  );
}

// --- 教師用學生查詢碼管理 ---
// 查分入口採「每班一組查詢碼」設計；此處只讓該班教師檢視與變更自己的代碼。
function StudentQueryModal({ classes, teacherId, selectedClassId, onSelectClass, onClose }) {
  const { notify, reportQuotaError } = useUI();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [queryCode, setQueryCode] = useState('');
  const [saving, setSaving] = useState(false);

  const beginEditing = (classItem) => {
    setEditingId(classItem.id);
    setQueryCode(classItem.classCode || '');
  };

  const saveCode = async (classItem) => {
    const nextCode = queryCode.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,32}$/.test(nextCode)) {
      notify('查詢碼須為 4–32 位英文、數字、底線或連字號', 'error');
      return;
    }
    const previousCode = classItem.classCode || '';
    if (nextCode === previousCode) {
      setEditingId(null);
      return;
    }

    setSaving(true);
    try {
      const classRef = doc(db, 'artifacts', appId, 'public', 'data', 'classes', classItem.id);
      const nextCodeRef = doc(db, 'artifacts', appId, 'public', 'data', 'class_codes', nextCode);
      await runTransaction(db, async (transaction) => {
        const currentClass = await transaction.get(classRef);
        if (!currentClass.exists() || currentClass.data().teacherId !== teacherId) throw new Error('NOT_OWNER');
        const occupiedCode = await transaction.get(nextCodeRef);
        if (occupiedCode.exists()) throw new Error('DUPLICATE_CLASS_CODE');

        transaction.set(nextCodeRef, { classId: classItem.id, teacherId, createdAt: serverTimestamp() });
        transaction.update(classRef, { classCode: nextCode });
        if (previousCode) {
          transaction.delete(doc(db, 'artifacts', appId, 'public', 'data', 'class_codes', previousCode));
        }
      });
      setEditingId(null);
      notify('學生查詢碼已更新');
    } catch (error: any) {
      console.error('更新學生查詢碼失敗', error);
      if (reportQuotaError(error)) return;
      notify(error?.message === 'DUPLICATE_CLASS_CODE' ? '此查詢碼已被其他班級使用' : '更新查詢碼失敗', 'error');
    } finally {
      setSaving(false);
    }
  };

  const copyCode = async (code) => {
    try {
      await navigator.clipboard.writeText(code);
      notify('學生查詢碼已複製');
    } catch {
      notify('無法自動複製，請手動選取查詢碼', 'info');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg overflow-hidden animate-fade-in-up">
        <div className="bg-cyan-700 p-4 flex items-center justify-between">
          <div>
            <h3 className="text-white font-bold flex items-center gap-2"><Search className="w-5 h-5" /> 學生查詢</h3>
            <p className="text-cyan-100 text-xs mt-1">確認或修改各班學生查分時輸入的班級查詢碼</p>
          </div>
          <button onClick={onClose} className="text-white/80 hover:text-white" aria-label="關閉學生查詢"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-3 max-h-[65vh] overflow-y-auto">
          {classes.length === 0 ? (
            <p className="text-center text-slate-500 py-8">尚未建立班級，請先建立班級後再提供學生查詢碼。</p>
          ) : classes.map((classItem) => (
            <div key={classItem.id} className={`border rounded-xl p-4 ${classItem.id === selectedClassId ? 'border-cyan-300 bg-cyan-50/50' : 'border-slate-200'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-bold text-slate-800 truncate">{classItem.name}</p>
                  {editingId === classItem.id ? (
                    <div className="mt-3">
                      <label className="block text-xs font-medium text-slate-600 mb-1">學生查詢碼</label>
                      <input
                        autoFocus
                        value={queryCode}
                        maxLength={32}
                        onChange={(event) => setQueryCode(event.target.value.toUpperCase())}
                        className="w-full px-3 py-2 border rounded-lg font-mono font-bold tracking-wide uppercase focus:ring-2 focus:ring-cyan-500 outline-none"
                        placeholder="例如：CLASS-01"
                      />
                      <p className="mt-1 text-xs text-slate-500">4–32 位英文、數字、底線或連字號</p>
                    </div>
                  ) : (
                    <div className="mt-2 flex items-center gap-2">
                      <code className="bg-white border border-cyan-200 text-cyan-800 font-bold px-2.5 py-1 rounded text-sm tracking-wide">{classItem.classCode || '尚未設定'}</code>
                      {classItem.classCode && <button onClick={() => copyCode(classItem.classCode)} className="text-slate-400 hover:text-cyan-700" title="複製查詢碼"><Copy className="w-4 h-4" /></button>}
                    </div>
                  )}
                </div>
                {editingId === classItem.id ? (
                  <div className="flex shrink-0 gap-2">
                    <button disabled={saving} onClick={() => setEditingId(null)} className="text-sm text-slate-600 px-2 py-1 hover:bg-slate-100 rounded">取消</button>
                    <button disabled={saving} onClick={() => saveCode(classItem)} className="text-sm bg-cyan-700 text-white px-3 py-1 rounded hover:bg-cyan-800 disabled:opacity-50">{saving ? '儲存中…' : '儲存'}</button>
                  </div>
                ) : (
                  <div className="flex shrink-0 gap-1">
                    <button onClick={() => onSelectClass(classItem.id)} className="p-1.5 text-slate-400 hover:text-cyan-700 hover:bg-cyan-50 rounded" title="切換至此班"><Users className="w-4 h-4" /></button>
                    <button onClick={() => beginEditing(classItem)} className="p-1.5 text-slate-400 hover:text-cyan-700 hover:bg-cyan-50 rounded" title="修改學生查詢碼"><Pencil className="w-4 h-4" /></button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="p-4 border-t bg-slate-50 flex justify-end"><button onClick={onClose} className="px-4 py-2 text-slate-600 hover:bg-slate-200 rounded-lg">關閉</button></div>
      </div>
    </div>
  );
}

function GroupActionModal({ groupId, onClose, onConfirm }) {
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    const value = Number(points);
    if (!Number.isFinite(value) || value === 0) return;
    await onConfirm(value, reason.trim() || '小組自訂加扣分');
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 backdrop-blur-sm">
      <form onSubmit={submit} className="bg-white rounded-xl shadow-2xl w-full max-w-sm overflow-hidden animate-fade-in-up">
        <div className="bg-indigo-600 p-4 flex items-center justify-between">
          <h3 className="text-white font-bold flex items-center gap-2"><Edit3 className="w-5 h-5" /> 第 {groupId} 組自訂加扣分</h3>
          <button type="button" onClick={onClose} className="text-white/80 hover:text-white"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">加減分數</label>
            <input type="number" required autoFocus value={points} onChange={event => setPoints(event.target.value)} placeholder="例如：5 或 -3" className="w-full px-3 py-2 border rounded-lg font-bold font-mono focus:ring-2 focus:ring-indigo-500 outline-none" />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">原因</label>
            <input type="text" value={reason} onChange={event => setReason(event.target.value)} placeholder="例如：合作表現優良" className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none" />
          </div>
          <div className="flex justify-end gap-3 pt-2"><button type="button" onClick={onClose} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg">取消</button><button type="submit" className="px-4 py-2 bg-indigo-600 text-white font-bold rounded-lg hover:bg-indigo-700">確認執行</button></div>
        </div>
      </form>
    </div>
  );
}

function GroupScoreModal({ groupId, groupName, currentPoints, presets, onConfirm, onClose }) {
  const displayGroupName = groupName || `第 ${groupId} 組`;
  const [customOpen, setCustomOpen] = useState(false);
  const [customPoints, setCustomPoints] = useState('');
  const [customReason, setCustomReason] = useState('');
  const [updating, setUpdating] = useState(false);
  const applyScore = async (points, reason) => {
    if (updating) return;
    setUpdating(true);
    try {
      await onConfirm(points, reason);
      setCustomOpen(false);
    } finally { setUpdating(false); }
  };
  const submitCustom = async (event) => {
    event.preventDefault();
    const points = Number(customPoints);
    if (!Number.isFinite(points) || points === 0) return;
    await applyScore(points, customReason.trim() || '小組自訂加扣分');
    setCustomPoints(''); setCustomReason('');
  };
  const actionPresets = presets.filter(preset => !preset.isRedemption);
  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={`${displayGroupName}共同加扣分`}>
      <div className="forest-score-modal w-full max-w-2xl overflow-hidden rounded-2xl bg-[#fffef9] shadow-2xl animate-fade-in-up">
        <div className="forest-score-modal-titlebar flex items-center justify-between px-5 py-4">
          <div><p className="text-xs font-bold tracking-[.14em] text-white/70">小組競賽操作</p><h3 className="text-lg font-bold text-white">{displayGroupName}共同加扣分</h3></div>
          <button type="button" onClick={onClose} className="rounded-full p-2 text-white/85 hover:bg-white/15 hover:text-white" aria-label="關閉小組加扣分視窗"><X className="h-5 w-5" /></button>
        </div>
        <div className="p-4 sm:p-5">
          <p className="mb-3 text-sm text-slate-600">目前小組積分：<strong className="text-emerald-700">{formatPoints(currentPoints)}</strong></p>
          <div className="forest-score-grid grid grid-cols-2 sm:grid-cols-4 gap-2">
            {actionPresets.map(preset => <button key={preset.id || preset.presetKey} disabled={updating} onClick={() => applyScore(preset.value, preset.label)} className={`h-20 rounded-lg border px-1 text-center text-sm font-bold transition disabled:opacity-40 ${preset.value > 0 ? 'border-blue-200 text-blue-700 bg-blue-50 hover:bg-blue-100' : 'border-pink-200 text-pink-700 bg-pink-50 hover:bg-pink-100'}`}><span className="block text-base leading-none">{preset.value > 0 ? `+${preset.value}` : preset.value}</span><span className="block mt-1 truncate">{preset.label}</span></button>)}
            <button disabled={updating} onClick={() => setCustomOpen(true)} className="h-20 rounded-lg border border-dashed border-slate-300 text-slate-600 text-sm font-bold hover:bg-slate-50 disabled:opacity-40"><Edit3 className="w-4 h-4 inline mr-1" />自訂</button>
          </div>
          {customOpen && <form onSubmit={submitCustom} className="mt-4 flex flex-col sm:flex-row gap-2 border-t border-slate-200 pt-4"><input autoFocus required type="number" value={customPoints} onChange={event => setCustomPoints(event.target.value)} placeholder="分數，例如 5 或 -3" className="px-3 py-2 border rounded-lg sm:w-44" /><input value={customReason} onChange={event => setCustomReason(event.target.value)} placeholder="原因（選填）" className="px-3 py-2 border rounded-lg flex-1" /><button className="px-4 py-2 bg-indigo-600 text-white font-bold rounded-lg">確認</button><button type="button" onClick={() => setCustomOpen(false)} className="px-3 py-2 text-slate-600">取消</button></form>}
        </div>
      </div>
    </div>, document.body
  );
}

// --- 小組管理視圖元件 ---
function GroupView({ students, totalGroups, groupPoints, groupNames = {}, pointDivisor, presets, onAssignGroup, onRemoveFromGroup, onRenameGroup, onGroupPointAction, onShowGroupHistory, onSettleAllGroups, onSettleSingleGroup }) {
  const [inputMap, setInputMap] = useState({}); 
  const [scoreGroupId, setScoreGroupId] = useState<number | null>(null);
  const [editingNameGroupId, setEditingNameGroupId] = useState<number | null>(null);
  const [editingGroupNameValue, setEditingGroupNameValue] = useState('');

  const beginEditGroupName = (groupId: number) => {
    setEditingNameGroupId(groupId);
    setEditingGroupNameValue(String(groupNames?.[String(groupId)] || ''));
  };

  const commitEditGroupName = async (groupId: number) => {
    if (editingNameGroupId !== groupId) return;
    const nextValue = editingGroupNameValue;
    setEditingNameGroupId(null);
    await onRenameGroup?.(groupId, nextValue);
  };

  const groups = Array.from({ length: totalGroups }, (_, i) => i + 1);

  const getGroupMembers = (groupId) => {
    return students
      .filter(s => s.groupId === groupId)
      .sort((a, b) => parseInt(a.studentNumber || 0) - parseInt(b.studentNumber || 0));
  };

  const handleSeatInput = (groupId, e) => {
    setInputMap(prev => ({ ...prev, [groupId]: e.target.value }));
  };

  const handleSeatSubmit = (groupId, e) => {
    e.preventDefault();
    const val = inputMap[groupId];
    if (val && val.trim()) {
      onAssignGroup(val.trim(), groupId);
      setInputMap(prev => ({ ...prev, [groupId]: '' }));
    }
  };

  return (
    <div className="animate-fade-in space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-white/80 px-3.5 py-2.5 shadow-sm">
        <p className="text-xs text-slate-600">
          換小組前請先結算：會將目前小組積分 ÷ N（取至小數第 1 位）正式入帳到組員個人分數，再歸零小組並清空名單。
        </p>
        <button
          type="button"
          onClick={onSettleAllGroups}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-indigo-700"
        >
          <CheckCircle className="h-3.5 w-3.5" />
          <span>全班結算</span>
        </button>
      </div>

      {/* 各小組卡片網格 */}
      <div className="forest-group-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {groups.map(groupId => {
          const members = getGroupMembers(groupId);
          const groupLabel = groupLabelFor(groupNames, groupId);
          const isEditingName = editingNameGroupId === groupId;
          return (
            <div key={groupId} role="button" tabIndex={0} onClick={() => setScoreGroupId(groupId)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setScoreGroupId(groupId); } }} className="forest-group-card bg-white rounded-xl shadow-sm border border-slate-200 flex flex-col h-80 cursor-pointer">
              {/* 小組標題（點擊名稱可修改組名） */}
              <div className="p-3 bg-slate-50 border-b border-slate-100 flex justify-between items-center gap-2 rounded-t-xl">
                {isEditingName ? (
                  <form
                    onSubmit={event => { event.preventDefault(); event.stopPropagation(); commitEditGroupName(groupId); }}
                    onClick={event => event.stopPropagation()}
                    className="flex items-center gap-1 min-w-0 flex-1"
                  >
                    <input
                      autoFocus
                      type="text"
                      maxLength={20}
                      value={editingGroupNameValue}
                      onChange={event => setEditingGroupNameValue(event.target.value)}
                      onBlur={() => commitEditGroupName(groupId)}
                      onKeyDown={event => {
                        if (event.key === 'Escape') {
                          event.stopPropagation();
                          setEditingNameGroupId(null);
                        }
                      }}
                      placeholder={`第 ${groupId} 組`}
                      className="w-full min-w-0 rounded border border-indigo-400 bg-white px-2 py-0.5 text-sm font-bold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-300"
                    />
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={event => { event.stopPropagation(); beginEditGroupName(groupId); }}
                    className="group/title inline-flex items-center gap-1 min-w-0 font-bold text-slate-700 hover:text-indigo-700 text-left truncate"
                    title="點擊修改小組名稱（留空則恢復預設）"
                  >
                    <span className="truncate">{groupLabel}</span>
                    <Pencil className="h-3 w-3 shrink-0 text-slate-400 opacity-60 group-hover/title:opacity-100 group-hover/title:text-indigo-600" />
                  </button>
                )}
                <div className="flex shrink-0 items-center gap-1.5"><span className="text-xs text-slate-500">小組 {formatPoints(groupPoints[groupId] || 0)} ÷ {formatPoints(pointDivisor)}</span><span className="text-xs bg-indigo-100 text-indigo-700 font-bold px-2 py-0.5 rounded-full">{members.length} 人</span></div>
              </div>
              
              {/* 輸入座號加入組員 */}
              <div className="p-2 border-b border-slate-100" onClick={event => event.stopPropagation()}>
                <form onSubmit={(e) => handleSeatSubmit(groupId, e)} className="flex gap-2">
                  <input 
                    type="text" 
                    value={inputMap[groupId] || ''}
                    onChange={(e) => handleSeatInput(groupId, e)}
                    placeholder="輸入座號（可用逗號分隔）"
                    className="flex-1 px-2.5 py-1 text-sm border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                  <button type="submit" className="text-indigo-600 hover:text-indigo-800 p-1" title="加入成員">
                    <PlusCircle className="w-5 h-5" />
                  </button>
                </form>
              </div>

              {/* 組員名單 */}
              <div className="flex-1 overflow-y-auto p-2 custom-scrollbar" onClick={event => event.stopPropagation()}>
                {members.length === 0 ? (
                  <p className="text-center text-slate-400 text-xs mt-6">尚無成員，可輸入 1,2,3 批次加入</p>
                ) : (
                  <div className="space-y-1">
                    {members.map(m => (
                      <div key={m.id} className="flex justify-between items-center text-sm p-1.5 hover:bg-slate-50 rounded group">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">{m.studentNumber || '#'}</span>
                          <span className="font-medium text-slate-800">{m.name}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`font-bold ${m.totalPoints >= 0 ? 'text-indigo-600' : 'text-red-500'}`}>{formatPoints(m.totalPoints)}</span>
                          <button
                            onClick={(event) => { event.stopPropagation(); onRemoveFromGroup(m.id); }}
                            className="text-slate-300 hover:text-red-500 opacity-0 group-hover:opacity-100 transition"
                            title="移出此組"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="forest-group-card-footer p-2.5 border-t border-slate-100 rounded-b-xl">
                <div className="flex items-center gap-2">
                  <button type="button" onClick={(event) => { event.stopPropagation(); onShowGroupHistory(groupId); }} className="whitespace-nowrap text-xs text-slate-500 hover:text-indigo-600 hover:underline" title="查看本組加扣分紀錄"><History className="inline h-3.5 w-3.5 mr-0.5" />紀錄</button>
                  <button type="button" onClick={(event) => { event.stopPropagation(); onSettleSingleGroup(groupId); }} className="whitespace-nowrap rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800 transition hover:bg-amber-100" title="結算本組分數入個人並清空本組名單">結算本組</button>
                </div>
                <span className="whitespace-nowrap text-xs font-bold text-emerald-700">小組加扣分</span>
              </div>
            </div>
          );
        })}
      </div>
      {scoreGroupId !== null && <GroupScoreModal groupId={scoreGroupId} groupName={groupLabelFor(groupNames, scoreGroupId)} currentPoints={groupPoints[scoreGroupId] || 0} presets={presets} onClose={() => setScoreGroupId(null)} onConfirm={(points, reason) => onGroupPointAction(scoreGroupId, points, reason)} />}
    </div>
  );
}

// --- 建立新班級視窗 ---
function CreateClassModal({ onClose, teacherId, onCreated }) {
  const { notify, reportQuotaError } = useUI();
  const [name, setName] = useState('');
  const [classCode, setClassCode] = useState('');
  
  useEffect(() => {
    const randomBytes = crypto.getRandomValues(new Uint8Array(10));
    const randomCode = Array.from(randomBytes, b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
    setClassCode(randomCode);
  }, []);
  
  const handleCreate = async (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    
    const finalCode = classCode.trim().toUpperCase();
    
    if (!/^[A-Z0-9_-]{4,32}$/.test(finalCode)) {
      notify('代碼須為 4–32 位英數字、底線或連字號', 'error'); return;
    }
    try {
      const classRef = doc(collection(db, 'artifacts', appId, 'public', 'data', 'classes'));
      const codeRef = doc(db, 'artifacts', appId, 'public', 'data', 'class_codes', finalCode);
      await runTransaction(db, async tx => {
        const existing = await tx.get(codeRef);
        if (existing.exists()) throw new Error('DUPLICATE_CLASS_CODE');
        tx.set(classRef, {
          name: name.trim(), teacherId, classCode: finalCode, totalGroups: 6, groupPointDivisor: 1,
          includeGroupPointsInIndividualTotal: true, growthThresholds: DEFAULT_GROWTH_THRESHOLDS,
          createdAt: serverTimestamp()
        });
        tx.set(codeRef, { classId: classRef.id, teacherId, createdAt: serverTimestamp() });
      });
      onCreated?.({ id: classRef.id, name: name.trim(), classCode: finalCode });
      notify(`已建立班級：${name.trim()}`);
      onClose();
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return;
      notify(err.message === 'DUPLICATE_CLASS_CODE' ? '班級代碼已有人使用，請換一組' : '建立班級失敗', 'error');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm overflow-hidden animate-fade-in-up">
        <div className="bg-indigo-600 p-4 flex justify-between items-center">
          <h3 className="text-white font-bold flex items-center gap-2">
            <PlusCircle className="w-5 h-5" /> 建立新班級
          </h3>
          <button onClick={onClose} className="text-white/80 hover:text-white"><X className="w-5 h-5" /></button>
        </div>
        <form onSubmit={handleCreate} className="p-6">
          <div className="mb-4">
            <label className="block text-sm font-medium text-slate-700 mb-1">班級名稱</label>
            <input 
              type="text" 
              value={name}
              onChange={e => setName(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
              placeholder="例如：一年五班、數學社團"
              autoFocus
              required
            />
          </div>
          <div className="mb-6">
            <label className="block text-sm font-medium text-slate-700 mb-1">班級代碼 (學生查分用)</label>
            <input 
              type="text" 
              value={classCode}
              onChange={e => setClassCode(e.target.value.toUpperCase())}
              className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none font-mono tracking-widest uppercase"
              placeholder="自訂英數字"
              required
            />
            <p className="text-xs text-slate-400 mt-1">可自訂易記代碼，建立後亦可於系統設定修改</p>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg">取消</button>
            <button type="submit" className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 shadow-md font-bold">建立班級</button>
          </div>
        </form>
      </div>
    </div>
  );
}

// --- 分數統計與 CSV 匯出視窗 ---
function StatsModal({ onClose, students, classId }) {
  const scoreOf = (student) => student.availablePoints ?? student.totalPoints ?? student.points;
  const performanceOf = (student) => student.performanceTotal ?? performanceBasePointsFor(student);
  const totalPoints = students.reduce((acc, curr) => acc + scoreOf(curr), 0);
  const avgPoints = students.length > 0 ? (totalPoints / students.length).toFixed(1) : 0;
  const maxPoints = students.length > 0 ? Math.max(...students.map(scoreOf)) : 0;
  const minPoints = students.length > 0 ? Math.min(...students.map(scoreOf)) : 0;

  const handleExport = () => {
    const BOM = '\uFEFF';
    let csvContent = BOM + "座號,姓名,可兌換點數,累積表現,最後更新原因,最後更新時間\n";
    
    const exportData = [...students].sort((a, b) => parseInt(a.studentNumber || 0) - parseInt(b.studentNumber || 0));
    
    exportData.forEach(s => {
      const dateStr = s.lastUpdate ? new Date(s.lastUpdate.seconds * 1000).toLocaleDateString() : '';
      const safeReason = (s.lastReason || '').replace(/,/g, '，');
      csvContent += `${s.studentNumber || ''},${s.name},${formatPoints(scoreOf(s))},${formatPoints(performanceOf(s))},${safeReason},${dateStr}\n`;
    });

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", `分數統計_${classId}_${new Date().toLocaleDateString()}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="forest-modal-overlay fixed inset-0 flex items-center justify-center p-4 z-[110] backdrop-blur-sm">
      <div className="forest-modal bg-white rounded-xl shadow-2xl w-full max-w-2xl overflow-hidden animate-fade-in-up flex flex-col max-h-[90vh]">
        <div className="forest-modal-titlebar bg-emerald-600 p-4 flex justify-between items-center flex-shrink-0">
          <h3 className="text-white font-bold flex items-center gap-2">
            <BarChart3 className="w-5 h-5" /> 班級分數統計 ({classId})
          </h3>
          <button onClick={onClose} className="text-white/80 hover:text-white"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-4 bg-slate-50 border-b border-slate-200 flex-shrink-0 grid grid-cols-4 gap-3 text-center">
          <div className="bg-white p-2.5 rounded-lg border shadow-sm">
            <div className="text-xs text-slate-500">學生總數</div>
            <div className="font-bold text-lg text-slate-800">{students.length}</div>
          </div>
          <div className="bg-white p-2.5 rounded-lg border shadow-sm">
            <div className="text-xs text-slate-500">平均可兌換</div>
            <div className="font-bold text-lg text-indigo-600">{avgPoints}</div>
          </div>
          <div className="bg-white p-2.5 rounded-lg border shadow-sm">
            <div className="text-xs text-slate-500">最高可兌換</div>
            <div className="font-bold text-lg text-emerald-600">{maxPoints}</div>
          </div>
          <div className="bg-white p-2.5 rounded-lg border shadow-sm">
            <div className="text-xs text-slate-500">最低可兌換</div>
            <div className="font-bold text-lg text-red-600">{minPoints}</div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          <table className="w-full text-sm text-left">
            <thead className="text-xs text-slate-500 uppercase bg-slate-100 sticky top-0">
              <tr>
                <th className="px-4 py-2 rounded-tl-lg">座號</th>
                <th className="px-4 py-2">姓名</th>
                <th className="px-4 py-2">可兌換</th>
                <th className="px-4 py-2">累積表現</th>
                <th className="px-4 py-2 rounded-tr-lg">最後更新</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {[...students].sort((a, b) => parseInt(a.studentNumber || 0) - parseInt(b.studentNumber || 0)).map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2 font-mono text-slate-500">{s.studentNumber}</td>
                  <td className="px-4 py-2 font-medium text-slate-800">{s.name}</td>
                  <td className={`px-4 py-2 font-bold ${scoreOf(s) < 0 ? 'text-red-500' : 'text-indigo-600'}`}>
                    {formatPoints(scoreOf(s))}
                  </td>
                  <td className={`px-4 py-2 font-bold ${performanceOf(s) < 0 ? 'text-red-500' : 'text-emerald-700'}`}>
                    {formatPoints(performanceOf(s))}
                  </td>
                  <td className="px-4 py-2 text-slate-400 text-xs">
                    {s.lastReason || '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button 
            onClick={handleExport}
            className="flex items-center gap-2 bg-emerald-600 text-white px-4 py-2 rounded-lg hover:bg-emerald-700 transition shadow-sm font-bold text-sm"
          >
            <Download className="w-4 h-4" />
            匯出 Excel (CSV)
          </button>
        </div>
      </div>
    </div>
  );
}

// --- 多人加扣分視窗 ---
function BatchActionModal({ onClose, onConfirm, presets, students }) {
  const { notify } = useUI();
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [targetMode, setTargetMode] = useState('all');
  const [seatInput, setSeatInput] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const handlePresetClick = (preset) => {
    setPoints(preset.value);
    setReason(preset.label);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const p = parseInt(points);
    if (isNaN(p) || p === 0) {
      notify('請輸入有效的非零分數', 'error');
      return;
    }
    if (!reason.trim()) {
      notify('請輸入加扣分理由', 'error');
      return;
    }
    let targets = students;
    if (targetMode === 'numbers') {
      const requestedNumbers = [...new Set(seatInput.split(/[\s,，]+/).map(normalizeSeatNumber).filter(Boolean))];
      if (!requestedNumbers.length) {
        notify('請輸入至少一個座號，例如：1,2,3,5,7', 'error'); return;
      }
      const byNumber = new Map(students.filter(student => student.studentNumber).map(student => [normalizeSeatNumber(student.studentNumber), student]));
      const missing = requestedNumbers.filter(number => !byNumber.has(number));
      if (missing.length) {
        notify(`找不到座號：${missing.join('、')}`, 'error'); return;
      }
      targets = requestedNumbers.map(number => byNumber.get(number));
    } else if (targetMode === 'select') {
      targets = students.filter(student => selectedIds.includes(student.id));
      if (!targets.length) {
        notify('請點選至少一位學生', 'error'); return;
      }
    }
    onConfirm(p, reason.trim(), targets.map(student => student.id));
  };

  const toggleStudent = (id) => setSelectedIds(current =>
    current.includes(id) ? current.filter(item => item !== id) : [...current, id]
  );

  const selectAllStudents = () => setSelectedIds(students.map(student => student.id));
  const selectStudentsByGender = (gender) => setSelectedIds(students.filter(student => student.gender === gender).map(student => student.id));

  return (
    <div className="forest-modal-overlay fixed inset-0 flex items-center justify-center p-4 z-[110] backdrop-blur-sm">
      <div className="forest-modal bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden animate-fade-in-up">
        <div className="forest-modal-titlebar bg-pink-600 p-4 flex justify-between items-center">
          <h3 className="text-white font-bold flex items-center gap-2">
            <Zap className="w-5 h-5" /> 多人加扣分
          </h3>
          <button onClick={onClose} className="text-white/80 hover:text-white"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-5">
          <div className="mb-5">
            <label className="block text-xs font-bold text-slate-500 uppercase mb-2">選擇加扣分對象</label>
            <div className="grid grid-cols-3 gap-2">
              <button type="button" onClick={() => setTargetMode('all')} className={`rounded-lg border px-2 py-2 text-sm font-bold ${targetMode === 'all' ? 'bg-pink-600 text-white border-pink-600' : 'bg-white text-slate-600 border-slate-200'}`}>全班加分<br/><span className="text-xs font-normal">{students.length} 人</span></button>
              <button type="button" onClick={() => setTargetMode('numbers')} className={`rounded-lg border px-2 py-2 text-sm font-bold ${targetMode === 'numbers' ? 'bg-pink-600 text-white border-pink-600' : 'bg-white text-slate-600 border-slate-200'}`}>輸入座號</button>
              <button type="button" onClick={() => setTargetMode('select')} className={`rounded-lg border px-2 py-2 text-sm font-bold ${targetMode === 'select' ? 'bg-pink-600 text-white border-pink-600' : 'bg-white text-slate-600 border-slate-200'}`}>點選座號<br/><span className="text-xs font-normal">{selectedIds.length} 人</span></button>
            </div>
            {targetMode === 'numbers' && <div className="mt-3"><label className="block text-xs text-slate-500 mb-1">座號可用逗號、空格或換行分隔</label><input value={seatInput} onChange={e => setSeatInput(e.target.value)} className="w-full px-3 py-2 border rounded-lg font-mono focus:ring-2 focus:ring-pink-500 outline-none" placeholder="例如：1,2,3,5,7" /></div>}
            {targetMode === 'select' && <div className="mt-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-slate-500">可先全選，再點選座號取消個別學生。</p>
                <div className="flex shrink-0 flex-wrap justify-end gap-1"><button type="button" onClick={selectAllStudents} disabled={students.length === 0 || selectedIds.length === students.length} className="rounded-md border border-pink-200 bg-white px-2.5 py-1.5 text-xs font-bold text-pink-700 transition hover:bg-pink-50 disabled:cursor-not-allowed disabled:opacity-50">全選全班</button><button type="button" onClick={() => selectStudentsByGender('male')} disabled={!students.some(student => student.gender === 'male')} className="rounded-md border border-sky-200 bg-white px-2.5 py-1.5 text-xs font-bold text-sky-700 transition hover:bg-sky-50 disabled:cursor-not-allowed disabled:opacity-50">全部男生</button><button type="button" onClick={() => selectStudentsByGender('female')} disabled={!students.some(student => student.gender === 'female')} className="rounded-md border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-bold text-rose-700 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50">全部女生</button></div>
              </div>
              <div className="max-h-40 overflow-y-auto grid grid-cols-4 gap-2 rounded-lg border p-2 bg-slate-50">{students.map(student => { const chosen = selectedIds.includes(student.id); return <button key={student.id} type="button" onClick={() => toggleStudent(student.id)} className={`rounded border px-1 py-2 text-xs ${chosen ? 'bg-pink-600 border-pink-600 text-white' : 'bg-white border-slate-200 text-slate-700 hover:border-pink-300'}`} title={student.name} aria-pressed={chosen}><span className="block font-bold">{student.studentNumber || '未設'}</span><span className="block truncate">{student.name}</span></button>; })}</div>
            </div>}
          </div>

          <div className="mb-5">
            <label className="block text-xs font-bold text-slate-500 uppercase mb-2">快速選擇預設項目</label>
            {presets.length === 0 ? (
              <p className="text-sm text-slate-400 italic">尚未設定獎勵項目，請至「獎勵項目設定」新增。</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {presets.filter(preset => !preset.isRedemption).map(preset => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handlePresetClick(preset)}
                    className={`px-3 py-1.5 rounded-full text-sm border transition flex items-center gap-1
                      ${preset.value > 0 
                        ? 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100' 
                        : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'}`}
                  >
                    <span>{preset.label}</span>
                    <span className="font-bold">
                      {preset.value > 0 ? `+${preset.value}` : preset.value}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-slate-100 my-4"></div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">分數 (可為負數)</label>
                <input
                  type="number"
                  value={points}
                  onChange={(e) => setPoints(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-pink-500 outline-none font-mono font-bold text-lg"
                  placeholder="0"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">理由</label>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-pink-500 outline-none"
                  placeholder="例如: 班級秩序優良"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button type="button" onClick={onClose} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg">取消</button>
              <button type="submit" className="px-4 py-2 bg-pink-600 text-white rounded-lg hover:bg-pink-700 shadow-md font-bold">
                確認執行
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

// --- 自訂獎勵項目設定視窗 ---
function ManagePresetsModal({ onClose = () => {}, presets, teacherId, embedded = false }) {
  const { notify, askConfirm, reportQuotaError } = useUI();
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const [isRedemption, setIsRedemption] = useState(false);
  const [drawCard, setDrawCard] = useState(false);
  const positivePreset = presets.find(preset => preset.presetKey === 'positive') || BUILT_IN_PRESETS[0];
  const negativePreset = presets.find(preset => preset.presetKey === 'negative') || BUILT_IN_PRESETS[1];
  const [defaultValues, setDefaultValues] = useState({
    positiveLabel: positivePreset.label, positiveValue: String(positivePreset.value),
    negativeLabel: negativePreset.label, negativeValue: String(negativePreset.value)
  });

  useEffect(() => {
    setDefaultValues({
      positiveLabel: positivePreset.label, positiveValue: String(positivePreset.value),
      negativeLabel: negativePreset.label, negativeValue: String(negativePreset.value)
    });
  }, [positivePreset.label, positivePreset.value, negativePreset.label, negativePreset.value]);

  const saveDefault = async (presetKey) => {
    const isPositive = presetKey === 'positive';
    const nextLabel = (isPositive ? defaultValues.positiveLabel : defaultValues.negativeLabel).trim();
    const nextValue = Number(isPositive ? defaultValues.positiveValue : defaultValues.negativeValue);
    if (!nextLabel || !Number.isFinite(nextValue) || nextValue === 0) {
      notify('請輸入項目名稱與非 0 分數', 'error');
      return;
    }
    try {
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'reward_presets', `${teacherId}_default_${presetKey}`), {
        label: nextLabel, value: nextValue, classId: teacherId, presetKey, updatedAt: serverTimestamp()
      }, { merge: true });
      notify('預設項目已儲存');
    } catch (error) {
      console.error(error);
      if (reportQuotaError(error)) return;
      notify('儲存預設項目失敗', 'error');
    }
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!label.trim() || !value) return;
    const points = Number(value);
    if (!Number.isSafeInteger(points) || (isRedemption && points === 0)) {
      notify('請輸入有效的整數點數。', 'error');
      return;
    }
    try {
      await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'reward_presets'), {
        label: label.trim(),
        value: isRedemption ? -Math.abs(points) : points,
        isRedemption,
        drawCard: isRedemption && drawCard,
        classId: teacherId, 
        createdAt: serverTimestamp()
      });
      setLabel('');
      setValue('');
      setIsRedemption(false);
      setDrawCard(false);
      notify('已新增獎勵項目');
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return;
      notify('新增失敗', 'error');
    }
  };

  const changeDrawPreset = async (preset) => {
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'reward_presets', preset.id), {
        drawCard: !preset.drawCard
      });
      notify(preset.drawCard ? '已改回一般兌獎' : '已設為兌點抽卡');
    } catch (error) {
      console.error(error);
      if (reportQuotaError(error)) return;
      notify('無法更新兌獎項目', 'error');
    }
  };

  const handleDelete = (id, itemLabel) => {
    askConfirm(
      '刪除項目確認',
      `確定要刪除「${itemLabel}」嗎？`,
      async () => {
        try {
          await deleteDoc(doc(db, 'artifacts', appId, 'public', 'data', 'reward_presets', id));
          notify('項目已刪除');
        } catch (err) { 
          console.error(err);
          if (reportQuotaError(err)) return;
          notify('刪除失敗', 'error');
        }
      },
      true
    );
  };

  return (
    <div className={embedded ? '' : 'fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50 backdrop-blur-sm'}>
      <div className={embedded ? 'space-y-4' : 'bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden animate-fade-in-up flex flex-col max-h-[90vh]'}>
        {!embedded && <div className="bg-indigo-600 p-4 flex justify-between items-center flex-shrink-0">
          <h3 className="text-white font-bold flex items-center gap-2">
            <List className="w-5 h-5" /> 獎勵項目設定
          </h3>
          <button onClick={onClose} className="text-white/80 hover:text-white"><X className="w-5 h-5" /></button>
        </div>}

        <div className={embedded ? 'space-y-3' : 'p-4 bg-slate-50 border-b border-slate-200 flex-shrink-0 space-y-3'}>
          <div>
            <p className="text-xs font-bold text-slate-500 uppercase mb-2">預設項目（個人與小組共用）</p>
            <div className="grid grid-cols-2 gap-2">
              {[['positive', '加分', 'positiveLabel', 'positiveValue'], ['negative', '扣分', 'negativeLabel', 'negativeValue']].map(([presetKey, title, labelKey, valueKey]) => (
                <div key={presetKey} className="bg-white border rounded-lg p-2 space-y-1.5">
                  <p className="text-xs font-bold text-slate-600">{title}</p>
                  <input value={(defaultValues as any)[labelKey]} onChange={event => setDefaultValues(previous => ({ ...previous, [labelKey]: event.target.value }))} className="w-full px-2 py-1 border rounded text-sm" aria-label={`${title}原因`} />
                  <div className="flex gap-1"><input type="number" value={(defaultValues as any)[valueKey]} onChange={event => setDefaultValues(previous => ({ ...previous, [valueKey]: event.target.value }))} className="min-w-0 flex-1 px-2 py-1 border rounded text-sm font-mono" aria-label={`${title}分數`} /><button type="button" onClick={() => saveDefault(presetKey)} className="text-xs bg-indigo-600 text-white px-2 rounded hover:bg-indigo-700">儲存</button></div>
                </div>
              ))}
            </div>
          </div>
          <form onSubmit={handleAdd} className="space-y-2">
            <div className="flex gap-2">
            <input 
              type="text" 
              value={label}
              onChange={e => setLabel(e.target.value)}
              placeholder="項目名稱 (如: 幫忙跑腿)" 
              className="min-w-0 flex-1 px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
              required
            />
            <input 
              type="number" 
              value={value}
              onChange={e => setValue(e.target.value)}
              placeholder={isRedemption ? "扣除點數" : "分數"}
              className="w-20 px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
              required
            />
            <button type="submit" className="bg-indigo-600 text-white p-2 rounded-lg hover:bg-indigo-700" title="新增項目">
              <Plus className="w-5 h-5" />
            </button>
            </div>
            <label className="flex items-center gap-2 text-xs text-amber-800 cursor-pointer">
              <input type="checkbox" checked={isRedemption} onChange={e => {
                setIsRedemption(e.target.checked);
                if (!e.target.checked) setDrawCard(false);
              }} />
              學生兌獎項目（扣除點數，但不標示為扣分）
            </label>
            {isRedemption && <label className="flex items-center gap-2 text-xs text-amber-800 cursor-pointer">
              <input type="checkbox" checked={drawCard} onChange={e => setDrawCard(e.target.checked)} />
              開啟扭蛋機，抽出並記錄獎卡
            </label>}
          </form>
        </div>

        <div className={embedded ? 'grid grid-cols-3 gap-2' : 'overflow-y-auto p-4 space-y-2 flex-1'}>
          {presets.filter(preset => !preset.presetKey).length === 0 ? (
            <div className="col-span-full text-center text-slate-500 py-8 text-sm flex flex-col items-center">
              <p className="mb-1 font-medium">尚未設定任何自訂項目</p>
              <p className="text-xs text-slate-400">新增後，所有班級皆可共用這些快速按鈕</p>
            </div>
          ) : (
            presets.filter(preset => !preset.presetKey).map(p => (
              <div key={p.id} className="flex min-w-0 flex-col justify-center gap-1.5 bg-white p-2 sm:p-3 rounded-lg border shadow-sm">
                <div className="flex items-start gap-x-2">
                  <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                    <span className={`min-w-0 break-words font-bold ${p.isRedemption ? 'text-amber-700' : p.value > 0 ? 'text-blue-600' : 'text-red-600'}`}>
                      {p.isRedemption ? `兌 −${Math.abs(p.value)}` : p.value > 0 ? `+${p.value}` : p.value}
                    </span>
                    <span className="min-w-0 break-words text-slate-700 font-medium">{p.label}{p.isRedemption && <span className="ml-1 text-xs text-amber-700">{isDrawPreset(p) ? '兌點抽卡' : '兌獎'}</span>}</span>
                  </div>
                  <button onClick={() => handleDelete(p.id, p.label)} className="shrink-0 text-slate-400 hover:text-red-500 p-1" aria-label={`刪除 ${p.label}`}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                {p.isRedemption && Number.isSafeInteger(p.value) && p.value < 0 && (
                  <button type="button" onClick={() => changeDrawPreset(p)} className="self-start rounded border border-amber-200 px-2 py-1 text-xs text-amber-800 hover:bg-amber-50">
                    {p.drawCard ? '改為一般兌獎' : '設為兌點抽卡'}
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// --- 系統設定視窗 (一般 / 班級管理 / 獎勵設定 / 備份與匯入 / 安全) ---
function SettingsModal({ onClose, classId, teacherUid, currentEmail, currentBackupUrl, currentAutoLogoutMinutes = DEFAULT_AUTO_LOGOUT_MINUTES, classes = [], selectedClassId, selectedClassName, students = [], onUpdateStudent, onDeleteStudent, onBatchImport, isPrimaryAdmin = false, honorFontScale = 1, onHonorFontScaleChange, studentFontScale = 1, onStudentFontScaleChange, drawCardTeacherId, presets = [], presetTeacherId, weeklyConfig = DEFAULT_WEEKLY_REWARD_CONFIG, weeklyRuns = [], onSaveWeeklyConfig, onPreviewWeeklyRun, onReverseWeeklyRun }) {
  const { notify, askConfirm, reportQuotaError } = useUI();
  const [activeTab, setActiveTab] = useState('general'); 
  const [email, setEmail] = useState(currentEmail || '');
  const [backupUrl, setBackupUrl] = useState(currentBackupUrl || '');
  const [autoLogoutMinutes, setAutoLogoutMinutes] = useState(normalizeAutoLogoutMinutes(currentAutoLogoutMinutes));
  const [editingClassId, setEditingClassId] = useState(null);
  const [editingClassName, setEditingClassName] = useState('');
  const [editingClassCode, setEditingClassCode] = useState('');
  const [editingTotalGroups, setEditingTotalGroups] = useState('6');
  const [editingGroupPointDivisor, setEditingGroupPointDivisor] = useState('1');
  const [editingIncludeGroupPoints, setEditingIncludeGroupPoints] = useState(true);
  const [growthStageSteps, setGrowthStageSteps] = useState<string[]>(() => DEFAULT_GROWTH_STAGE_STEPS.map(String));
  const [savingGrowthThresholds, setSavingGrowthThresholds] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [importText, setImportText] = useState('');
  const [teacherRequests, setTeacherRequests] = useState<any[]>([]);
  const [editingStudentId, setEditingStudentId] = useState<string | null>(null);
  const [editingStudentName, setEditingStudentName] = useState('');
  const [editingStudentNumber, setEditingStudentNumber] = useState('');
  const [editingStudentGender, setEditingStudentGender] = useState('');
  const [savingStudent, setSavingStudent] = useState(false);
  const [drawCards, setDrawCards] = useState(() => withCardImages(DRAW_CARD_DEFAULTS));
  const [drawCardsLoading, setDrawCardsLoading] = useState(true);
  const [drawCardsLoadFailed, setDrawCardsLoadFailed] = useState(false);
  const [showRewardGuide, setShowRewardGuide] = useState(true);
  const [githubCardImages, setGithubCardImages] = useState(CARD_IMAGE_OPTIONS);
  const [githubImageFile, setGithubImageFile] = useState('');
  const [githubImageName, setGithubImageName] = useState('');
  const [savingGithubImages, setSavingGithubImages] = useState(false);

  useEffect(() => {
    const selectedClass = classes.find(item => item.id === selectedClassId);
    setGrowthStageSteps(growthStepsFromThresholds(selectedClass?.growthThresholds).map(String));
  }, [classes, selectedClassId]);

  useEffect(() => {
    setBackupUrl(currentBackupUrl || '');
    setAutoLogoutMinutes(normalizeAutoLogoutMinutes(currentAutoLogoutMinutes));
  }, [currentBackupUrl, currentAutoLogoutMinutes]);

  useEffect(() => {
    if (!isPrimaryAdmin) { setTeacherRequests([]); return undefined; }
    const requestsRef = collection(db, 'artifacts', appId, 'public', 'data', 'teacher_requests');
    return onSnapshot(requestsRef, snapshot => {
      const pending = snapshot.docs
        .map(item => ({ id: item.id, ...item.data() } as any))
        .filter(item => item.status === 'pending')
        .sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
      setTeacherRequests(pending);
    }, err => {
      console.error('讀取教師申請失敗', err);
      notify('無法讀取教師申請，請確認已發布最新 Firestore Rules。', 'error');
    });
  }, [isPrimaryAdmin, notify]);

  useEffect(() => {
    setDrawCardsLoadFailed(false);
    if (!selectedClassId) {
      setDrawCards(withCardImages(DRAW_CARD_DEFAULTS));
      setShowRewardGuide(true);
      setDrawCardsLoading(false);
      return;
    }
    setDrawCardsLoading(true);
    const rewardCardRef = doc(db, 'artifacts', appId, 'public', 'data', 'reward_cards', selectedClassId);
    return onSnapshot(rewardCardRef, snapshot => {
      const settings = snapshot.data();
      const savedCards = settings?.cards;
      setShowRewardGuide(settings?.showRewardGuide !== false);
      setDrawCards(Array.isArray(savedCards) && savedCards.length ? withCardImages(savedCards) : withCardImages(DRAW_CARD_DEFAULTS));
      setDrawCardsLoading(false);
    }, error => {
      console.error('讀取抽獎卡設定失敗', error);
      setDrawCardsLoadFailed(true);
      setDrawCardsLoading(false);
    });
  }, [selectedClassId]);

  useEffect(() => {
    const imageLibraryRef = doc(db, 'artifacts', appId, 'public', 'data', 'card_image_library', 'github');
    return onSnapshot(imageLibraryRef, snapshot => {
      const savedImages = Array.isArray(snapshot.data()?.images) ? snapshot.data().images : [];
      const validCustomImages = savedImages.filter(image => image && CARD_IMAGE_FILE_PATTERN.test(image.file || '')).map(image => ({ id: image.id || image.file, file: image.file, name: image.name || image.file }));
      const knownFiles = new Set(CARD_IMAGE_OPTIONS.map(image => image.file));
      setGithubCardImages([...CARD_IMAGE_OPTIONS, ...validCustomImages.filter(image => !knownFiles.has(image.file))]);
    }, error => console.warn('讀取 GitHub 獎卡圖片清單失敗，改用內建圖片。', error));
  }, []);

  const handleUpdateGeneral = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const authDocRef = doc(db, 'artifacts', appId, 'public', 'data', 'teachers', teacherUid);
      await updateDoc(authDocRef, { email: email.trim(), updatedAt: serverTimestamp() });
      notify('一般設定已儲存！');
    } catch (err) { 
      console.error(err); 
      if (reportQuotaError(err)) return;
      notify('更新失敗', 'error'); 
    }
    setLoading(false);
  };

  const handleUpdateBackup = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const authDocRef = doc(db, 'artifacts', appId, 'public', 'data', 'teachers', teacherUid);
      await updateDoc(authDocRef, {
        backupUrl: backupUrl.trim(),
        autoLogoutMinutes: normalizeAutoLogoutMinutes(autoLogoutMinutes),
        updatedAt: serverTimestamp()
      });
      notify('備份與自動登出設定已儲存！');
    } catch (err) { 
      console.error(err); 
      if (reportQuotaError(err)) return;
      notify('更新失敗', 'error'); 
    }
    setLoading(false);
  };

  const handleUpdatePassword = async (e) => {
    e.preventDefault();
    setError('');
    if (!oldPassword || !newPassword || !confirmPassword) { setError('請填寫所有欄位'); return; }
    if (newPassword.length < 8) { setError('新密碼至少 8 碼'); return; }
    if (newPassword !== confirmPassword) { setError('兩次輸入的新密碼不符'); return; }
    setLoading(true);
    try {
      const currentUser = auth.currentUser;
      if (!currentUser || currentUser.isAnonymous || !currentUser.email) throw new Error('NOT_TEACHER');
      const credential = EmailAuthProvider.credential(currentUser.email, oldPassword);
      await reauthenticateWithCredential(currentUser, credential);
      await updatePassword(currentUser, newPassword);
      notify('Firebase 教師密碼修改成功');
      setOldPassword(''); setNewPassword(''); setConfirmPassword('');
    } catch (err) {
      console.error('Firebase 密碼變更失敗', err);
      setError('舊密碼錯誤、驗證已過期或網路錯誤');
    } finally { setLoading(false); }
  };

  const handleUpdateClassInfo = async (id) => {
    const name = editingClassName.trim();
    const nextCode = editingClassCode.trim().toUpperCase();
    const totalGroups = Number(editingTotalGroups);
    const groupPointDivisor = Number(editingGroupPointDivisor);
    if (!name || !/^[A-Z0-9_-]{4,32}$/.test(nextCode) || !Number.isInteger(totalGroups) || totalGroups < 1 || totalGroups > 20 || !Number.isFinite(groupPointDivisor) || groupPointDivisor <= 0 || groupPointDivisor > 100) {
      notify('請填寫名稱、4–32 位合法學生查詢代碼、1–20 組與有效 N 值', 'error'); return;
    }
    try {
      const classRef = doc(db, 'artifacts', appId, 'public', 'data', 'classes', id);
      const nextRef = doc(db, 'artifacts', appId, 'public', 'data', 'class_codes', nextCode);
      await runTransaction(db, async tx => {
        const oldClass = await tx.get(classRef);
        if (!oldClass.exists() || oldClass.data().teacherId !== classId) throw new Error('NOT_OWNER');
        const previousCode = oldClass.data().classCode;
        if (previousCode !== nextCode) {
          const existing = await tx.get(nextRef);
          if (existing.exists()) throw new Error('DUPLICATE_CLASS_CODE');
          tx.set(nextRef, { classId: id, teacherId: classId, createdAt: serverTimestamp() });
          if (previousCode) {
            const oldRef = doc(db, 'artifacts', appId, 'public', 'data', 'class_codes', previousCode);
            tx.delete(oldRef);
          }
        }
        tx.update(classRef, {
          name,
          classCode: nextCode,
          totalGroups,
          groupPointDivisor,
          includeGroupPointsInIndividualTotal: editingIncludeGroupPoints,
        });
      });
      setEditingClassId(null);
      notify('班級資訊已更新');
    } catch (err) {
      console.error(err);
      if (reportQuotaError(err)) return;
      notify(err.message === 'DUPLICATE_CLASS_CODE' ? '代碼已被其他班級使用' : '修改失敗', 'error');
    }
  };

  const saveGrowthThresholdSettings = async () => {
    if (!selectedClassId) { notify('請先在主畫面選擇要設定的班級。', 'error'); return; }
    const nextSteps = growthStageSteps.map(value => Number(value));
    const valid = nextSteps.length === 4 && nextSteps.every(value =>
      Number.isInteger(value) && value >= 1 && value <= 5000
    );
    if (!valid) {
      notify('請為四個區段填入 1–5000 的正整數每階分數（預設 30、40、50、60）。', 'error');
      return;
    }
    const nextThresholds = growthThresholdsFromSteps(nextSteps);
    setSavingGrowthThresholds(true);
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'public', 'data', 'classes', selectedClassId), { growthThresholds: nextThresholds });
      notify('學生卡成長分數區間已儲存，學生查分與成長圖鑑將同步更新。');
    } catch (saveError) {
      console.error('儲存成長分數區間失敗', saveError);
      if (reportQuotaError(saveError)) return;
      notify('儲存失敗，請確認已發布最新 Firestore Rules。', 'error');
    } finally {
      setSavingGrowthThresholds(false);
    }
  };

  const handleDeleteClass = (classItem) => {
    askConfirm(
      '刪除班級資料確認',
      `確定刪除「${classItem.name}」的 Firebase 班級、小組、學生、點數歷程與獎卡紀錄嗎？此動作無法復原。Google 試算表既有分頁不會被刪除。`,
      async () => {
        try {
          const classData = (name: string) => query(
            collection(db, 'artifacts', appId, 'public', 'data', name),
            where('classId', '==', classItem.id)
          );
          const records = [classData('student_points'), studentDraws(classItem.id), classData('point_history'), classData('group_points')];
          for (const recordsQuery of records) {
            const snapshot = await getDocs(recordsQuery);
            const docs = snapshot.docs;
            for (let start = 0; start < docs.length; start += MAX_BATCH_WRITES) {
              const batch = writeBatch(db);
              docs.slice(start, start + MAX_BATCH_WRITES).forEach(item => batch.delete(item.ref));
              await batch.commit();
            }
          }
          const batch = writeBatch(db);
          if (classItem.classCode) batch.delete(doc(db, 'artifacts', appId, 'public', 'data', 'class_codes', classItem.classCode));
          batch.delete(doc(db, 'artifacts', appId, 'public', 'data', 'classes', classItem.id));
          await batch.commit();
          if (selectedClassId === classItem.id) removeLocal(`last_selected_class_${classId}`);
          notify('班級資料已從網站資料庫刪除；Google 試算表分頁已保留。');
        } catch (err) {
          console.error(err);
          if (reportQuotaError(err)) return;
          notify('刪除班級失敗，請確認已發布最新 Firestore Rules', 'error');
        }
      },
      true
    );
  };

  const copyText = (text) => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        notify('班級代碼已複製！');
      }).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  };

  const fallbackCopy = (text) => {
    const el = document.createElement('textarea');
    el.value = text;
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
    notify('班級代碼已複製！');
  };

  const onImportSubmit = () => {
    onBatchImport(importText);
    setImportText('');
  };

  const beginStudentEdit = (student) => {
    setEditingStudentId(student.id);
    setEditingStudentName(student.name || '');
    setEditingStudentNumber(student.studentNumber || '');
    setEditingStudentGender(normalizeGender(student.gender));
  };

  const saveStudent = async (student) => {
    setSavingStudent(true);
    try {
      const saved = await onUpdateStudent?.(student.id, editingStudentName, editingStudentNumber, editingStudentGender);
      if (saved) setEditingStudentId(null);
    } finally { setSavingStudent(false); }
  };

  const updateDrawCard = (cardId, field, value) => {
    setDrawCards(current => current.map(card => card.id === cardId ? { ...card, [field]: field === 'weight' ? Math.max(0, Number(value) || 0) : value } : card));
  };

  const selectGithubCardImage = (cardId, imageFile) => {
    setDrawCards(current => current.map(card => card.id === cardId ? { ...card, imageFile } : card));
  };

  const addDrawCard = () => {
    const id = `custom_${Date.now()}`;
    setDrawCards(current => [...current, { id, name: '新獎卡', desc: '請填寫獎勵內容。', weight: 1, borderColor: '#BCE2F7', imageFile: 'class_applause.jpg', enabled: true }]);
  };

  const removeDrawCard = (cardId) => {
    setDrawCards(current => current.filter(card => card.id !== cardId));
  };

  const addGithubCardImage = () => {
    const file = githubImageFile.trim();
    if (!CARD_IMAGE_FILE_PATTERN.test(file)) { notify('檔名限英文、數字、.、_、-，副檔名為 JPG、PNG 或 WebP。', 'error'); return; }
    if (githubCardImages.some(image => image.file.toLowerCase() === file.toLowerCase())) { notify('此圖片已在選單中。', 'error'); return; }
    setGithubCardImages(current => [...current, { id: file, file, name: githubImageName.trim() || file }]);
    setGithubImageFile(''); setGithubImageName('');
  };

  const saveGithubCardImages = async () => {
    setSavingGithubImages(true);
    try {
      const customImages = githubCardImages.filter(image => !CARD_IMAGE_OPTIONS.some(defaultImage => defaultImage.file === image.file));
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'card_image_library', 'github'), { images: customImages, updatedAt: serverTimestamp() });
      notify('GitHub 圖片檔名清單已儲存，所有教師的抽獎卡選單會同步更新。');
    } catch (error) { console.error('儲存 GitHub 圖片清單失敗', error); notify('儲存失敗，請確認 Firestore Rules 已發布。', 'error'); }
    finally { setSavingGithubImages(false); }
  };

  const saveDrawCards = async () => {
    const hasEnabledCard = drawCards.some(card => card.enabled !== false && Number(card.weight) > 0);
    if (!hasEnabledCard) {
      notify('至少要保留一張已啟用且權重大於 0 的獎卡。', 'error');
      return;
    }
    if (!selectedClassId) { notify('請先在主畫面選擇要設定的班級。', 'error'); return; }
    try {
      await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'reward_cards', selectedClassId), {
        classId: selectedClassId, cards: withCardImages(drawCards), showRewardGuide, updatedAt: serverTimestamp()
      }, { merge: true });
      // 抽獎卡獨立頁維持同瀏覽器快速讀取；學生說明頁則使用上方 Firestore 班級設定。
      writeLocal(drawCardStorageKey(drawCardTeacherId), JSON.stringify(withCardImages(drawCards)));
      notify('抽獎卡設定已儲存；學生說明頁與抽獎卡會同步更新。');
    } catch (saveError) {
      console.error('儲存抽獎卡設定失敗', saveError);
      if (reportQuotaError(saveError)) return;
      notify('儲存失敗，請確認最新 Firestore Rules 已發布。', 'error');
    }
  };

  const reviewTeacherRequest = (requestItem, decision) => {
    const approved = decision === 'approved';
    askConfirm(
      approved ? '核准教師申請' : '駁回教師申請',
      approved
        ? `確定核准 ${requestItem.name}（${requestItem.organization}，${requestItem.email}）？核准後此帳號可建立及管理自己的班級。`
        : `確定駁回 ${requestItem.name}（${requestItem.email}）的教師申請？`,
      async () => {
        try {
          await runTransaction(db, async tx => {
            const requestRef = doc(db, 'artifacts', appId, 'public', 'data', 'teacher_requests', requestItem.id);
            const current = await tx.get(requestRef);
            if (!current.exists() || current.data().status !== 'pending') throw new Error('REQUEST_NOT_PENDING');
            if (approved) {
              tx.set(doc(db, 'artifacts', appId, 'public', 'data', 'teachers', requestItem.id), {
                teacherId: requestItem.id,
                email: current.data().email,
                backupUrl: '',
                autoLogoutMinutes: DEFAULT_AUTO_LOGOUT_MINUTES,
                createdAt: serverTimestamp()
              });
            }
            tx.update(requestRef, {
              status: decision,
              reviewedAt: serverTimestamp(),
              reviewedBy: teacherUid
            });
          });
          notify(approved ? '已核准教師帳號。' : '已駁回教師申請。');
        } catch (err) {
          console.error('審核教師申請失敗', err);
          if (reportQuotaError(err)) return;
          notify('審核失敗，請確認最新 Firestore Rules 已發布。', 'error');
        }
      },
      !approved
    );
  };

  return (
    <div className="forest-modal-overlay fixed inset-0 flex items-center justify-center p-4 z-[110] backdrop-blur-sm">
      <div className="forest-modal forest-settings-modal bg-white rounded-xl shadow-2xl w-full overflow-hidden animate-fade-in-up flex flex-col">
        <div className="forest-settings-titlebar bg-slate-800 p-4 flex justify-between items-center shrink-0">
          <h3 className="text-white font-bold flex items-center gap-2">
            <Settings className="w-5 h-5" /> 系統設定
          </h3>
          <button onClick={onClose} className="text-white/80 hover:text-white"><X className="w-5 h-5" /></button>
        </div>
        
        {/* 設定分頁標籤 */}
        <div className="forest-settings-tabs grid grid-cols-4 shrink-0 border-b border-slate-200">
          <button onClick={() => setActiveTab('general')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'general' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>一般</button>
          <button onClick={() => setActiveTab('classes')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'classes' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>班級管理</button>
          <button onClick={() => setActiveTab('rewards')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'rewards' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>獎勵設定</button>
          <button onClick={() => setActiveTab('weeklyReward')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'weeklyReward' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>每週獎勵</button>
          <button onClick={() => setActiveTab('backup')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'backup' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>備份</button>
          <button onClick={() => setActiveTab('drawCards')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'drawCards' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>抽獎卡</button>
          <button onClick={() => setActiveTab('roster')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'roster' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>刪除名單</button>
          <button onClick={() => setActiveTab('security')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'security' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>安全</button>
          {isPrimaryAdmin && <button onClick={() => setActiveTab('teacherRequests')} className={`flex-shrink-0 px-4 py-3 text-sm font-medium transition ${activeTab === 'teacherRequests' ? 'text-indigo-600 border-b-2 border-indigo-600 bg-slate-50' : 'text-slate-500 hover:text-slate-700'}`}>教師審核{teacherRequests.length ? ` (${teacherRequests.length})` : ''}</button>}
        </div>

        <div className="forest-settings-content min-h-0 flex-1 p-3 sm:p-6 overflow-y-auto">
          {/* 1. 一般設定 */}
          {activeTab === 'general' && (
            <form onSubmit={handleUpdateGeneral} className="space-y-5">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">教師信箱 (用於接收日報表)</label>
                <div className="relative">
                  <AtSign className="absolute left-3 top-3 w-4 h-4 text-slate-400" />
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full pl-9 pr-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none" placeholder="example@gmail.com" />
                </div>
              </div>
              <WebsiteStyleSelect />
              <div className="grid grid-cols-2 gap-3 border-t border-slate-200 pt-4">
              <div>
                <div className="block text-sm font-medium text-slate-700 mb-1">榮譽榜字體大小</div>
                <div className="flex items-center justify-between gap-1">
                  <button type="button" onClick={() => onHonorFontScaleChange?.(-0.1)} disabled={honorFontScale <= 0.8} className="w-10 h-10 rounded-lg border border-slate-300 text-xl font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40" aria-label="縮小榮譽榜字體">−</button>
                  <div className="flex-1 text-center"><span className="font-bold text-indigo-700 text-lg">{Math.round(honorFontScale * 100)}%</span><p className="text-xs text-slate-400">可調整 80%–160%</p></div>
                  <button type="button" onClick={() => onHonorFontScaleChange?.(0.1)} disabled={honorFontScale >= 1.6} className="w-10 h-10 rounded-lg border border-slate-300 text-xl font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40" aria-label="放大榮譽榜字體">+</button>
                </div>
              </div>
              <div>
                <div className="block text-sm font-medium text-slate-700 mb-1">學生卡字體大小</div>
                <div className="flex items-center justify-between gap-1">
                  <button type="button" onClick={() => onStudentFontScaleChange?.(-0.1)} disabled={studentFontScale <= 0.8} className="w-10 h-10 rounded-lg border border-slate-300 text-xl font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40" aria-label="縮小學生卡字體">−</button>
                  <div className="flex-1 text-center"><span className="font-bold text-indigo-700 text-lg">{Math.round(studentFontScale * 100)}%</span><p className="text-xs text-slate-400">可調整 80%–160%</p></div>
                  <button type="button" onClick={() => onStudentFontScaleChange?.(0.1)} disabled={studentFontScale >= 1.6} className="w-10 h-10 rounded-lg border border-slate-300 text-xl font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40" aria-label="放大學生卡字體">+</button>
                </div>
              </div>
              </div>
              <div className="pt-4">
                <button type="submit" disabled={loading} className="w-full bg-indigo-600 text-white font-bold py-2 rounded-lg hover:bg-indigo-700 transition shadow-md">{loading ? '儲存中...' : '儲存設定'}</button>
              </div>
            </form>
          )}

          {/* 2. 班級管理（班級名稱、學生查詢代碼、小組換算與個人總分） */}
          {activeTab === 'classes' && (
            <div className="space-y-4">
              {classes.length === 0 ? (
                <p className="text-slate-500 text-sm text-center py-4">尚未建立班級</p>
              ) : (
                classes.map(c => (
                  <div key={c.id} className="p-3 border rounded-lg bg-slate-50">
                    {editingClassId === c.id ? (
                      <div className="flex flex-col gap-2">
                        <label className="text-xs text-slate-500">班級名稱</label>
                        <input value={editingClassName} onChange={(e) => setEditingClassName(e.target.value)} className="px-2 py-1 text-sm border rounded bg-white" placeholder="班級名稱"/>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="text-xs text-slate-500">學生查詢代碼<input value={editingClassCode} onChange={(e) => setEditingClassCode(e.target.value.toUpperCase())} className="mt-1 w-full px-2 py-1 text-sm border rounded font-mono bg-white uppercase" placeholder="學生查詢代碼"/></label>
                          <label className="text-xs text-slate-500">分組數量<input type="number" min="1" max="20" step="1" value={editingTotalGroups} onChange={(e) => setEditingTotalGroups(e.target.value)} className="mt-1 w-full px-2 py-1 text-sm border rounded bg-white" placeholder="預設 6"/></label>
                        </div>
                        <label className="text-xs text-slate-500">小組積分換算 N（小組分數 ÷ N）</label>
                        <input type="number" min="0.01" max="100" step="0.01" value={editingGroupPointDivisor} onChange={(e) => setEditingGroupPointDivisor(e.target.value)} className="px-2 py-1 text-sm border rounded bg-white" />
                        <label className="flex items-start gap-2 rounded border border-emerald-100 bg-emerald-50/60 px-2.5 py-2 text-xs text-slate-700">
                          <input type="checkbox" checked={editingIncludeGroupPoints} onChange={(e) => setEditingIncludeGroupPoints(e.target.checked)} className="mt-0.5 h-4 w-4 accent-emerald-700" />
                          <span><span className="font-bold text-emerald-900">併入個人總積分</span><br />勾選後，個人總積分會加上所屬小組分數 ÷ N；取消勾選後只計算個人分數。</span>
                        </label>
                        <div className="flex justify-end gap-2 mt-1">
                          <button onClick={() => setEditingClassId(null)} className="text-xs text-slate-500 hover:text-slate-700 border bg-white px-2.5 py-1 rounded">取消</button>
                          <button onClick={() => handleUpdateClassInfo(c.id)} className="text-xs bg-emerald-600 text-white px-2.5 py-1 rounded hover:bg-emerald-700 font-bold">儲存</button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex justify-between items-start">
                        <div>
                          <span className="font-bold text-slate-800 block">{c.name}</span>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5">
                            <span className="text-xs text-slate-400">學生查詢代碼:</span>
                            <span className="text-xs bg-white border border-slate-200 text-indigo-700 font-bold px-2 py-0.5 rounded font-mono">
                              {c.classCode || c.id}
                            </span>
                            <button onClick={() => copyText(c.classCode || c.id)} className="text-slate-400 hover:text-indigo-600" title="複製學生查詢代碼">
                              <Copy className="w-3.5 h-3.5"/>
                            </button>
                            <span className="text-xs text-slate-300">｜</span>
                            <span className="text-xs text-slate-400">分組數量:</span>
                            <span className="text-xs bg-white border border-slate-200 text-emerald-700 font-bold px-2 py-0.5 rounded">
                              {c.totalGroups || 6} 組
                            </span>
                            <span className="text-xs text-slate-300">｜</span>
                            <span className={`text-xs font-bold ${c.includeGroupPointsInIndividualTotal !== false ? 'text-emerald-700' : 'text-slate-500'}`}>
                              小組 ÷ N {c.includeGroupPointsInIndividualTotal !== false ? '併入個人總分' : '不併入個人總分'}
                            </span>
                          </div>
                        </div>
                        <div className="flex gap-1"><button onClick={() => { setEditingClassId(c.id); setEditingClassName(c.name); setEditingClassCode(c.classCode || c.id); setEditingTotalGroups(String(c.totalGroups || 6)); setEditingGroupPointDivisor(String(c.groupPointDivisor || 1)); setEditingIncludeGroupPoints(c.includeGroupPointsInIndividualTotal !== false); }} className="flex items-center gap-1 text-xs text-slate-500 hover:text-indigo-600 px-2 py-1 border border-slate-200 rounded bg-white" title="編輯班級名稱、學生查詢代碼、分組數量、N 與個人總分規則"><Pencil className="w-3.5 h-3.5" />編輯</button><button onClick={() => handleDeleteClass(c)} className="text-slate-400 hover:text-red-600 p-1" title="刪除班級資料"><Trash2 className="w-4 h-4" /></button></div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* 3. 獎勵設定：共同加扣分與學生兌獎項目 */}
          {activeTab === 'rewards' && (
            <div className="space-y-4">
              <section className="rounded-lg border border-lime-200 bg-lime-50/60 p-3">
                <h4 className="flex items-center gap-2 text-sm font-bold text-slate-800"><Sprout className="h-4 w-4 text-lime-700" /> 學生卡成長分數區間</h4>
                <p className="mt-1 text-xs text-slate-600">「每階增加分數」（預設 30、40、50、60），自動推算 18 階門檻，並同步到學生查分與成長圖鑑。</p>
                <div className="forest-growth-step-grid mt-3 grid grid-cols-2 gap-2">
                  {['一（1-4階）', '二（5-8階）', '三（9-12階）', '四（13-17階）'].map((label, index) => (
                    <label key={label} className="text-xs font-medium text-slate-600">
                      <span className="block font-bold text-slate-700">{label}</span>
                      <input type="number" min="1" max="5000" step="1" value={growthStageSteps[index] ?? ''} onChange={(event) => setGrowthStageSteps(current => current.map((value, itemIndex) => itemIndex === index ? event.target.value : value))} className="mt-1 w-full rounded border border-lime-200 bg-white/85 px-2 py-1.5 text-sm font-bold text-slate-800" />
                    </label>
                  ))}
                </div>
                {(() => {
                  const parsedSteps = growthStageSteps.map(value => Number(value));
                  const stepsValid = parsedSteps.length === 4 && parsedSteps.every(value => Number.isInteger(value) && value >= 1 && value <= 5000);
                  if (!stepsValid) {
                    return (
                      <p className="mt-3 rounded bg-amber-50 px-2 py-1.5 text-xs font-medium text-amber-800">
                        請為四個區段輸入 1–5000 的正整數每階分數，以預覽 18 階門檻。
                      </p>
                    );
                  }
                  const previewMilestones = growthStageMilestonesFor(growthThresholdsFromSteps(parsedSteps));
                  return (
                    <p className="mt-3 rounded bg-white/65 px-2 py-1.5 text-xs leading-relaxed text-slate-600">
                      <span className="font-bold text-slate-700">18 階門檻預覽：</span>
                      1–4 階（{previewMilestones.slice(0, 4).join('、')}）、5–8 階（{previewMilestones.slice(4, 8).join('、')}）、9–12 階（{previewMilestones.slice(8, 12).join('、')}）、13–17 階（{previewMilestones.slice(12, 17).join('、')}）、第 18 階滿級（{previewMilestones[17]} 分以上）。
                    </p>
                  );
                })()}
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => setGrowthStageSteps(DEFAULT_GROWTH_STAGE_STEPS.map(String))} disabled={savingGrowthThresholds} className="rounded-lg border border-lime-300 bg-white px-3 py-2 text-xs font-bold text-lime-800 transition hover:bg-lime-100 disabled:cursor-not-allowed disabled:opacity-50">套用預設（30/40/50/60）</button>
                  <button type="button" onClick={saveGrowthThresholdSettings} disabled={!selectedClassId || savingGrowthThresholds} className="flex-1 rounded-lg bg-lime-700 py-2 text-sm font-bold text-white transition hover:bg-lime-800 disabled:cursor-not-allowed disabled:opacity-50">{savingGrowthThresholds ? '儲存中...' : '儲存成長分數區間'}</button>
                </div>
              </section>
              <div className="rounded-lg border border-emerald-100 bg-emerald-50/60 p-3">
                <h4 className="flex items-center gap-2 text-sm font-bold text-slate-800"><List className="h-4 w-4 text-emerald-700" /> 共同加扣分項目</h4>
                <p className="mt-1 text-xs text-slate-600">這些項目會出現在學生加扣分浮動視窗與小組操作中；兌獎會扣除點數，但不標示為扣分。</p>
              </div>
              <ManagePresetsModal embedded presets={presets} teacherId={presetTeacherId} />
            </div>
          )}

          {activeTab === 'weeklyReward' && (
            <WeeklyRewardSettingsPanel
              db={db}
              namespace={appId}
              classId={selectedClassId}
              className={selectedClassName}
              students={students}
              config={weeklyConfig}
              runs={weeklyRuns}
              onSaveConfig={onSaveWeeklyConfig}
              onPreviewRun={onPreviewWeeklyRun}
              onReverseRun={onReverseWeeklyRun}
              notify={notify}
            />
          )}
          
          {/* 4. 雲端備份與批次文字匯入還原 */}
          {activeTab === 'backup' && (
            <div className="space-y-5">
              <form onSubmit={handleUpdateBackup} className="space-y-3">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Google Apps Script 備份網址</label>
                  <input type="url" value={backupUrl} onChange={(e) => setBackupUrl(e.target.value)} className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-xs font-mono" placeholder="https://script.google.com/macros/s/.../exec" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">自動登出時間</label>
                  <select value={autoLogoutMinutes} onChange={event => setAutoLogoutMinutes(Number(event.target.value))} className="w-full appearance-none rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200">
                    {AUTO_LOGOUT_MINUTES_OPTIONS.map(minutes => <option key={minutes} value={minutes}>{minutes} 分鐘未操作後登出</option>)}
                    <option value={0}>永不自動登出</option>
                  </select>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-500">教師頁面未操作達設定時間時，系統會先上傳目前班級備份，再安全登出。</p>
                </div>
                <button type="submit" disabled={loading} className="w-full bg-indigo-600 text-white font-bold py-2 rounded-lg hover:bg-indigo-700 transition shadow-md text-sm">{loading ? '儲存中...' : '儲存備份與登出設定'}</button>
              </form>
              
              <div className="border-t border-slate-200 pt-4">
                <h4 className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5"><Upload className="w-4 h-4 text-indigo-600"/> 批次匯入 / 還原資料</h4>
                <p className="text-xs text-slate-500 mb-2">請貼上文字資料（格式：<span className="font-mono bg-slate-100 px-1 rounded">座號 姓名 性別 總分</span> 或 <span className="font-mono bg-slate-100 px-1 rounded">座號 姓名 總分</span>，性別可填男／女），每行一位學生。</p>
                <textarea
                  className="w-full h-28 px-3 py-2 border rounded-lg text-xs font-mono mb-2 focus:ring-2 focus:ring-indigo-500 outline-none"
                  placeholder={`01 王小明 男 10\n02 李大華 女 5\n03 陳小安 8\n...`}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                />
                <button 
                  type="button"
                  onClick={onImportSubmit}
                  className="w-full bg-white border border-indigo-500 text-indigo-600 font-bold py-2 rounded-lg hover:bg-indigo-50 transition shadow-sm flex items-center justify-center gap-2 text-sm"
                >
                  <FileInput className="w-4 h-4" /> 確認匯入至目前班級
                </button>
              </div>
            </div>
          )}

          {/* 4. 抽獎卡：每個班級獨立設定，學生說明頁以相同資料顯示。 */}
          {activeTab === 'drawCards' && (
            <div className="space-y-4">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-bold">設定抽獎卡與出現機率</p>
                <p className="mt-1 leading-relaxed">正在設定：{selectedClassName || '未選擇班級'}。權重越大，抽中的機率越高；設為 0 或取消啟用即不會出現。圖片採 GitHub 專案內建檔案，學生獎勵卡說明頁會讀取同一份設定。</p>
              </div>
              <label className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-sm font-bold text-emerald-950">
                <input type="checkbox" checked={showRewardGuide} disabled={!selectedClassId || drawCardsLoading || drawCardsLoadFailed} onChange={event => setShowRewardGuide(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-700" />
                學生查詢頁顯示「獎卡說明」
              </label>
              {isPrimaryAdmin && <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-950 space-y-2">
                <p className="font-bold">GitHub 自訂獎卡圖片清單（主要管理者）</p>
                <p>先在 GitHub 的 <code>public/reward-cards/</code> 上傳圖片，再把完整檔名加入此處，例如 <code>reading_reward.jpg</code>。</p>
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2"><input value={githubImageFile} onChange={event => setGithubImageFile(event.target.value)} placeholder="圖片檔名，例如 reading_reward.jpg" className="px-2 py-1.5 border rounded bg-white" /><input value={githubImageName} onChange={event => setGithubImageName(event.target.value)} placeholder="選單顯示名稱（選填）" className="px-2 py-1.5 border rounded bg-white" /><button type="button" onClick={addGithubCardImage} className="rounded bg-white border border-emerald-300 px-3 py-1.5 font-bold text-emerald-800">加入清單</button></div>
                <div className="flex flex-wrap gap-1">{githubCardImages.map(image => <span key={image.file} className="rounded bg-white border border-emerald-100 px-2 py-1 text-[11px]">{image.name}</span>)}</div>
                <button type="button" onClick={saveGithubCardImages} disabled={savingGithubImages} className="rounded bg-emerald-700 px-3 py-1.5 font-bold text-white disabled:opacity-50">{savingGithubImages ? '儲存中…' : '儲存圖片清單'}</button>
              </div>}
              {drawCardsLoading && <p className="text-center text-xs text-slate-400 py-3">讀取獎卡設定中…</p>}
              {drawCardsLoadFailed && <p role="alert" className="text-sm text-red-700">無法讀取抽獎卡設定，請重新開啟系統設定。</p>}
              <p className="text-xs text-slate-500">目前啟用的總權重：<span className="font-bold text-indigo-700">{drawCards.filter(card => card.enabled !== false).reduce((sum, card) => sum + (Number(card.weight) || 0), 0)}</span></p>
              {drawCards.map((card, index) => (
                <div key={card.id} className={`rounded-lg border p-3 space-y-2 ${card.enabled === false ? 'border-slate-200 bg-slate-50 opacity-70' : 'border-indigo-100 bg-indigo-50/30'}`}>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer"><input type="checkbox" checked={card.enabled !== false} onChange={(event) => updateDrawCard(card.id, 'enabled', event.target.checked)} className="accent-indigo-600" /> 啟用</label>
                    <span className="ml-auto text-xs text-slate-400">第 {index + 1} 張</span>
                    <button type="button" onClick={() => removeDrawCard(card.id)} disabled={drawCards.length <= 1} className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-30" title="移除這張獎卡" aria-label={`移除${card.name || '獎卡'}`}><Trash2 className="w-4 h-4" /></button>
                  </div>
                  <div className="grid grid-cols-[1fr_82px] gap-2">
                    <input value={card.name || ''} onChange={(event) => updateDrawCard(card.id, 'name', event.target.value)} className="min-w-0 px-2 py-1.5 text-sm font-bold border rounded bg-white" placeholder="獎卡名稱" aria-label="獎卡名稱" />
                    <label className="text-xs text-slate-500">權重<input type="number" min="0" step="1" value={card.weight ?? 0} onChange={(event) => updateDrawCard(card.id, 'weight', event.target.value)} className="mt-1 w-full px-2 py-1.5 text-sm border rounded bg-white" aria-label="出現權重" /></label>
                  </div>
                  <textarea value={card.desc || ''} onChange={(event) => updateDrawCard(card.id, 'desc', event.target.value)} className="w-full h-16 px-2 py-1.5 text-xs border rounded bg-white resize-none" placeholder="獎勵內容／說明" aria-label="獎勵內容" />
                  <label className="block text-xs text-slate-500">正式卡圖<select value={card.imageFile || `${card.imageKey || card.id || 'class_applause'}.jpg`} onChange={(event) => selectGithubCardImage(card.id, event.target.value)} className="mt-1 w-full px-2 py-1.5 text-sm border rounded bg-white">{githubCardImages.map(option => <option key={option.file} value={option.file}>{option.name}</option>)}</select></label>
                  <img src={cardImageUrl(card)} alt={`${card.name || '獎卡'} 預覽`} className="h-24 w-full rounded border border-slate-200 object-cover bg-white" loading="lazy" />
                </div>
              ))}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button type="button" onClick={addDrawCard} className="border border-indigo-300 text-indigo-700 bg-white font-bold py-2 rounded-lg text-sm hover:bg-indigo-50">＋ 新增獎卡</button>
                <button type="button" onClick={() => setDrawCards(withCardImages(DRAW_CARD_DEFAULTS))} className="border border-slate-300 text-slate-600 bg-white font-bold py-2 rounded-lg text-sm hover:bg-slate-50">還原預設</button>
              </div>
              <button type="button" onClick={saveDrawCards} disabled={!selectedClassId || drawCardsLoading || drawCardsLoadFailed} className="w-full bg-amber-500 text-amber-950 font-bold py-2.5 rounded-lg hover:bg-amber-400 transition shadow-sm text-sm disabled:opacity-50">儲存抽獎卡設定</button>
            </div>
          )}

          {/* 5. 名單管理：目前選取班級的學生可改姓名、座號、性別或刪除。 */}
          {activeTab === 'roster' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-500">目前班級：<span className="font-bold text-slate-700">{selectedClassName || '未選擇'}</span>。可在此修改姓名、座號、性別，或刪除學生資料。</p>
              {students.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">目前班級尚無學生名單</p> : students.map(student => (
                <div key={student.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  {editingStudentId === student.id ? <div className="space-y-2"><label className="text-xs text-slate-500">座號</label><input value={editingStudentNumber} onChange={event => setEditingStudentNumber(event.target.value)} className="w-full px-2 py-1.5 border rounded bg-white" placeholder="座號" /><label className="text-xs text-slate-500">姓名</label><input value={editingStudentName} onChange={event => setEditingStudentName(event.target.value)} className="w-full px-2 py-1.5 border rounded bg-white" placeholder="姓名" /><label className="text-xs text-slate-500">性別</label><select value={editingStudentGender} onChange={event => setEditingStudentGender(event.target.value)} className="w-full px-2 py-1.5 border rounded bg-white"><option value="">未指定</option><option value="male">男生</option><option value="female">女生</option></select><div className="flex justify-end gap-2 pt-1"><button onClick={() => setEditingStudentId(null)} className="px-3 py-1.5 text-xs text-slate-600">取消</button><button disabled={savingStudent} onClick={() => saveStudent(student)} className="px-3 py-1.5 text-xs font-bold text-white bg-indigo-600 rounded disabled:opacity-50">{savingStudent ? '儲存中…' : '儲存'}</button></div></div> : <div className="flex items-center gap-2"><div className="min-w-0 flex-1"><p className="font-bold text-slate-800 truncate">{student.studentNumber || '未編號'}　{student.name}</p><p className="text-xs text-slate-500 mt-1">性別：{student.gender === 'male' ? '男生' : student.gender === 'female' ? '女生' : '未指定'}　·　目前總分：{formatPoints(student.totalPoints ?? student.points)}</p></div><button onClick={() => beginStudentEdit(student)} className="p-2 rounded text-slate-500 hover:text-indigo-700 hover:bg-indigo-50" title="修改學生資料"><Pencil className="w-4 h-4" /></button><button onClick={() => onDeleteStudent?.(student.id, student.name)} className="p-2 rounded text-slate-500 hover:text-red-600 hover:bg-red-50" title="刪除學生資料"><Trash2 className="w-4 h-4" /></button></div>}
                </div>
              ))}
            </div>
          )}

          {/* 6. 帳號安全 (修改密碼) */}
          {activeTab === 'security' && (
            <form onSubmit={handleUpdatePassword} className="space-y-4">
              <div><label className="block text-sm font-medium text-slate-700 mb-1">舊密碼</label><input type="password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"/></div>
              <div><label className="block text-sm font-medium text-slate-700 mb-1">新密碼</label><input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"/></div>
              <div><label className="block text-sm font-medium text-slate-700 mb-1">確認新密碼</label><input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"/></div>
              {error && <div className="text-red-500 text-sm bg-red-50 p-2 rounded">{error}</div>}
              <div className="pt-2"><button type="submit" disabled={loading} className="w-full bg-slate-800 text-white font-bold py-2 rounded-lg hover:bg-slate-900 transition shadow-md">{loading ? '處理中...' : '確認修改密碼'}</button></div>
            </form>
          )}

          {isPrimaryAdmin && activeTab === 'teacherRequests' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-500">核對姓名、學校／單位與電子郵件後，再決定是否開通教師權限。</p>
              {teacherRequests.length === 0 ? <p className="text-sm text-center py-8 text-slate-400">目前沒有待審核的教師申請</p>
                : teacherRequests.map(requestItem => <div key={requestItem.id} className="border rounded-lg p-3 bg-amber-50/50">
                  <p className="font-bold text-slate-800">{requestItem.name || '未填姓名'}</p>
                  <p className="text-xs text-slate-600 mt-1">{requestItem.organization || '未填學校／單位'}</p>
                  <p className="text-xs text-indigo-700 mt-1 break-all">{requestItem.email}</p>
                  <div className="flex justify-end gap-2 mt-3"><button onClick={() => reviewTeacherRequest(requestItem, 'rejected')} className="px-3 py-1.5 text-xs border border-red-200 text-red-600 bg-white rounded hover:bg-red-50">駁回</button><button onClick={() => reviewTeacherRequest(requestItem, 'approved')} className="px-3 py-1.5 text-xs font-bold text-white bg-emerald-600 rounded hover:bg-emerald-700">核准</button></div>
                </div>)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// --- 小組加扣分歷程 ---
function WebsiteStyleSelect() {
  const { style, changeStyle } = useContext(WebsiteStyleContext);
  return (
    <label className="block border-t border-slate-200 pt-4 text-sm font-medium text-slate-700">
      網站風格
      <select value={style} onChange={event => changeStyle(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2">
        {WEBSITE_STYLES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
      <span className="mt-1 block text-xs text-slate-500">立即套用並記住此瀏覽器的選擇。</span>
    </label>
  );
}

function GroupHistoryModal({ groupId, groupName, classId, onClose }) {
  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showSettled, setShowSettled] = useState(false);

  useEffect(() => {
    setShowSettled(false);
    const historyQuery = query(
      collection(db, 'artifacts', appId, 'public', 'data', 'point_history'),
      where('classId', '==', classId),
      where('groupId', '==', groupId)
    );
    const unsubscribe = onSnapshot(historyQuery, (snapshot) => {
      const seenEvents = new Set<string>();
      const rows = snapshot.docs
        .map(item => ({ id: item.id, ...item.data() } as any))
        .filter(entry => entry.type === '小組加扣分' || entry.type === '小組結算')
        .sort((a, b) => {
          const diff = timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt);
          if (diff !== 0) return diff;
          // 同一毫秒或剛寫入時，讓結算標記排在該輪舊紀錄之前
          if (a.type !== b.type) return a.type === '小組結算' ? -1 : 1;
          return 0;
        })
        .filter(entry => {
          const eventKey = `${entry.type}_${entry.eventId || entry.id}`;
          if (seenEvents.has(eventKey)) return false;
          seenEvents.add(eventKey);
          return true;
        });
      setEntries(rows);
      setLoading(false);
    }, (snapshotError) => {
      console.error('讀取小組歷程失敗', snapshotError);
      setError('無法取得小組加扣分紀錄，請檢查網路或 Firestore 權限。');
      setLoading(false);
    });
    return () => unsubscribe();
  }, [classId, groupId]);

  const formatTime = (timestamp) => timestamp?.seconds
    ? new Date(timestamp.seconds * 1000).toLocaleString('zh-TW', { hour12: false })
    : '剛剛';

  const latestSettleIdx = entries.findIndex(entry => entry.type === '小組結算');
  const currentEntries = latestSettleIdx === -1 ? entries : entries.slice(0, latestSettleIdx);
  const settledEntries = latestSettleIdx === -1 ? [] : entries.slice(latestSettleIdx);
  const settledActionCount = settledEntries.filter(entry => entry.type === '小組加扣分').length;

  const renderEntryCard = (entry) => {
    if (entry.type === '小組結算') {
      return (
        <div key={entry.id} className="my-2 flex items-center gap-2 text-xs font-bold text-amber-800">
          <div className="h-px flex-1 bg-amber-200" />
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 whitespace-nowrap">
            已結算歸零 · {formatTime(entry.createdAt)}{entry.change !== 0 ? `（每人 ${entry.change > 0 ? `+${entry.change}` : entry.change} 分）` : ''}
          </span>
          <div className="h-px flex-1 bg-amber-200" />
        </div>
      );
    }
    return (
      <div key={entry.id} className="border border-slate-100 rounded-lg p-3 flex items-center gap-3">
        <span className={`shrink-0 font-black text-lg ${entry.change >= 0 ? 'text-indigo-600' : 'text-red-500'}`}>
          {entry.change > 0 ? `+${entry.change}` : entry.change}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-slate-700 truncate">{entry.reason || '未填寫原因'}</p>
          <p className="text-xs text-slate-400 mt-1">{formatTime(entry.createdAt)}</p>
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md max-h-[80vh] overflow-hidden animate-fade-in-up">
        <div className="bg-indigo-600 p-4 flex items-center justify-between"><h3 className="text-white font-bold flex items-center gap-2"><History className="w-5 h-5" /> {groupName || `第 ${groupId} 組`}加扣分紀錄</h3><button type="button" onClick={onClose} className="text-white/80 hover:text-white p-1" aria-label="關閉紀錄"><X className="w-5 h-5" /></button></div>
        <div className="overflow-y-auto max-h-[60vh] p-4">
          {loading ? <div className="py-10 text-center text-slate-400"><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />載入紀錄中...</div>
            : error ? <p className="p-3 text-sm text-red-600 bg-red-50 rounded-lg">{error}</p>
            : entries.length === 0 ? <p className="py-10 text-center text-slate-400 text-sm">目前尚無本組加扣分紀錄</p>
            : (
              <div className="space-y-2">
                {currentEntries.length > 0 ? (
                  currentEntries.map(renderEntryCard)
                ) : (
                  <p className="py-4 text-center text-slate-400 text-xs">本輪尚無新的小組加扣分紀錄</p>
                )}
                {settledEntries.length > 0 && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowSettled(prev => !prev)}
                      className="w-full rounded-lg border border-dashed border-amber-300 bg-amber-50/70 px-3 py-2 text-xs font-bold text-amber-800 hover:bg-amber-100/70 transition"
                    >
                      {showSettled
                        ? '▲ 收合已結算之舊紀錄'
                        : `▼ 已結算分隔（展開 ${settledActionCount} 筆舊紀錄）`}
                    </button>
                    {showSettled && (
                      <div className="mt-2 space-y-2 opacity-85">
                        {settledEntries.map(renderEntryCard)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
        </div>
      </div>
    </div>
  );
}

// --- 學生個人加扣分歷程 ---
type StudentPointEntry = {
  id: string;
  change: number;
  reason?: string;
  type?: string;
  createdAt?: { seconds: number };
};

type StudentDrawEntry = StudentDrawRecord & { id: string; createdAt?: { toMillis: () => number } };

function StudentGrowthCodex({ performanceTotal, growthThresholds, onBack }) {
  const milestones = growthStageMilestonesFor(growthThresholds);
  const currentStage = growthStageFor(performanceTotal, growthThresholds);
  const stageEntries = GROWTH_STAGE_LABELS.map((name, index) => ({
    index, stageNumber: index + 1, displayNumber: index + 1, name,
    minPoints: milestones[index],
    unlocked: index <= currentStage,
    isSealedTier: index >= GROWTH_SEALED_START_INDEX,
    isFinalStage: index === GROWTH_STAGE_LABELS.length - 1,
  }));
  const unlockedStageCount = stageEntries.filter(entry => entry.unlocked).length;
  const nextLockedEntry = stageEntries.find(entry => !entry.unlocked) || null;
  const remainingToNext = nextLockedEntry ? Math.max(0, Math.round((nextLockedEntry.minPoints - performanceTotal) * 10) / 10) : 0;

  return (
    <div className="forest-student-guide forest-codex-page min-h-screen p-4 sm:p-6 text-slate-800">
      <div className="max-w-5xl mx-auto">
        <header className="grid items-center gap-3 rounded-2xl border p-4 lg:grid-cols-[auto_auto_minmax(0,1fr)] lg:gap-4 lg:px-5">
          <button type="button" onClick={onBack} className="inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-sm font-bold text-emerald-950 transition hover:bg-emerald-100" title="返回學生查分">
            <ArrowLeft className="w-4 h-4" /> 返回查分
          </button>
          <div className="flex min-w-0 items-center justify-center gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-emerald-100 text-emerald-800 sm:h-12 sm:w-12">
              <BookOpen className="h-6 w-6" aria-hidden="true" />
            </div>
            <div className="min-w-0 text-center">
              <h1 className="text-xl font-black tracking-wide text-emerald-950 sm:text-3xl">奇幻森林成長圖鑑</h1>
              <p className="mt-1 text-xs leading-5 text-slate-600 sm:text-sm">累積表現達到門檻，就會點亮你的成長階段。</p>
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-xl border border-emerald-200 bg-[#e5eee2] px-3 py-3 text-sm font-semibold text-emerald-950 sm:text-base lg:flex-nowrap">
            <span className="shrink-0 whitespace-nowrap font-bold tabular-nums">{unlockedStageCount} / {stageEntries.length} 階</span>
            <div role="progressbar" aria-label="個人探索進度" aria-valuemin={0} aria-valuemax={stageEntries.length}
              aria-valuenow={unlockedStageCount} className="h-2.5 min-w-[3rem] flex-1 overflow-hidden rounded-full bg-white/90">
              <div
                className="h-full rounded-full bg-[#809d6f] transition-all duration-500"
                style={{ width: `${Math.round((unlockedStageCount / stageEntries.length) * 100)}%` }}
              />
            </div>
            <span className="basis-full text-center sm:basis-auto lg:shrink-0 lg:whitespace-nowrap">
              {nextLockedEntry
                ? `下一階 ${formatPoints(nextLockedEntry.minPoints)} 分，還差 ${formatPoints(remainingToNext)} 分`
                : '已解鎖全部 18 階！'}
            </span>
          </div>
        </header>

        <main className="mt-6 space-y-8">
          {GROWTH_CODEX_CHAPTERS.map((chapter) => {
            const chapterTitle = chapter.title;
            const items = stageEntries.slice(chapter.range[0], chapter.range[1] + 1);
            const chapterUnlocked = items.filter(item => item.unlocked).length;
            return (
              <section key={chapter.id} aria-label={chapterTitle}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
                  <div className="flex items-center gap-2">
                    <span className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-black ${chapter.sealed ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                      {chapter.sealed ? '✦' : '♣'}
                    </span>
                    <h2 className="text-base sm:text-lg font-black text-slate-800">{chapterTitle}</h2>
                    {chapter.sealed && (
                      <span className="rounded-full bg-amber-100/90 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                        神秘封印區
                      </span>
                    )}
                  </div>
                  <span className="text-xs font-bold text-slate-500">已點亮 {chapterUnlocked} / {items.length}</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
                  {items.map(entry => {
                    if (entry.unlocked) {
                      return (
                        <article
                          key={entry.stageNumber}
                          className={`forest-codex-card forest-codex-unlocked relative flex flex-col overflow-hidden rounded-2xl border p-3 sm:p-3.5 transition ${entry.isFinalStage ? 'forest-codex-final' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-1 text-xs font-bold">
                            <span className={`rounded-full px-2 py-0.5 ${entry.isFinalStage ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100/90 text-emerald-800'}`}>
                              {entry.isFinalStage ? '最終滿級' : `第 ${entry.displayNumber} 階`}
                            </span>
                            <span className="text-slate-500">{formatPoints(entry.minPoints)} 分</span>
                          </div>

                          <div className="forest-codex-stage-art mt-2">
                            <div
                              className="forest-codex-tree-img"
                              style={{ backgroundImage: `url('${growthStageImageUrl(entry.index)}')` }}
                              role="img"
                              aria-label={`第 ${entry.displayNumber} 階：${entry.name}`}
                            />
                          </div>

                          <h3 className="mt-2.5 text-center text-base sm:text-lg font-black text-slate-800 tracking-wide">
                            {entry.name}
                          </h3>

                        </article>
                      );
                    }

                    if (entry.isSealedTier) {
                      return (
                        <article
                          key={entry.stageNumber}
                          className={`forest-codex-card forest-codex-sealed relative flex flex-col overflow-hidden rounded-2xl border p-3 sm:p-3.5 ${entry.isFinalStage ? 'forest-codex-sealed-final' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-1 text-xs font-bold">
                            <span className="rounded-full bg-white/15 px-2 py-0.5 text-amber-200">
                              {entry.isFinalStage ? '最終滿級' : `第 ${entry.displayNumber} 階`}
                            </span>
                            <span className="inline-flex items-center gap-1 text-amber-200/95">
                              <Lock className="w-3 h-3" /> {formatPoints(entry.minPoints)} 分
                            </span>
                          </div>

                          <div className="forest-codex-seed-seal mt-2" aria-label={`第 ${entry.stageNumber} 階神秘種子封印中`}>
                            <div className="forest-codex-seed-halo" />
                            <svg viewBox="0 0 120 120" className="forest-codex-seed-svg" aria-hidden="true">
                              <defs>
                                <radialGradient id={`seedGlow-${entry.stageNumber}`} cx="50%" cy="45%" r="55%">
                                  <stop offset="0%" stopColor="#fef3c7" />
                                  <stop offset="55%" stopColor="#86efac" />
                                  <stop offset="100%" stopColor="#166534" />
                                </radialGradient>
                              </defs>
                              <circle cx="60" cy="60" r="46" fill="none" stroke="rgba(253,230,138,0.35)" strokeWidth="1.5" strokeDasharray="5 5" />
                              <circle cx="60" cy="60" r="36" fill="rgba(255,255,255,0.06)" stroke="rgba(167,243,208,0.4)" strokeWidth="1.2" />
                              <path d="M60 27 C75 42, 82 62, 74 79 C68 90, 52 90, 46 79 C38 62, 45 42, 60 27 Z" fill={`url(#seedGlow-${entry.stageNumber})`} stroke="#fef08a" strokeWidth="2" />
                              <path d="M60 36 C56 52, 57 68, 60 82" fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="2" strokeLinecap="round" />
                              <circle cx="32" cy="34" r="2.2" fill="#fde68a" />
                              <circle cx="90" cy="40" r="1.8" fill="#bbf7d0" />
                              <circle cx="86" cy="84" r="2.2" fill="#fde68a" />
                              <circle cx="34" cy="82" r="1.6" fill="#bbf7d0" />
                            </svg>
                            <span className="forest-codex-seed-q" aria-hidden="true">?</span>
                          </div>

                          <h3 className="mt-2.5 text-center text-base sm:text-lg font-black tracking-widest text-amber-100">
                            ???
                          </h3>

                          <div className="mt-2 rounded-xl border border-amber-200/25 bg-black/20 px-2.5 py-2 text-center text-xs font-bold text-amber-100/90">
                            <div>神秘種子封印中</div>
                            <div className="mt-0.5 text-[11px] font-semibold text-emerald-200/90">
                              累積達 {formatPoints(entry.minPoints)} 分解除封印
                            </div>
                          </div>
                        </article>
                      );
                    }

                    return (
                      <article
                        key={entry.stageNumber}
                        className="forest-codex-card forest-codex-silhouette relative flex flex-col overflow-hidden rounded-2xl border p-3 sm:p-3.5"
                      >
                        <div className="flex items-center justify-between gap-1 text-xs font-bold">
                          <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-slate-600">
                            第 {entry.displayNumber} 階
                          </span>
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Lock className="w-3 h-3" /> {formatPoints(entry.minPoints)} 分解鎖
                          </span>
                        </div>

                        <div className="forest-codex-stage-art mt-2" aria-label={`第 ${entry.stageNumber} 階未解鎖剪影`}>
                          <div
                            className="forest-codex-tree-img forest-codex-tree-silhouette"
                            style={{ backgroundImage: `url('${growthStageImageUrl(entry.index)}')` }}
                          />
                          <div className="forest-codex-question-badge" aria-hidden="true">?</div>
                        </div>

                        <h3 className="mt-2.5 text-center text-base sm:text-lg font-black tracking-widest text-slate-500">
                          ???
                        </h3>

                        <div className="mt-2 rounded-xl border border-dashed border-slate-300/80 bg-white/55 px-2.5 py-2 text-center text-xs font-bold text-slate-500">
                          {formatPoints(entry.minPoints)} 分解鎖 / ???
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </main>

        <p className="mx-auto mt-8 max-w-2xl text-center text-xs leading-5 text-slate-500">
          累積表現積分會持續成長，兌換獎勵不會讓已點亮的森林圖鑑熄滅！
        </p>
      </div>
    </div>
  );
}

function StudentRewardGuide({ cards: configuredCards, onBack }) {
  const cards = configuredCards ?? withCardImages(DRAW_CARD_DEFAULTS);

  return (
    <div className="forest-student-guide min-h-screen p-4 sm:p-6 text-slate-800">
      <div className="max-w-5xl mx-auto">
        <header className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 rounded-2xl border p-3 sm:grid-cols-[1fr_auto_1fr] sm:gap-4 sm:px-5">
          <button type="button" onClick={onBack} className="inline-flex w-fit items-center gap-1 whitespace-nowrap rounded-lg px-1 py-1.5 text-xs font-bold text-emerald-950 transition hover:bg-emerald-100 sm:px-2 sm:text-sm" title="返回學生查分">
            <ArrowLeft className="h-4 w-4 shrink-0" /> 返回查分
          </button>
          <div className="flex min-w-0 items-center justify-center gap-2 sm:gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-amber-100 text-lg sm:h-12 sm:w-12 sm:text-2xl" aria-hidden="true">🎁</div>
            <div className="min-w-0 text-center">
              <h1 className="text-lg font-black leading-tight text-emerald-950 sm:text-3xl">班級獎勵卡說明</h1>
              <p className="mt-1 text-xs leading-5 text-slate-600 sm:text-sm">查看本班提供的獎勵卡。</p>
            </div>
          </div>
        </header>

        {cards.length === 0 && <p className="mt-6 text-center text-slate-600">目前沒有開放的獎勵卡。</p>}
        <main className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {cards.map((card, index) => (
            <article key={index} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
              <img src={cardImageUrl(card)} alt={`${card.name} 圖案`} className="aspect-[4/5] w-full bg-slate-100 object-contain" loading="lazy" />
              <div className="p-3"><h2 className="break-words text-sm font-black text-slate-800">{card.name}</h2><p className="mt-1.5 break-words text-sm leading-5 text-slate-600">{card.desc || card.description || '請依老師說明使用此獎勵卡。'}</p></div>
            </article>
          ))}
        </main>

        <p className="mx-auto mt-7 max-w-2xl text-center text-xs leading-5 text-slate-500">獎勵卡使用時請依老師指示進行，並一起維護班級秩序與學習時間。</p>
      </div>
    </div>
  );
}

function PersonalRecords({ token, student, onOpen, selected }: {
  token: string; student: { name: string; studentNumber: string }; onOpen: () => void; selected: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<StudentRecordsTab>('points');
  const [records, setRecords] = useState<{ points: StudentPointEntry[]; draws: StudentDrawEntry[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    setRecords(null);
    setError('');
    requestStudentApi('records', {}, token).then(data => {
      if (!active) return;
      setRecords({
        points: data.points.map(({ time, ...entry }) => ({ ...entry, createdAt: time == null ? undefined : { seconds: time / 1000 } })),
        draws: data.draws.map(({ time, ...entry }) => ({ ...entry, createdAt: time == null ? undefined : { toMillis: () => time } }))
      });
    }).catch(failure => { if (active) setError(failure.message || '無法取得個人紀錄。'); });
    return () => { active = false; };
  }, [open, token]);
  return <>
    <button type="button" onClick={() => { onOpen(); setTab('points'); setOpen(true); }}
      className="reading-button" aria-pressed={selected}>個人紀錄</button>
    {open && <StudentRecordsView student={student} tab={tab} onTabChange={setTab} onClose={() => setOpen(false)}
      entries={records?.points ?? null} draws={records?.draws ?? null} error={error} drawError={Boolean(error)} />}
  </>;
}

function StudentHistoryModal({ student, classId, onRevertEntry, onClose }) {
  const [tab, setTab] = useState<StudentRecordsTab>('points');
  const showDraws = tab !== 'points';
  const [draws, setDraws] = useState<StudentDrawEntry[] | null>(null);
  const [drawError, setDrawError] = useState(false);
  const [entries, setEntries] = useState<StudentPointEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!student?.id || !classId) return undefined;
    const historyQuery = query(
      collection(db, 'artifacts', appId, 'public', 'data', 'point_history'),
      where('classId', '==', classId),
      where('studentId', '==', student.id)
    );
    const unsubscribe = onSnapshot(historyQuery, (snapshot) => {
      const rows = snapshot.docs
        .map(item => ({ ...item.data(), id: item.id } as StudentPointEntry))
        .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      setEntries(rows);
      setLoading(false);
    }, (snapshotError) => {
      console.error('讀取學生歷程失敗', snapshotError);
      setError('無法取得加扣分紀錄，請檢查網路或 Firestore 權限。');
      setLoading(false);
    });
    return () => unsubscribe();
  }, [classId, student?.id]);

  useEffect(() => {
    if (!showDraws || !classId || !student?.id) return;
    return onSnapshot(query(studentDraws(classId), where('studentId', '==', student.id)), snapshot => {
      setDraws(snapshot.docs
        .map(item => ({ ...item.data() as StudentDrawRecord, id: item.id, createdAt: item.data().createdAt }))
        .sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0)));
      setDrawError(false);
    }, snapshotError => {
      console.error('讀取學生抽獎卡紀錄失敗', snapshotError);
      setDrawError(true);
    });
  }, [classId, student?.id, showDraws]);

  return <StudentRecordsView student={student} tab={tab} onTabChange={setTab} onClose={onClose}
    entries={loading ? null : entries} error={error} draws={draws} drawError={drawError} onRevertEntry={onRevertEntry}
    actions={studentApiUrl && <IssueStudentCode classId={classId} studentId={student.id} getToken={() => auth.currentUser.getIdToken()} />} />;
}

type StudentRecordsTab = 'points' | 'cards' | 'collection';

// 資料由呼叫端依登入者權限提供。學生頁可沿用介面，且不提供撤銷操作。
function StudentRecordsView({
  student, tab, onTabChange, onClose, entries, error, draws, drawError, onRevertEntry, actions
}: {
  student: { name: string; studentNumber?: string | number };
  tab: StudentRecordsTab;
  onTabChange: (tab: StudentRecordsTab) => void;
  onClose: () => void;
  entries: StudentPointEntry[] | null;
  error: string;
  draws: StudentDrawEntry[] | null;
  drawError: boolean;
  onRevertEntry?: (entry: StudentPointEntry) => void;
  actions?: React.ReactNode;
}) {
  const formatTime = (timestamp) => timestamp?.seconds
    ? new Date(timestamp.seconds * 1000).toLocaleString('zh-TW', { hour12: false })
    : '剛剛';

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[85dvh] flex flex-col overflow-hidden animate-fade-in-up" role="dialog" aria-modal="true" aria-label={`${student.name} 的紀錄`}>
        <div className="bg-indigo-600 p-4 flex shrink-0 items-center justify-between">
          <div>
            <h3 className="text-white font-bold flex items-center gap-2"><History className="w-5 h-5" /> {student.name} 的紀錄</h3>
            <p className="text-indigo-100 text-xs mt-1">座號 {student.studentNumber || '未設定'}</p>
          </div>
          <button type="button" onClick={onClose} className="text-white/80 hover:text-white p-1" aria-label="關閉紀錄"><X className="w-5 h-5" /></button>
        </div>
        {actions}
        <div className="flex flex-wrap shrink-0 border-b border-slate-200 px-2 sm:px-4">
          {([['points', '加扣分紀錄'], ['cards', '獎卡紀錄'], ['collection', '獎卡圖鑑']] as const).map(([id, label]) => (
            <button type="button" key={id} aria-pressed={tab === id} onClick={() => onTabChange(id)}
              className={`border-b-2 px-2 py-2.5 text-sm font-bold sm:px-3 ${tab === id ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-600'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 overflow-y-auto p-4" hidden={tab !== 'points'}>
          {error ? (
            <p className="p-3 text-sm text-red-600 bg-red-50 rounded-lg">{error}</p>
          ) : !entries ? (
            <div className="py-10 text-center text-slate-400" role="status"><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />載入紀錄中...</div>
          ) : entries.length === 0 ? (
            <p className="py-10 text-center text-slate-400 text-sm">目前尚無可查詢的加扣分紀錄</p>
          ) : (
            <div className="space-y-2">
              {entries.map(entry => {
                const canRevert = Boolean(onRevertEntry) && !['小組加扣分', '小組結算', '全班連動', '閱讀共同集點獎勵', DRAW_HISTORY_TYPE].includes(entry.type);
                return (
                  <div key={entry.id} className="border border-slate-100 rounded-lg p-3 flex items-center gap-3">
                    <span className={`shrink-0 font-black text-lg ${entry.change >= 0 ? 'text-indigo-600' : 'text-red-500'}`}>
                      {entry.change > 0 ? `+${entry.change}` : entry.change}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-slate-700 truncate">{entry.reason || '未填寫原因'}</p>
                      <p className="text-xs text-slate-400 mt-1">{formatTime(entry.createdAt)}{entry.type ? ` · ${entry.type}` : ''}</p>
                    </div>
                    {canRevert && (
                      <button
                        type="button"
                        onClick={() => onRevertEntry(entry)}
                        className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-bold text-amber-800 hover:bg-amber-100 transition"
                        title="撤銷此筆紀錄並還原分數"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>撤銷</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {tab !== 'points' && (
          <div className="min-h-0 overflow-y-auto p-4">
            {drawError ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">無法載入抽卡紀錄，請稍後再試。</p>
              : !draws ? <p className="py-8 text-center text-sm text-slate-500" role="status">載入抽卡紀錄中…</p>
              : tab === 'cards' ? <StudentDrawHistory records={draws} />
              : <StudentRewardCollection records={draws} />}
          </div>
        )}
      </div>
    </div>
  );
}

function StudentDrawHistory({ records }: { records: StudentDrawEntry[] }) {
  if (records.length === 0) {
    return <p className="py-8 text-center text-sm text-slate-500">目前沒有獎卡紀錄。</p>;
  }
  return <div className="space-y-2">
    {records.map(({ id, card, cost, createdAt }) => (
        <article key={id} className="flex items-start gap-3 rounded-lg border border-slate-200 p-3">
          <img className="w-14 shrink-0 rounded border border-slate-100 bg-amber-50 object-contain"
            src={cardImageUrl(card)} alt="" loading="lazy" />
          <div className="min-w-0 flex-1">
            <h4 className="break-words font-bold text-slate-800">{card.name}</h4>
            {card.desc && <p className="whitespace-pre-wrap break-words text-sm text-slate-600">{card.desc}</p>}
            <p className="mt-1 text-xs text-slate-500">{createdAt
              ? new Date(createdAt.toMillis()).toLocaleString('zh-TW', { hour12: false })
              : '剛剛'} · 扣 {cost} 點</p>
          </div>
        </article>
      ))}
  </div>;
}

function StudentRewardCollection({ records }: { records: StudentDrawEntry[] }) {
  const latestCardId = records[0]?.card.id;
  const counts = new Map<string, number>();
  for (const { card } of records) {
    counts.set(card.id, (counts.get(card.id) ?? 0) + 1);
  }

  return <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-3" aria-label="17 張獎卡圖鑑">
    {CARD_IMAGE_OPTIONS.map(card => {
      const count = counts.get(card.id) ?? 0;
      const isLatest = card.id === latestCardId;
      return (
        <li key={card.id} className={`relative overflow-hidden rounded-lg border bg-slate-50 ${isLatest
          ? 'border-yellow-300 ring-2 ring-yellow-300 shadow-[0_0_12px_rgba(250,204,21,0.8)]'
          : 'border-slate-200'}`}>
          <img
            src={cardImageUrl({ imageFile: card.file })}
            alt={`${card.name}，${count ? `已抽到 ${count} 次` : '尚未抽到'}${isLatest ? '，最近一次抽到' : ''}`}
            className={`aspect-[4/5] w-full object-contain ${count === 0 ? 'grayscale' : ''}`}
            loading="lazy"
          />
          {count === 0 && <span aria-hidden="true" className="pointer-events-none absolute inset-0 bg-neutral-700/30" />}
          {count >= 2 && (
            <span aria-hidden="true" className="absolute right-1 top-1 z-10 rounded-full bg-slate-900 px-1.5 py-0.5 text-xs font-bold leading-tight text-white shadow">
              ×{count}
            </span>
          )}
        </li>
      );
    })}
  </ul>;
}

function StudentDrawModal({ student, session, onDraw, onActivity, onClose }: {
  student: any;
  session: StudentDrawSession;
  onDraw: (session: StudentDrawSession) => Promise<StudentDrawCard>;
  onActivity: () => void;
  onClose: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const savedCard = useRef<StudentDrawCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState('');
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(100);
  const handleDraw = useRef(onDraw);
  handleDraw.current = onDraw;
  const activity = useRef(onActivity);
  activity.current = onActivity;

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  const wideFit = Math.min(viewport.width / 1040, viewport.height / 720);
  const tallFit = Math.min(viewport.width / 480, viewport.height / 900);
  const tall = tallFit > wideFit;
  const frameWidth = tall ? 480 : 1040;
  const frameHeight = tall ? 900 : 720;
  // 手動縮放以符合視窗的比例為基準，換方向後仍保留相對倍率。
  const scale = (tall ? tallFit : wideFit) * zoom / 100;
  const scaledWidth = Math.floor(frameWidth * scale);
  const scaledHeight = Math.floor(frameHeight * scale);

  const post = (type: string, card: StudentDrawCard | null = null) =>
    frameRef.current?.contentWindow?.postMessage({ type, card }, window.location.origin);

  useEffect(() => {
    let active = true;
    getDocFromServer(doc(studentDraws(session.classId), session.id)).then(snapshot => {
      const saved = snapshot.data() as StudentDrawRecord | undefined;
      if (active && !pending.current && saved && saved.studentId === session.studentId &&
          saved.presetId === session.presetId && saved.cost === session.cost) {
        savedCard.current = saved.card;
        setFinished(true);
        post('student-draw-restore', saved.card);
      }
    }).catch(() => { /* The transaction will surface any error when the teacher starts a draw. */ });
    return () => { active = false; };
  }, [session]);

  useEffect(() => {
    const handleDrawRequest = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      if (event.data?.type === 'student-draw-activity') {
        activity.current();
        return;
      }
      if (event.data?.type !== 'student-draw-start' || pending.current || savedCard.current) return;
      pending.current = true;
      setBusy(true);
      setError('');
      try {
        const card = await handleDraw.current(session);
        savedCard.current = card;
        setFinished(true);
        post('student-draw-result', card);
      } catch (failure) {
        const code = (failure as { code?: string }).code;
        setError(code === 'permission-denied' ? '無法存取抽卡資料，請確認已套用新版 Firestore 規則。'
          : code ? '未能確認抽卡結果，請重試同一次抽卡。'
          : failure instanceof Error ? failure.message : '抽卡失敗，請重試。');
        post('student-draw-retry');
      } finally {
        pending.current = false;
        setBusy(false);
      }
    };
    window.addEventListener('message', handleDrawRequest);
    return () => window.removeEventListener('message', handleDrawRequest);
  }, [session]);

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 p-2 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="student-draw-title">
      <div className="flex h-full max-h-[54rem] w-full max-w-6xl flex-col overflow-hidden rounded-xl bg-white">
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-amber-950 sm:px-4">
          <div className="min-w-0 grow basis-40">
            <h3 className="truncate font-bold" id="student-draw-title">{student.studentNumber || '未編號'}　{student.name} · 兌點抽卡</h3>
            <p className="text-xs" role="status">{busy ? '正在儲存抽卡結果…' : finished
              ? `已扣 ${session.cost} 點，獎卡已記錄`
              : `轉動扭蛋需扣 ${session.cost} 點 · 目前可用 ${formatPoints(student.availablePoints)} 點`}</p>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <div role="group" aria-label="抽獎畫面縮放" className="flex items-center rounded-lg border border-amber-300 bg-white">
              <button type="button" aria-label="縮小抽獎畫面" disabled={zoom <= 60} onClick={() => setZoom(current => current - 20)}
                className="grid h-9 w-9 place-items-center rounded-l-lg hover:bg-amber-100 disabled:opacity-35">
                <Minus className="h-4 w-4" aria-hidden="true" />
              </button>
              <span aria-live="polite" className="w-10 text-center text-xs font-bold tabular-nums">{zoom}%</span>
              <button type="button" aria-label="放大抽獎畫面" disabled={zoom >= 180} onClick={() => setZoom(current => current + 20)}
                className="grid h-9 w-9 place-items-center rounded-r-lg hover:bg-amber-100 disabled:opacity-35">
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <button type="button" onClick={() => setZoom(100)} disabled={zoom === 100}
              className="h-9 whitespace-nowrap rounded-lg border border-amber-300 bg-white px-2.5 text-xs font-bold hover:bg-amber-100 disabled:bg-amber-100/65">
              符合視窗
            </button>
            <button autoFocus type="button" disabled={busy} onClick={() => { if (!pending.current) onClose(); }}
              className="h-9 whitespace-nowrap rounded-lg border border-amber-300 px-3 text-sm font-bold hover:bg-amber-100 disabled:opacity-40">
              {finished ? '返回班級' : '關閉'}
            </button>
          </div>
        </div>
        {error && <p role="alert" className="shrink-0 bg-red-50 px-4 py-2 text-sm text-red-800">{error}</p>}
        <div ref={viewportRef} className="min-h-0 flex-1 overflow-hidden bg-[#fff9e6]">
          <div className="h-full w-full overflow-auto">
            <div className="grid min-h-full min-w-full place-items-center" style={{ width: scaledWidth, height: scaledHeight }}>
              <div className="relative overflow-hidden" style={{ width: scaledWidth, height: scaledHeight }}>
                <iframe ref={frameRef} className="absolute left-0 top-0 block origin-top-left border-0" title="學生兌點扭蛋機"
                  style={{ width: frameWidth, height: frameHeight, transform: `scale(${scale})` }}
                  src={`${import.meta.env.BASE_URL}draw-card.html?mode=student-draw`}
                  onLoad={() => {
                    if (savedCard.current) post('student-draw-restore', savedCard.current);
                    else if (!pending.current) post('student-draw-ready');
                  }} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>, document.body
  );
}

// --- 共用加扣分面板與精簡學生卡 ---
function SharedScorePanel({ student, presets, onUpdatePoints, onOpenDraw, onClear, drawOnlyMode = false }) {
  const [customOpen, setCustomOpen] = useState(false);
  const [customPoints, setCustomPoints] = useState('');
  const [customReason, setCustomReason] = useState('');
  const [customMode, setCustomMode] = useState<'both' | 'available' | 'performance'>('both');
  const [updating, setUpdating] = useState(false);

  const currentAvailable = pointValue(student?.availablePoints ?? student?.points);

  const applyScore = async (points, reason, isRedemption = false, adjustMode: 'both' | 'available' | 'performance' = 'both') => {
    if (!student || updating) return;
    setUpdating(true);
    try {
      const success = await onUpdatePoints(student, points, reason, isRedemption, adjustMode);
      if (success) {
        setCustomOpen(false);
        onClear?.();
      }
    } finally { setUpdating(false); }
  };

  const submitCustom = async (event) => {
    event.preventDefault();
    const points = Number(customPoints);
    if (!Number.isFinite(points) || points === 0) return;
    const defaultReason = customMode === 'available'
      ? '僅調整可用分數'
      : customMode === 'performance'
        ? '僅調整累積分數'
        : '手動調整';
    await applyScore(points, customReason.trim() || defaultReason, false, customMode);
    setCustomPoints('');
    setCustomReason('');
    setCustomMode('both');
  };

  const redemptionPresets = presets.filter(preset => Boolean(preset.isRedemption));

  if (drawOnlyMode) {
    return (
      <section className="mb-3 rounded-2xl border border-amber-200 bg-amber-50/45 p-5 text-center" aria-label="學生抽獎兌換面板">
        <p className="text-sm font-bold text-slate-600">可兌換點數</p>
        <p className="mt-1 text-4xl font-black text-amber-800 tabular-nums">{formatPoints(currentAvailable)} <span className="text-lg font-bold">分</span></p>
        {redemptionPresets.length > 0 ? (
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            {redemptionPresets.map(preset => {
              const opensDraw = isDrawPreset(preset);
              const needed = Math.abs(Number(preset.value));
              const insufficient = Boolean(student) && currentAvailable < needed;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={!student || updating || insufficient}
                  onClick={() => opensDraw
                    ? onOpenDraw(student, preset)
                    : applyScore(-needed, `兌獎：${preset.label}`, true, 'available')}
                  title={insufficient ? `可兌換點數不足（目前 ${formatPoints(currentAvailable)} 分，需要 ${needed} 分）` : undefined}
                  className="min-w-[12rem] flex-1 max-w-xs rounded-xl border border-amber-400 bg-amber-500 px-5 py-4 text-amber-950 shadow-md transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="block text-xl font-black">{opensDraw ? `抽卡 −${needed}` : `兌獎 −${needed}`}</span>
                  <span className="mt-1 block text-sm font-bold">{preset.label}</span>
                  {insufficient && <span className="mt-1 block text-xs font-bold text-red-800">點數不足（需 {needed} 分）</span>}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="mt-4 text-sm font-bold text-slate-500">尚未設定抽獎或兌獎項目，請至「系統設定」新增。</p>
        )}
      </section>
    );
  }

  return (
    <section className="forest-shared-panel mb-5" aria-label="共用加扣分面板">
      <div className="forest-score-grid grid grid-cols-3 sm:grid-cols-9 gap-1.5">
        <div className="h-20 rounded-lg border border-indigo-200 bg-indigo-50 p-1.5 text-center flex flex-col items-center justify-center">
          <p className="text-[11px] text-indigo-500">共同加扣分</p>
          <p className="font-bold text-indigo-800 text-sm truncate w-full">{student ? `${student.studentNumber || '未編號'} ${student.name}` : '請先點選學生'}</p>
          {student && <p className="mt-0.5 text-[11px] font-bold text-indigo-700">可兌換 {formatPoints(currentAvailable)}／累積 {formatPoints(student.performanceTotal ?? performanceBasePointsFor(student))}</p>}
          {student && <button onClick={onClear} className="mt-1 text-[11px] text-indigo-600 hover:text-indigo-900 hover:underline">取消選取</button>}
        </div>
        {presets.map(preset => {
          const isRedeem = Boolean(preset.isRedemption);
          const opensDraw = isDrawPreset(preset);
          const needed = Math.abs(Number(preset.value));
          const insufficient = Boolean(student) && isRedeem && currentAvailable < needed;
          return (
            <button
              key={preset.id}
              disabled={!student || updating || insufficient}
              onClick={() => opensDraw
                ? onOpenDraw(student, preset)
                : applyScore(isRedeem ? -needed : preset.value, isRedeem ? `兌獎：${preset.label}` : preset.label, isRedeem, isRedeem ? 'available' : 'both')}
              title={insufficient ? `可兌換點數不足（目前 ${formatPoints(currentAvailable)} 分，需要 ${needed} 分）` : undefined}
              className={`h-20 rounded-lg border px-1 text-center text-sm font-bold transition disabled:opacity-40 disabled:cursor-not-allowed ${isRedeem ? 'border-amber-200 text-amber-800 bg-amber-50 hover:bg-amber-100' : preset.value > 0 ? 'border-blue-200 text-blue-700 bg-blue-50 hover:bg-blue-100' : 'border-pink-200 text-pink-700 bg-pink-50 hover:bg-pink-100'}`}
            >
              <span className="block text-base leading-none">{opensDraw ? `抽卡 −${needed}` : isRedeem ? `兌 −${needed}` : preset.value > 0 ? `+${preset.value}` : preset.value}</span>
              <span className="block mt-1 truncate">{preset.label}</span>
              {insufficient && <span className="block text-[10px] font-bold text-red-600 mt-0.5">點數不足</span>}
            </button>
          );
        })}
        <button disabled={!student || updating} onClick={() => setCustomOpen(true)} className="h-20 rounded-lg border border-dashed border-slate-300 text-slate-600 text-sm font-bold hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"><Edit3 className="w-4 h-4 inline mr-1" />自訂</button>
      </div>
      {customOpen && student && (
        <form onSubmit={submitCustom} className="mt-3 space-y-2.5 border-t pt-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-bold text-slate-600 mr-1">調整範圍：</span>
            {[
              { id: 'both', label: '可用 + 累積（正常加扣分）' },
              { id: 'available', label: '僅調整可用分數（不動累積）' },
              { id: 'performance', label: '僅調整累積分數（不動可用）' },
            ].map(option => (
              <button
                key={option.id}
                type="button"
                onClick={() => setCustomMode(option.id as 'both' | 'available' | 'performance')}
                className={`rounded-lg border px-2.5 py-1 font-bold transition ${
                  customMode === option.id
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input autoFocus required type="number" value={customPoints} onChange={event => setCustomPoints(event.target.value)} placeholder="分數，例如 5 或 -3" className="px-3 py-2 border rounded-lg sm:w-44" />
            <input value={customReason} onChange={event => setCustomReason(event.target.value)} placeholder="原因（選填）" className="px-3 py-2 border rounded-lg flex-1" />
            <button disabled={updating} className="px-4 py-2 bg-indigo-600 text-white font-bold rounded-lg disabled:opacity-50">確認</button>
            <button type="button" onClick={() => setCustomOpen(false)} className="px-3 py-2 text-slate-600">取消</button>
          </div>
        </form>
      )}
    </section>
  );
}

function SharedScoreModal({ student, presets, onUpdatePoints, onOpenDraw, onClose, drawOnlyMode = false }) {
  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={`${student.name} 的${drawOnlyMode ? '抽獎兌換' : '加扣分'}`}>
      <div className="forest-score-modal w-full max-w-3xl overflow-hidden rounded-2xl bg-[#fffef9] shadow-2xl animate-fade-in-up">
        <div className="forest-score-modal-titlebar flex items-center justify-between px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs font-bold tracking-[.14em] text-white/70">{drawOnlyMode ? '學生抽獎兌換模式' : '學生積分操作'}</p>
            <h3 className="truncate text-lg font-bold text-white">{student.studentNumber || '未編號'}　{student.name}</h3>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 text-white/85 hover:bg-white/15 hover:text-white" aria-label="關閉加扣分視窗"><X className="h-5 w-5" /></button>
        </div>
        <div className="p-4 sm:p-5">
          <SharedScorePanel student={student} presets={presets} drawOnlyMode={drawOnlyMode} onUpdatePoints={onUpdatePoints} onOpenDraw={onOpenDraw} onClear={onClose} />
          <p className="mt-1 text-center text-xs text-slate-500">{drawOnlyMode ? '目前已開啟抽獎模式（頂欄禮物盒可切回一般模式），加扣分按鈕已隱藏。' : '加扣分項目可在「系統設定」中調整；套用後會立即同步積分與紀錄。'}</p>
        </div>
      </div>
    </div>, document.body
  );
}

type CompactStudentCardProps = {
  student: any;
  selected: boolean;
  onSelect: (student: any) => void;
  onShowHistory: (student: any) => void;
  fontScale: number;
  growthThresholds: number[];
};

const CompactStudentCard = React.memo(function CompactStudentCard({ student, selected, onSelect, onShowHistory, fontScale, growthThresholds }: CompactStudentCardProps) {
  const { style } = useContext(WebsiteStyleContext);
  const growthStageLabel = stageLabels[style];
  const availableScore = student.availablePoints ?? student.totalPoints ?? student.points;
  const performanceScore = student.performanceTotal ?? performanceBasePointsFor(student);
  const growthStage = growthStageFor(performanceScore, growthThresholds);
  const activate = () => onSelect(student);
  return <div role="button" tabIndex={0} onClick={activate} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); activate(); } }} className={`forest-student-card min-h-24 rounded-xl border p-2 cursor-pointer transition shadow-sm ${selected ? 'border-indigo-500 ring-2 ring-indigo-200 bg-indigo-50' : 'border-slate-200 bg-white hover:border-indigo-300 hover:shadow-md'}`} style={illustratedCardStyle(style, growthStage, availableScore, performanceScore, fontScale)} title="點選後開啟加扣分視窗">
    <span className="forest-student-seat" style={{ fontSize: `${0.75 * fontScale}rem` }}>{student.studentNumber || '#'}</span>
    <button type="button" onClick={event => { event.stopPropagation(); onShowHistory(student); }} className={`forest-student-name truncate hover:underline focus:outline-none ${isThreeCharacterName(student.name) ? 'forest-name-three' : ''}`} style={{ fontSize: `clamp(${1.12 * fontScale}rem, ${16.8 * fontScale}cqi, ${1.44 * fontScale}rem)` }} title="查看加扣分與抽獎卡紀錄">{student.name}</button>
    {style !== 'forest' && typeof student.nickname === 'string' && <div className="ocean-student-nickname">{student.nickname.trim()}</div>}
    <div className={`forest-student-score ${availableScore < 0 ? 'forest-student-score-negative' : ''}`} style={{ fontSize: `clamp(${0.92 * fontScale}rem, ${13.2 * fontScale}cqi, ${1.12 * fontScale}rem)` }} title={`可用 ${formatStudentCardPoints(availableScore)} / 累積 ${formatStudentCardPoints(performanceScore)}`}>
      <span className="forest-score-available" aria-label={`可用 ${formatStudentCardPoints(availableScore)}`}>{formatStudentCardPoints(availableScore)}</span>
      <span className="forest-score-divider" aria-hidden="true">/</span>
      <span className="forest-score-performance" aria-label={`累積 ${formatStudentCardPoints(performanceScore)}`}>{formatStudentCardPoints(performanceScore)}</span>
    </div>
    <div className={`forest-growth-plant forest-growth-stage-${growthStage}`} aria-label={`成長階段：${growthStageLabel[growthStage]}`} title={`成長階段：${growthStageLabel[growthStage]}`}><span className="forest-growth-soil" /><span className="forest-growth-stem" /><span className="forest-growth-leaf forest-growth-leaf-left" /><span className="forest-growth-leaf forest-growth-leaf-right" /><span className="forest-growth-canopy" /></div>
  </div>;
});

// --- 舊版學生個人點數操作卡片（保留元件供相容，不再於主列表呈現） ---
type StudentCardProps = {
  student: any;
  onUpdatePoints: (student: any, change: number, reason?: string, isRedemption?: boolean) => Promise<boolean>;
  onDelete: (studentId: string, studentName: string) => void;
  onShowHistory: (student: any) => void;
  presets: any[];
};

const StudentCard = React.memo(function StudentCard({ student, onUpdatePoints, onDelete, onShowHistory, presets }: StudentCardProps) {
  const [isUpdating, setIsUpdating] = useState(false);
  const [showCustom, setShowCustom] = useState(false);
  const [customPoints, setCustomPoints] = useState('');
  const [customReason, setCustomReason] = useState('');

  const handlePointChange = async (amount: number, reason = '', isRedemption = false) => {
    setIsUpdating(true);
    let finalReason = reason;
    if (!finalReason) {
      if (amount === 1) finalReason = "優良表現";
      else if (amount === -1) finalReason = "常規違規";
      else finalReason = "手動調整";
    }
    try {
      return await onUpdatePoints(student, amount, finalReason, isRedemption);
    } finally {
      setIsUpdating(false);
    }
  };

  const handleCustomSubmit = async (e) => {
    e.preventDefault();
    const p = parseInt(customPoints);
    if (isNaN(p) || p === 0) return;
    const success = await handlePointChange(p, customReason.trim() || '手動調整');
    if (success) {
      setShowCustom(false);
      setCustomPoints('');
      setCustomReason('');
    }
  };

  const score = student.availablePoints ?? student.totalPoints ?? student.points;
  const scoreColor = score >= 0
    ? (score > 10 ? "text-indigo-600" : "text-slate-800")
    : "text-red-500";

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden flex flex-col h-80 relative group hover:shadow-md transition-shadow">
      
      {/* 左上角刪除按鈕 (滑鼠移入顯示) */}
      <button 
        onClick={() => onDelete(student.id, student.name)}
        className="absolute top-2 left-2 text-slate-300 hover:text-red-500 opacity-0 group-hover:opacity-100 transition p-1 z-10 bg-white/70 rounded-full"
        title="刪除學生"
      >
        <Trash2 className="w-4 h-4" />
      </button>

      {/* 右上角手動輸入按鈕 */}
      <button
        onClick={() => setShowCustom(true)}
        className="absolute top-2 right-2 text-slate-400 hover:text-indigo-600 p-1.5 z-10 bg-white/70 rounded-full transition"
        title="直接輸入加減分數"
      >
        <Edit3 className="w-4 h-4" />
      </button>

      {/* 上方 1/3：座號、姓名、最後紀錄與總分 */}
      <div className="h-1/3 bg-slate-50 border-b border-slate-100 px-4 py-2 flex items-center justify-between relative">
        <div className="flex items-center gap-3 ml-5">
          <div className="w-10 h-10 md:w-11 md:h-11 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-600 font-bold text-base shadow-sm flex-shrink-0">
            {student.studentNumber || "#"}
          </div>
          <div className="overflow-hidden">
            <button
              type="button"
              onClick={() => onShowHistory(student)}
              className="font-bold text-slate-800 text-base md:text-lg truncate max-w-[90px] text-left hover:text-indigo-600 hover:underline focus:outline-none focus:ring-2 focus:ring-indigo-300 rounded"
              title="查看加扣分紀錄"
            >
              {student.name}
            </button>
            <p className="text-xs text-slate-400 flex items-center gap-1 truncate max-w-[90px]">
              <History className="w-3 h-3 flex-shrink-0" /> {student.lastReason || '無紀錄'}
            </p>
          </div>
        </div>
        <div className={`text-3xl md:text-4xl font-black ${scoreColor} mr-7`}>
          {formatPoints(score)}
        </div>
      </div>

      {/* 下方 2/3：快速加扣分按鈕網格 */}
      <div className="h-2/3 p-3 bg-white overflow-y-auto custom-scrollbar">
        <div className="grid grid-cols-2 gap-2 content-start">
          {/* 預設與自訂獎勵項目按鈕，皆可在「獎勵項目設定」調整。 */}
          {presets.map(p => (
            <button
              key={p.id}
              onClick={() => handlePointChange(p.value, p.isRedemption ? `兌獎：${p.label}` : p.label, Boolean(p.isRedemption))}
              disabled={isUpdating}
              className={`flex items-stretch h-12 rounded-lg border overflow-hidden shadow-sm hover:shadow-md transition active:scale-95 group/btn
                ${p.isRedemption ? 'border-amber-200' : p.value > 0 ? 'border-blue-100' : 'border-pink-100'}`}
            >
              <div className={`w-1/3 flex items-center justify-center font-bold text-lg border-r transition
                ${p.isRedemption ? 'bg-amber-50 text-amber-700 border-amber-200 group-hover/btn:bg-amber-100' : p.value > 0
                  ? 'bg-blue-50 text-blue-600 border-blue-100 group-hover/btn:bg-blue-100' 
                  : 'bg-pink-50 text-pink-600 border-pink-100 group-hover/btn:bg-pink-100'}`}>
                {p.isRedemption ? `兌 −${Math.abs(p.value)}` : p.value > 0 ? `+${p.value}` : p.value}
              </div>
              <div className={`w-2/3 flex items-center justify-center bg-white text-sm font-medium px-1 text-center leading-tight
                ${p.isRedemption ? 'text-amber-800' : p.value > 0 ? 'text-blue-700' : 'text-pink-700'}`}>
                {p.label}
              </div>
            </button>
          ))}

          {/* 直接輸入加減分按鈕 (不需先建立項目) */}
          <button 
            onClick={() => setShowCustom(true)}
            className="flex items-center justify-center h-11 rounded-lg border border-slate-300 border-dashed bg-slate-50 text-slate-500 font-medium text-sm hover:bg-slate-100 hover:text-indigo-600 transition active:scale-95 col-span-2"
          >
            <Edit3 className="w-4 h-4 mr-1.5" /> 自訂加扣分
          </button>
        </div>
      </div>
      
      {/* 直接輸入加減分的覆蓋層 */}
      {showCustom && (
        <div className="absolute inset-0 bg-white/95 z-20 flex flex-col p-4 animate-fade-in">
          <div className="flex justify-between items-center mb-3">
            <span className="text-sm font-bold text-slate-700 flex items-center gap-1.5">
              <Edit3 className="w-4 h-4 text-indigo-600" /> 直接調整分數 ({student.name})
            </span>
            <button onClick={() => setShowCustom(false)} className="text-slate-400 hover:text-slate-600">
              <X className="w-5 h-5" />
            </button>
          </div>
          <form onSubmit={handleCustomSubmit} className="flex flex-col gap-3 flex-1 justify-center">
            <div>
              <label className="text-xs font-medium text-slate-500 mb-1 block">加減分數 (正數加分、負數扣分)</label>
              <input
                type="number"
                required
                value={customPoints}
                onChange={(e) => setCustomPoints(e.target.value)}
                className="w-full px-3 py-2 border rounded-lg text-base font-bold font-mono focus:ring-2 focus:ring-indigo-500 outline-none"
                placeholder="例如：5 或 -3"
                autoFocus
              />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-500 mb-1 block">理由 (選填)</label>
              <input
                type="text"
                value={customReason}
                onChange={(e) => setCustomReason(e.target.value)}
                className="w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                placeholder="預設為「手動調整」"
              />
            </div>
            <button type="submit" className="w-full bg-indigo-600 text-white text-sm font-bold py-2.5 rounded-lg hover:bg-indigo-700 shadow-md mt-1">
              確認送出
            </button>
          </form>
        </div>
      )}
    </div>
  );
});
