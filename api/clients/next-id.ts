import { getAdminAuthInstance, getAdminFirestoreInstance } from '../_utils/firebaseAdmin';
import { applyApiHeaders } from '../_utils/cors';

const BASELINE_FLOOR = 3000;

function hasAdminCredentials(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT ||
      (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  );
}

export default async function handler(req: any, res: any) {
  if (applyApiHeaders(req, res, 'POST, OPTIONS')) {
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST', 'OPTIONS']);
    return res.status(405).json({
      success: false,
      code: 'METHOD_NOT_ALLOWED',
      error: `Method ${req.method} Not Allowed. Use POST.`,
    });
  }

  // Require an authenticated Firebase ID token so unauthenticated callers cannot exhaust client sequence IDs
  const authHeader = req.headers?.authorization || '';
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      code: 'UNAUTHORIZED',
      error: 'Authentication required: provide a valid Firebase ID token in Authorization header.',
    });
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return res.status(401).json({
      success: false,
      code: 'UNAUTHORIZED',
      error: 'Empty Firebase ID token.',
    });
  }

  if (!hasAdminCredentials()) {
    // Admin SDK service account not configured in serverless env: signal client to use Firestore-backed collision-safe allocation
    return res.status(200).json({
      success: true,
      allocated: false,
      fallbackRequired: true,
      baselineFloor: BASELINE_FLOOR,
    });
  }

  try {
    const adminAuth = getAdminAuthInstance();
    await adminAuth.verifyIdToken(idToken);
  } catch (authErr: any) {
    return res.status(401).json({
      success: false,
      code: 'INVALID_TOKEN',
      error: `Invalid or expired Firebase ID token: ${authErr?.message || 'Verification failed'}`,
    });
  }

  const db = getAdminFirestoreInstance();
  if (!db) {
    return res.status(200).json({
      success: true,
      allocated: false,
      fallbackRequired: true,
      baselineFloor: BASELINE_FLOOR,
    });
  }

  try {
    const counterRef = db.collection('settings').doc('counters');
    const existingCounter = await counterRef.get();

    // Seed counter floor safely above any existing GP-XXXX record if counter does not yet exist or is stale
    let scannedMax = BASELINE_FLOOR;
    if (!existingCounter.exists || typeof existingCounter.data()?.clientSeq !== 'number') {
      const clientsSnap = await db.collection('clients').select('id').get();
      clientsSnap.forEach((docSnap) => {
        const idStr = (docSnap.data()?.id || docSnap.id || '').toString();
        const match = idStr.match(/^GP-(\d+)$/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > scannedMax) {
            scannedMax = num;
          }
        }
      });
    }

    const allocatedNum = await db.runTransaction(async (tx) => {
      const snap = await tx.get(counterRef);
      const currentSeq =
        snap.exists && typeof snap.data()?.clientSeq === 'number'
          ? snap.data()!.clientSeq
          : BASELINE_FLOOR;
      const base = Math.max(currentSeq, scannedMax, BASELINE_FLOOR);
      const nextNum = base + 1;

      tx.set(
        counterRef,
        {
          clientSeq: nextNum,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );

      return nextNum;
    });

    const nextId = `GP-${String(allocatedNum).padStart(4, '0')}`;
    return res.status(200).json({
      success: true,
      allocated: true,
      nextId,
      nextNum: allocatedNum,
    });
  } catch (err: any) {
    console.warn('[next-id] Atomic counter allocation notice:', err?.message || err);
    return res.status(200).json({
      success: true,
      allocated: false,
      fallbackRequired: true,
      baselineFloor: BASELINE_FLOOR,
      error: err?.message || 'Counter unavailable',
    });
  }
}
