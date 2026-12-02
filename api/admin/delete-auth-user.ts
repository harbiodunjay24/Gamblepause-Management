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

  // 1. Verify caller is an authorized Super Admin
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
    console.warn('[Delete Auth User API] Token verification failed:', err?.message || err);
    return res.status(401).json({ success: false, error: 'Invalid or expired authentication token' });
  }

  if (!isSuperAdmin) {
    return res.status(403).json({ success: false, error: 'Forbidden: Active Super Admin privileges required' });
  }

  const { authUid } = req.body || {};
  if (!authUid || typeof authUid !== 'string') {
    return res.status(400).json({ success: false, error: 'Missing authUid parameter' });
  }

  // Prevent a Super Admin from accidentally deleting themselves
  if (authUid === callerUid) {
    return res.status(400).json({ success: false, error: 'Cannot delete your own active Super Admin account' });
  }

  try {
    const adminAuth = getAdminAuthInstance();
    await adminAuth.deleteUser(authUid);
    console.log(`[Delete Auth User API] Successfully deleted Firebase Auth account: ${authUid}`);
    return res.status(200).json({
      success: true,
      authDeleted: true,
      message: `Firebase Authentication account ${authUid} was permanently deleted.`,
    });
  } catch (err: any) {
    console.warn(`[Delete Auth User API] deleteUser(${authUid}) failed:`, err?.message || err);
    if (err?.code === 'auth/user-not-found') {
      return res.status(200).json({
        success: true,
        authDeleted: true,
        message: 'Account did not exist in Firebase Auth or was already deleted.',
      });
    }
    return res.status(500).json({
      success: false,
      authDeleted: false,
      error: `Firebase Admin deleteUser failed: ${err?.message || err}`,
    });
  }
}
