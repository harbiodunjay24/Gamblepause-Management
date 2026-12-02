import { getAdminAuthInstance, getAdminFirestoreInstance } from '../_utils/firebaseAdmin';
import { verifyCallerAccess } from '../_utils/verifyAuth';
import { applyApiHeaders } from '../_utils/cors';

export default async function handler(req: any, res: any) {
  if (applyApiHeaders(req, res, 'POST, OPTIONS')) {
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Missing Bearer token' });
  }

  const idToken = authHeader.replace('Bearer ', '').trim();
  let callerUid = '';
  let isSuperAdmin = false;

  try {
    const caller = await verifyCallerAccess(idToken, getAdminAuthInstance(), getAdminFirestoreInstance());
    callerUid = caller.uid;
    isSuperAdmin = caller.isSuperAdmin;
  } catch (err: any) {
    return res.status(401).json({ success: false, error: 'Invalid or expired authentication token' });
  }

  if (!isSuperAdmin) {
    return res.status(403).json({ success: false, error: 'Forbidden: Active Super Admin privileges required' });
  }

  const { authUid, active } = req.body || {};
  if (!authUid || typeof authUid !== 'string') {
    return res.status(400).json({ success: false, error: 'Missing authUid parameter' });
  }

  if (authUid === callerUid && active === false) {
    return res.status(400).json({ success: false, error: 'Cannot deactivate your own active Super Admin account' });
  }

  const hasAdminCreds = Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT ||
      (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  );
  if (!hasAdminCreds) {
    return res.status(200).json({
      success: true,
      authUpdated: false,
      message: 'Firebase Admin service account not configured in environment; Firestore deactivation applied.',
    });
  }

  try {
    const adminAuth = getAdminAuthInstance();
    await adminAuth.updateUser(authUid, { disabled: active === false });
    return res.status(200).json({
      success: true,
      authUpdated: true,
      disabled: active === false,
    });
  } catch (err: any) {
    if (err?.code === 'auth/user-not-found') {
      return res.status(200).json({
        success: true,
        authUpdated: false,
        message: 'Auth account not found for UID.',
      });
    }
    return res.status(500).json({
      success: false,
      authUpdated: false,
      error: `Firebase Admin updateUser failed: ${err?.message || err}`,
    });
  }
}
