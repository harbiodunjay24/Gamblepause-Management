import { getAdminAuthInstance, getAdminFirestoreInstance } from '../_utils/firebaseAdmin';
import { verifyCallerAccess } from '../_utils/verifyAuth';
import { applyApiHeaders } from '../_utils/cors';
import {
  executeAuthoritativeClientRegistration,
  RegistrationBiodataInput,
} from '../_utils/roundRobinAssignment';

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
    return res.status(405).json({ success: false, error: 'Method not allowed. Use POST.' });
  }

  const authHeader = req.headers?.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Missing Firebase Bearer token.',
    });
  }

  const idToken = authHeader.replace('Bearer ', '').trim();
  const adminAuth = getAdminAuthInstance();
  const adminDbForAuth = hasAdminCredentials() ? getAdminFirestoreInstance() : null;
  let callerUid = '';
  let callerEmail = '';
  let callerName = '';
  let isStaffAdmin = false;

  try {
    const caller = await verifyCallerAccess(idToken, adminAuth, adminDbForAuth);
    if (!caller.active) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Your account is deactivated or inactive.',
      });
    }
    callerUid = caller.uid;
    callerEmail = caller.email;
    callerName = caller.name;
    isStaffAdmin = caller.isSuperAdmin || (caller.active && caller.role === 'Staff');
  } catch (err: any) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Invalid or expired Firebase authentication token.',
    });
  }

  const body = req.body || {};
  const biodata = (body.biodata || body) as Partial<RegistrationBiodataInput>;

  if (!biodata || !biodata.firstName || !biodata.lastName || biodata.consentGiven !== true) {
    return res.status(400).json({
      success: false,
      error: 'Invalid registration payload: firstName, lastName, and consentGiven=true are required.',
    });
  }

  if (!hasAdminCredentials()) {
    return res.status(200).json({
      success: true,
      allocated: false,
      fallbackRequired: true,
    });
  }

  const adminDb = adminDbForAuth || getAdminFirestoreInstance();
  if (!adminDb) {
    return res.status(200).json({
      success: true,
      allocated: false,
      fallbackRequired: true,
    });
  }

  const targetAuthUid = String(biodata.authUid || '').trim();
  if (targetAuthUid && targetAuthUid !== callerUid && !isStaffAdmin) {
    return res.status(403).json({
      success: false,
      error: 'Forbidden: Cannot create a client record for another Firebase UID without active Super Admin or Staff privileges.',
    });
  }

  const rawCountry = biodata.country !== undefined ? String(biodata.country).replace(/\s+/g, ' ').trim() : '';
  if (rawCountry.toLowerCase() === 'other') {
    return res.status(400).json({
      success: false,
      error: 'Please enter your actual country name instead of "Other".',
    });
  }

  const normalizedBiodata: RegistrationBiodataInput = {
    firstName: String(biodata.firstName).trim(),
    lastName: String(biodata.lastName).trim(),
    preferredName: biodata.preferredName ? String(biodata.preferredName).trim() : undefined,
    age: Number(biodata.age) || 18,
    gender: (biodata.gender as any) || 'Prefer not to say',
    phone: String(biodata.phone || '').trim(),
    email: String(biodata.email || callerEmail || '').trim().toLowerCase(),
    state: String(biodata.state || 'Not specified').trim(),
    location: String(biodata.location || '').trim(),
    country: rawCountry || 'Nigeria',
    occupation: String(biodata.occupation || '').trim(),
    maritalStatus: biodata.maritalStatus || 'Single',
    howHeard: biodata.howHeard || '',
    emergencyContact: biodata.emergencyContact,
    consentGiven: true,
    authUid: targetAuthUid || (isStaffAdmin ? undefined : callerUid),
    currentStageId: biodata.currentStageId,
    currentStageName: biodata.currentStageName,
    nextAssessmentId: biodata.nextAssessmentId,
    nextAssessmentName: biodata.nextAssessmentName,
    registrationRequestId: biodata.registrationRequestId
      ? String(biodata.registrationRequestId).trim()
      : undefined,
    registeredByUid: isStaffAdmin ? callerUid : undefined,
    registeredByName: isStaffAdmin ? callerName : undefined,
  };

  try {
    const result = await executeAuthoritativeClientRegistration({
      db: adminDb,
      adminAuth,
      biodata: normalizedBiodata,
    });

    return res.status(200).json({
      success: true,
      allocated: true,
      ...result,
    });
  } catch (err: any) {
    console.error('[api/clients/register] Authoritative registration failed:', err?.message || err);
    return res.status(500).json({
      success: false,
      allocated: false,
      error: err?.message || 'Authoritative client registration failed.',
    });
  }
}
