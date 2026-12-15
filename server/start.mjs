import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { firebaseStore } from './firebase-store.mjs';
import { createLookupServer } from './http.mjs';
import { studentApi } from './student-api.mjs';
import { createStudentLookup, studentSessions } from './student-access.mjs';

const { GOOGLE_CLOUD_PROJECT, STUDENT_SESSION_SECRET, STUDENT_WEB_ORIGINS = '', PORT = '8787' } = process.env;
if (!GOOGLE_CLOUD_PROJECT) throw new Error('Set GOOGLE_CLOUD_PROJECT.');
const app = initializeApp({ projectId: GOOGLE_CLOUD_PROJECT, credential: applicationDefault() });
const store = firebaseStore(getFirestore(app), process.env.STUDENT_DATA_NAMESPACE || 'default-app-id');
const lookup = createStudentLookup({ store, sessions: studentSessions(STUDENT_SESSION_SECRET) });
const api = studentApi({ store, lookup, verifyTeacherToken: async token => (await getAuth(app).verifyIdToken(token, true)).uid });
const allowedOrigins = new Set(STUDENT_WEB_ORIGINS.split(',').map(origin => origin.trim()).filter(Boolean));
createLookupServer({ api, allowedOrigins }).listen(Number(PORT), process.env.STUDENT_API_HOST || '127.0.0.1');
