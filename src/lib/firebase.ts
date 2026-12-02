import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { getAuth, Auth } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDocFromServer,
  Firestore,
} from 'firebase/firestore';
import { perfMonitor } from '../utils/perfMonitor';

// Authoritative Firebase Web App configuration for gamblepause-africa
const getEnv = (key: string): string => {
  try {
    if (typeof import.meta !== 'undefined' && (import.meta as any)?.env?.[key]) {
      return (import.meta as any).env[key];
    }
  } catch {}
  try {
    if (typeof process !== 'undefined' && process?.env?.[key]) {
      return process.env[key] as string;
    }
  } catch {}
  return '';
};

const firebaseConfig = {
  apiKey: getEnv('VITE_FIREBASE_API_KEY') || 'AIzaSyC8z5JT7n7TeVJFKBEn2AIw4Ef8D4WfAUI',
  authDomain: getEnv('VITE_FIREBASE_AUTH_DOMAIN') || 'gamblepause-africa.firebaseapp.com',
  projectId: getEnv('VITE_FIREBASE_PROJECT_ID') || 'gamblepause-africa',
  storageBucket: getEnv('VITE_FIREBASE_STORAGE_BUCKET') || 'gamblepause-africa.firebasestorage.app',
  messagingSenderId: getEnv('VITE_FIREBASE_MESSAGING_SENDER_ID') || '902783570630',
  appId: getEnv('VITE_FIREBASE_APP_ID') || '1:902783570630:web:40a74e10a8dacf20947dc7',
};

// Authoritative production flag: gamblepause-africa is always configured
export const isFirebaseConfigured = true;

perfMonitor.start('firebaseInit');

// Initialize Firebase App, Auth, and Cloud Firestore with IndexedDB persistence
const isNewApp = getApps().length === 0;
const app: FirebaseApp = isNewApp ? initializeApp(firebaseConfig) : getApp();
const auth: Auth = getAuth(app);

let db: Firestore;
try {
  if (typeof window !== 'undefined' && isNewApp) {
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    });
  } else {
    db = getFirestore(app);
  }
} catch {
  // Fallback if Firestore was already initialized in this module context
  db = getFirestore(app);
}

perfMonitor.end('firebaseInit', { projectId: firebaseConfig.projectId });

// Non-blocking boot connectivity check per Firebase integration guidelines
let connectionChecked = false;
export async function verifyFirestoreConnection(): Promise<boolean> {
  if (connectionChecked) return true;
  connectionChecked = true;
  try {
    await getDocFromServer(doc(db, 'settings', 'app'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('[Firebase] Client appears offline during initial server connectivity check.');
    }
    return false;
  }
}

if (typeof window !== 'undefined') {
  // Run non-blocking connectivity probe after microtask yield so initial paint is never delayed
  queueMicrotask(() => {
    verifyFirestoreConnection().catch(() => {});
  });
}

export { app, auth, db, firebaseConfig };
