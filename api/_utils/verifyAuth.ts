import type { Auth, DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';

export const BOOTSTRAP_SUPER_ADMIN_EMAILS = new Set([
  'ayodejiharbiodun24@gmail.com',
  'ladipo.abiose@gamblepause.org',
  'stevobenjo@gmail.com',
]);

const INACTIVE_STATUSES = new Set([
  'deactivated',
  'removed',
  'inactive',
  'archived',
  'suspended',
  'disabled',
]);

export function isRecordActive(data: Record<string, any> | null | undefined): boolean {
  if (!data) return true;
  if (data.active === false) return false;
  if (data.deleted === true || data.isDeleted === true) return false;
  const statusNorm = String(data.status || '').trim().toLowerCase();
  if (statusNorm && INACTIVE_STATUSES.has(statusNorm)) {
    return false;
  }
  return true;
}

export interface VerifiedCallerContext {
  uid: string;
  email: string;
  name: string;
  role: string;
  active: boolean;
  isSuperAdmin: boolean;
  isStaff: boolean;
  userDocExists: boolean;
  decodedToken: DecodedIdToken;
}

/**
 * Verifies a Firebase ID token and resolves the caller's authoritative active status and role
 * from Cloud Firestore `/users/{uid}` (never trusting display names or email domain wildcards).
 *
 * If `/users/{uid}` exists and is marked inactive/deactivated/deleted, access is strictly denied
 * even for bootstrap Super Admin emails.
 */
export async function verifyCallerAccess(
  idToken: string,
  adminAuth: Auth,
  adminDb: Firestore | null
): Promise<VerifiedCallerContext> {
  const decodedToken = await adminAuth.verifyIdToken(idToken);
  const uid = decodedToken.uid;
  const email = String(decodedToken.email || '').trim().toLowerCase();
  let name = String(decodedToken.name || email || 'Authenticated User');
  let role = String((decodedToken as any).role || '');
  let active = true;
  let userDocExists = false;

  if (adminDb) {
    try {
      const userSnap = await adminDb.collection('users').doc(uid).get();
      if (userSnap.exists) {
        userDocExists = true;
        const uData = userSnap.data() || {};
        active = isRecordActive(uData);
        if (uData.role) {
          role = String(uData.role);
        }
        if (uData.name) {
          name = String(uData.name);
        }
      }
    } catch {
      // If Firestore read fails transiently, fall back strictly to verified token claims + bootstrap list
    }
  }

  const isBootstrapSuperAdmin = Boolean(email && BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email));
  const isSuperAdmin = active && (role === 'Super Admin' || isBootstrapSuperAdmin);
  const isStaff =
    active &&
    (isSuperAdmin ||
      role === 'Counsellor' ||
      role === 'Staff' ||
      role === 'Analyst' ||
      role === 'Analyst / Viewer' ||
      role === 'Viewer');

  return {
    uid,
    email,
    name,
    role: isSuperAdmin ? 'Super Admin' : role,
    active,
    isSuperAdmin,
    isStaff,
    userDocExists,
    decodedToken,
  };
}
