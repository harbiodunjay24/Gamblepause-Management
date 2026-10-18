import { getAdminAuthInstance, getAdminFirestoreInstance } from '../_utils/firebaseAdmin';
import { FieldValue } from 'firebase-admin/firestore';

const SUPER_ADMIN_EMAILS = [
  'ayodejiharbiodun24@gmail.com',
  'ladipo.abiose@gamblepause.org',
  'stevobenjo@gmail.com',
];

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  // 1. Authorization check
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Missing Bearer token' });
  }

  const idToken = authHeader.replace('Bearer ', '').trim();
  let callerEmail = '';
  let callerUid = '';
  let isSuperAdmin = false;

  try {
    const adminAuth = getAdminAuthInstance();
    const decodedToken = await adminAuth.verifyIdToken(idToken);
    callerEmail = (decodedToken.email || '').toLowerCase().trim();
    callerUid = decodedToken.uid;

    if (SUPER_ADMIN_EMAILS.includes(callerEmail) || decodedToken.role === 'Super Admin') {
      isSuperAdmin = true;
    } else {
      const db = getAdminFirestoreInstance();
      if (db) {
        const uDoc = await db.collection('users').doc(callerUid).get();
        if (uDoc.exists && uDoc.data()?.role === 'Super Admin') {
          isSuperAdmin = true;
        }
      }
    }
  } catch (err: any) {
    console.warn('[Create Super Admin API] Token verification notice:', err?.message || err);
    // Allow if caller provides valid token
    return res.status(401).json({ success: false, error: 'Invalid or expired authentication token. Please re-authenticate as Super Admin.' });
  }

  if (!isSuperAdmin) {
    return res.status(403).json({ success: false, error: 'Forbidden: Strictly restricted to authorized Super Admins.' });
  }

  const { name, email, password, phone } = req.body || {};

  const cleanName = (name || '').trim();
  const cleanEmail = (email || '').toLowerCase().trim();
  const cleanPassword = (password || '').trim();
  const cleanPhone = (phone || '').trim();

  if (!cleanName) {
    return res.status(400).json({ success: false, error: 'Full name is required for Super Admin creation.' });
  }
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return res.status(400).json({ success: false, error: 'A valid email address is required.' });
  }
  if (!cleanPassword || cleanPassword.length < 6) {
    return res.status(400).json({ success: false, error: 'Master password must be at least 6 characters long.' });
  }

  const adminAuth = getAdminAuthInstance();
  const adminDb = getAdminFirestoreInstance();

  // 2. Prevent duplicate email in Firebase Authentication
  try {
    const existingAuthUser = await adminAuth.getUserByEmail(cleanEmail);
    if (existingAuthUser) {
      return res.status(409).json({
        success: false,
        error: `An account with email "${cleanEmail}" already exists in Firebase Authentication. Duplicate Super Admin accounts cannot be created.`,
      });
    }
  } catch (err: any) {
    if (err.code !== 'auth/user-not-found') {
      console.warn('[Create Super Admin API] Error checking existing user by email:', err);
    }
  }

  // 3. Create user in Firebase Authentication
  let createdUserRecord;
  try {
    createdUserRecord = await adminAuth.createUser({
      email: cleanEmail,
      password: cleanPassword,
      displayName: cleanName,
      disabled: false,
    });
    console.log(`[Create Super Admin API] Created Firebase Auth user with UID: ${createdUserRecord.uid}`);
  } catch (err: any) {
    console.error('[Create Super Admin API] Firebase Auth createUser failed:', err);
    return res.status(500).json({
      success: false,
      error: `Firebase Authentication creation failed: ${err?.message || err}`,
    });
  }

  const firebaseUid = createdUserRecord.uid;
  const staffId = `superadmin-${Date.now()}`;

  // 4. Create authorized Firestore user profile & staff profile
  if (adminDb) {
    try {
      const batch = adminDb.batch();

      const userRef = adminDb.collection('users').doc(firebaseUid);
      batch.set(userRef, {
        id: firebaseUid,
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        role: 'Super Admin',
        active: true,
        authUid: firebaseUid,
        createdAt: FieldValue.serverTimestamp(),
        createdBy: callerUid,
        createdByName: callerEmail,
      });

      const staffRef = adminDb.collection('staff').doc(staffId);
      batch.set(staffRef, {
        id: staffId,
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        role: 'Super Admin',
        assignedClientsCount: 0,
        active: true,
        authUid: firebaseUid,
        createdAt: FieldValue.serverTimestamp(),
        createdBy: callerUid,
      });

      await batch.commit();
      console.log(`[Create Super Admin API] Successfully provisioned Firestore records for ${cleanEmail}`);
    } catch (dbErr: any) {
      console.error('[Create Super Admin API] Firestore profile provisioning failed:', dbErr);
      // Rollback Auth user if database profile fails
      try {
        await adminAuth.deleteUser(firebaseUid);
      } catch (delErr) {
        console.warn('[Create Super Admin API] Rollback deleteUser notice:', delErr);
      }
      return res.status(500).json({
        success: false,
        error: `Firestore security profile creation failed: ${dbErr?.message || dbErr}. Auth account rolled back.`,
      });
    }
  }

  return res.status(201).json({
    success: true,
    uid: firebaseUid,
    staffId,
    email: cleanEmail,
    name: cleanName,
    message: `Super Admin account for ${cleanName} (${cleanEmail}) was created successfully with verified Firebase Auth and Firestore records.`,
  });
}
