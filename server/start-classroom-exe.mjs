import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getAsset } from 'node:sea';
import { GoogleAuth } from 'google-auth-library';
import { createClassroomServer } from './classroom.mjs';
import { classStandings } from './student-access.mjs';

const project = 'studentpoints-4e8be';
const classCode = 'TB301';
const port = 8790;
const externalCredential = join(dirname(process.execPath), 'firestore-reader.json');
const auth = new GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/datastore'],
  ...(existsSync(externalCredential) ? { keyFilename: externalCredential } : {})
});
const database = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)`;
const classData = `${database}/documents/artifacts/default-app-id/public/data`;

function readFields(document) {
  return Object.fromEntries(Object.entries(document.fields ?? {}).map(([name, field]) => [
    name, field.stringValue ?? field.booleanValue ?? (field.integerValue !== undefined
      ? Number(field.integerValue) : field.doubleValue ?? null)
  ]));
}

async function firestore(path, body) {
  const { data } = await auth.request({
    url: path, method: body ? 'POST' : 'GET', data: body, timeout: 15000
  });
  return data;
}

async function standings() {
  try {
    const index = readFields(await firestore(`${classData}/class_codes/${classCode}`));
    if (!/^[\w-]{1,128}$/.test(index.classId ?? '')) throw new Error('Invalid class ID');
    const room = readFields(await firestore(`${classData}/classes/${index.classId}`));
    if (room.classCode !== classCode) throw new Error('Invalid class code');
    const query = async collectionId => {
      const rows = await firestore(`${classData}:runQuery`, {
        structuredQuery: {
          from: [{ collectionId }],
          where: { fieldFilter: { field: { fieldPath: 'classId' }, op: 'EQUAL',
            value: { stringValue: index.classId } } }
        }
      });
      return rows.filter(row => row.document).map(row => readFields(row.document));
    };
    const [students, groups] = await Promise.all([query('student_points'), query('group_points')]);
    return classStandings(room, students, groups);
  } catch (error) {
    console.error(`無法讀取 ${classCode}。請確認電腦已連網，並已設定有 Firestore 讀取權限的外部憑證。`,
      error.response?.status ?? error.code ?? '');
    throw error;
  }
}

const server = createClassroomServer(standings, () => getAsset('classroom.html', 'utf8'));
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? '8790 已被使用。若排行榜已開啟，請使用原本的視窗。' : error.code);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${port}/`;
  console.log(`${classCode} 查分已啟動。請保持這個視窗開啟。\n${url}`);
  if (!process.argv.includes('--no-browser')) {
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', windowsHide: true });
    browser.on('error', () => console.error(`請在瀏覽器開啟 ${url}`));
  }
});
