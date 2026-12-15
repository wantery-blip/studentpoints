import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createClassroomServer } from './classroom.mjs';
import { firebaseStore } from './firebase-store.mjs';

const { GOOGLE_CLOUD_PROJECT, CLASSROOM_CLASS_ID, CLASSROOM_PORT = '8790' } = process.env;
if (!GOOGLE_CLOUD_PROJECT || !/^[A-Za-z0-9_-]{1,128}$/.test(CLASSROOM_CLASS_ID || '')) {
  throw new Error('Set GOOGLE_CLOUD_PROJECT and CLASSROOM_CLASS_ID.');
}
const app = initializeApp({ projectId: GOOGLE_CLOUD_PROJECT, credential: applicationDefault() });
const store = firebaseStore(getFirestore(app), process.env.STUDENT_DATA_NAMESPACE || 'default-app-id');
createClassroomServer(() => store.standings(CLASSROOM_CLASS_ID)).listen(Number(CLASSROOM_PORT), '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${CLASSROOM_PORT}/`);
});
