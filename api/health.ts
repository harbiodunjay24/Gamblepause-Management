import { getAdminFirestoreInstance } from './_utils/firebaseAdmin';
import { applyApiHeaders, BACKEND_DEPLOYMENT_ID } from './_utils/cors';

export default async function handler(req: any, res: any) {
  if (applyApiHeaders(req, res, 'GET, OPTIONS')) {
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'GET') {
    return res.status(405).json({ status: 'error', success: false, error: 'Method not allowed' });
  }

  const firebaseAdminConfigured = Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT ||
      (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  );
  const smtpConfigured = Boolean(process.env.SMTP_USER && process.env.SMTP_PASSWORD);
  const projectId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || 'gamblepause-africa';
  const databaseId =
    process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || '(default)';

  let adminFirestoreConnected = false;
  let firestoreLatencyMs: number | null = null;
  let firestoreError: string | null = null;

  if (firebaseAdminConfigured) {
    const adminDb = getAdminFirestoreInstance();
    if (adminDb) {
      const start = Date.now();
      try {
        await Promise.race([
          adminDb.collection('settings').doc('app').get(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Health Firestore probe timed out')), 3000)),
        ]);
        adminFirestoreConnected = true;
        firestoreLatencyMs = Date.now() - start;
      } catch (err: any) {
        firestoreError = err?.message || 'Firestore probe failed';
        firestoreLatencyMs = Date.now() - start;
      }
    }
  }

  const memUsage = typeof process !== 'undefined' && process.memoryUsage ? process.memoryUsage() : null;

  return res.status(200).json({
    status: 'ok',
    success: true,
    service: 'gamblepause-client-management',
    backendDeploymentId: BACKEND_DEPLOYMENT_ID,
    projectId,
    databaseId,
    timestamp: new Date().toISOString(),
    runtime: process.env.VERCEL ? 'serverless' : 'express-node',
    uptimeSec: typeof process !== 'undefined' && process.uptime ? Math.round(process.uptime()) : null,
    memoryMb: memUsage ? Math.round((memUsage.rss / (1024 * 1024)) * 10) / 10 : null,
    capabilities: {
      firebaseAdminConfigured,
      adminFirestoreConnected,
      firestoreLatencyMs,
      firestoreError,
      smtpConfigured,
      termiiConfigured: Boolean(process.env.TERMII_API_KEY),
    },
  });
}
