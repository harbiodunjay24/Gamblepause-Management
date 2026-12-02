import type { Firestore } from 'firebase-admin/firestore';
import type { Auth } from 'firebase-admin/auth';

export const BASELINE_CLIENT_SEQ_FLOOR = 3000;

const DECOMMISSIONED_STAFF_IDS = new Set(['counsellor-micheal', 'counsellor-celia']);
const DECOMMISSIONED_EMAILS = new Set([
  'micheal.akinniku@gamblepause.org',
  'celia.badmus@gamblepause.org',
]);

const INACTIVE_STATUSES = new Set([
  'inactive',
  'deactivated',
  'disabled',
  'archived',
  'removed',
  'deleted',
  'suspended',
]);

export interface StaffCandidateRecord {
  id: string;
  authUid?: string;
  name: string;
  email: string;
  phone?: string;
  whatsappNumber?: string;
  role: string;
  active?: boolean;
  status?: string;
  deleted?: boolean;
  isDeleted?: boolean;
}

export interface UserProfileRecord {
  id?: string;
  authUid?: string;
  role?: string;
  active?: boolean;
  status?: string;
  deleted?: boolean;
  isDeleted?: boolean;
  name?: string;
  email?: string;
}

export interface AuthAccountStatus {
  disabled: boolean;
  deleted: boolean;
}

export interface EligibleCounsellor {
  id: string;
  authUid: string;
  name: string;
  email: string;
  phone: string;
  whatsappNumber: string;
  role: 'Counsellor';
  active: true;
  status: 'Active';
}

export interface RoundRobinCounterState {
  clientSeq?: number;
  roundRobinLastCounsellorId?: string;
  roundRobinLastCounsellorName?: string;
  roundRobinAssignedCount?: number;
  roundRobinLastAssignedAt?: string;
  updatedAt?: string;
}

export interface RegistrationBiodataInput {
  firstName: string;
  lastName: string;
  preferredName?: string;
  age: number;
  gender: 'Male' | 'Female' | 'Prefer not to say' | 'Other';
  phone: string;
  email: string;
  state: string;
  location: string;
  country?: string;
  occupation: string;
  maritalStatus?: string;
  howHeard?: string;
  emergencyContact?: { name: string; relationship: string; phone: string };
  consentGiven: boolean;
  authUid?: string;
  currentStageId?: string;
  currentStageName?: string;
  nextAssessmentId?: string;
  nextAssessmentName?: string;
  registrationRequestId?: string;
  registeredByUid?: string;
  registeredByName?: string;
}

export function normalizeStatus(status?: string): string {
  return String(status || '').trim().toLowerCase();
}

export function isClientCompletedOrClosed(client: Record<string, any>): boolean {
  if (!client) return false;
  const s = normalizeStatus(client.status);
  if (s === 'completed' || s === 'closed' || s === 'archived' || s === 'deactivated') {
    return true;
  }
  return false;
}

export function classifyClientAuthenticity(
  client: Record<string, any> | null | undefined,
  docId?: string
): { genuine: boolean; reason?: 'test_or_probe' | 'scanner' | 'demo' | 'deleted' | 'invalid'; detail?: string } {
  const effectiveId = String(client?.id || docId || '').trim();
  if (!client || !effectiveId) {
    return { genuine: false, reason: 'invalid', detail: 'Missing client record or ID' };
  }
  if (client.deleted === true || client.isDeleted === true) {
    return { genuine: false, reason: 'deleted', detail: 'Marked deleted' };
  }
  if (client.isDemo === true) {
    return { genuine: false, reason: 'demo', detail: 'Demo record flag (isDemo=true)' };
  }
  if (client.isTest === true || client.isProbe === true) {
    return { genuine: false, reason: 'test_or_probe', detail: 'Test/probe flag set' };
  }

  const statusLower = normalizeStatus(client.status);
  if (statusLower === 'demo') {
    return { genuine: false, reason: 'demo', detail: 'Status is demo' };
  }
  if (statusLower === 'test' || statusLower === 'probe') {
    return { genuine: false, reason: 'test_or_probe', detail: `Status is ${statusLower}` };
  }
  if (statusLower === 'deleted' || statusLower === 'invalid') {
    return { genuine: false, reason: 'invalid', detail: `Status is ${statusLower}` };
  }

  if (effectiveId.toUpperCase() === 'GP-0018') {
    return { genuine: false, reason: 'test_or_probe', detail: 'Consumed test ID GP-0018' };
  }

  const emailLower = String(client.email || '').toLowerCase().trim();
  if (
    emailLower.endsWith('@example.com') ||
    emailLower.endsWith('@test.com') ||
    emailLower.endsWith('@dummy.com') ||
    (emailLower.startsWith('test') && (emailLower.includes('@example.') || emailLower.includes('@test.'))) ||
    emailLower.includes('probe') ||
    emailLower.startsWith('test_') ||
    emailLower.startsWith('test.') ||
    emailLower.startsWith('testclient')
  ) {
    return { genuine: false, reason: 'test_or_probe', detail: `Synthetic/test email "${emailLower}"` };
  }

  const fullNameLower = `${client.firstName || ''} ${client.lastName || ''} ${client.fullName || ''}`
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();

  if (
    fullNameLower === 'scanner' ||
    fullNameLower === 'scan' ||
    fullNameLower.startsWith('scanner ') ||
    fullNameLower.startsWith('scan ') ||
    fullNameLower.startsWith('scanner')
  ) {
    return { genuine: false, reason: 'scanner', detail: `Scanner/probe name "${fullNameLower}"` };
  }

  if (
    fullNameLower.includes('probe user') ||
    fullNameLower.includes('test user') ||
    fullNameLower.includes('test client') ||
    fullNameLower.includes('probe client') ||
    fullNameLower === 'test' ||
    fullNameLower === 'probe' ||
    fullNameLower === 'check' ||
    fullNameLower.startsWith('check ') ||
    fullNameLower.startsWith('probe ') ||
    fullNameLower.startsWith('test ')
  ) {
    return { genuine: false, reason: 'test_or_probe', detail: `Test/probe name "${fullNameLower}"` };
  }

  if (!fullNameLower && !emailLower && !String(client.phone || '').trim()) {
    return { genuine: false, reason: 'invalid', detail: 'Missing name, email, and phone' };
  }

  return { genuine: true };
}

export function isGenuineClientServer(client: Record<string, any> | null | undefined, docId?: string): boolean {
  return classifyClientAuthenticity(client, docId).genuine;
}

/**
 * Authoritative single-record eligibility check for round-robin & bulk client assignment.
 * Verifies:
 *  - Role is strictly 'Counsellor' (never Analyst, Super Admin, Staff, Client, etc.)
 *  - Not decommissioned / deleted
 *  - Staff status & active boolean are Active
 *  - Linked /users/{uid} record (when present) is also active & not re-roled away from Counsellor
 *  - Firebase Authentication account (when verified via Admin SDK) is neither disabled nor deleted
 */
export function isStaffRecordEligible(
  staff: StaffCandidateRecord,
  linkedUser?: UserProfileRecord | null,
  authStatus?: AuthAccountStatus | null
): boolean {
  if (!staff || !staff.id) return false;

  const cleanEmail = String(staff.email || '').trim().toLowerCase();
  if (DECOMMISSIONED_STAFF_IDS.has(staff.id) || (cleanEmail && DECOMMISSIONED_EMAILS.has(cleanEmail))) {
    return false;
  }

  if (staff.deleted === true || staff.isDeleted === true) {
    return false;
  }

  // Must strictly be a Counsellor
  if (staff.role !== 'Counsellor') {
    return false;
  }

  // Check staff active & status fields
  if (staff.active === false) {
    return false;
  }
  const staffStatusNorm = normalizeStatus(staff.status);
  if (staffStatusNorm && INACTIVE_STATUSES.has(staffStatusNorm)) {
    return false;
  }
  if (staffStatusNorm && staffStatusNorm !== 'active') {
    return false;
  }

  // Cross-check linked /users/{uid} record when present
  if (linkedUser) {
    if (linkedUser.deleted === true || linkedUser.isDeleted === true) {
      return false;
    }
    if (linkedUser.active === false) {
      return false;
    }
    const userStatusNorm = normalizeStatus(linkedUser.status);
    if (userStatusNorm && INACTIVE_STATUSES.has(userStatusNorm)) {
      return false;
    }
    if (linkedUser.role && linkedUser.role !== 'Counsellor') {
      return false;
    }
  }

  // Cross-check authoritative Firebase Authentication state when available
  if (authStatus) {
    if (authStatus.disabled === true || authStatus.deleted === true) {
      return false;
    }
  }

  return true;
}

/**
 * Produces a deterministic, deduplicated, strictly sorted list of eligible active counsellors.
 * Sorted lexicographically by canonical staff `id` so roster additions/removals never shift
 * unrelated counsellors unpredictably.
 */
export function resolveEligibleCounsellors(
  staffRecords: StaffCandidateRecord[],
  usersByUid: Map<string, UserProfileRecord>,
  authStatusByUid: Map<string, AuthAccountStatus>,
  usersByEmail?: Map<string, UserProfileRecord>,
  resolvedAuthUidByStaffId?: Map<string, string>
): EligibleCounsellor[] {
  const candidates: EligibleCounsellor[] = [];

  for (const staff of staffRecords) {
    const cleanEmail = String(staff.email || '').trim().toLowerCase();
    const emailUser = cleanEmail && usersByEmail ? usersByEmail.get(cleanEmail) : undefined;
    const resolvedAuthUid =
      staff.authUid ||
      resolvedAuthUidByStaffId?.get(staff.id) ||
      emailUser?.authUid ||
      emailUser?.id ||
      '';
    const uidKey = resolvedAuthUid || staff.id;
    const linkedUser =
      (resolvedAuthUid ? usersByUid.get(resolvedAuthUid) : undefined) ||
      usersByUid.get(uidKey) ||
      usersByUid.get(staff.id) ||
      emailUser ||
      null;

    const authStatus =
      (resolvedAuthUid ? authStatusByUid.get(resolvedAuthUid) : undefined) ||
      authStatusByUid.get(uidKey) ||
      authStatusByUid.get(staff.id) ||
      (cleanEmail ? authStatusByUid.get(`email:${cleanEmail}`) : undefined) ||
      null;

    if (!isStaffRecordEligible(staff, linkedUser, authStatus)) {
      continue;
    }

    candidates.push({
      id: staff.id,
      authUid: resolvedAuthUid || staff.id,
      name: String(linkedUser?.name || staff.name || 'Counsellor').trim(),
      email: String(linkedUser?.email || staff.email || '').trim().toLowerCase(),
      phone: String(staff.phone || '').trim(),
      whatsappNumber: String(staff.whatsappNumber || staff.phone || '').trim(),
      role: 'Counsellor',
      active: true,
      status: 'Active',
    });
  }

  // Deduplicate by canonical identity (authUid if real uid, else lowercase email, else id)
  // Prefer records where authUid != id (canonical staff/uid linkage), then lexicographically smaller id.
  candidates.sort((a, b) => {
    const aHasSeparateUid = a.authUid && a.authUid !== a.id ? 0 : 1;
    const bHasSeparateUid = b.authUid && b.authUid !== b.id ? 0 : 1;
    if (aHasSeparateUid !== bHasSeparateUid) return aHasSeparateUid - bHasSeparateUid;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const dedupedByIdentity = new Map<string, EligibleCounsellor>();
  for (const c of candidates) {
    const identityKey =
      (c.authUid && c.authUid !== c.id ? `uid:${c.authUid}` : '') ||
      (c.email ? `email:${c.email}` : '') ||
      `id:${c.id}`;
    if (!dedupedByIdentity.has(identityKey)) {
      dedupedByIdentity.set(identityKey, c);
    }
  }

  return Array.from(dedupedByIdentity.values()).sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  );
}

/**
 * Sorted-cursor round-robin selector.
 * Picks the first eligible counsellor whose canonical ID is strictly greater than `lastAssignedCounsellorId`.
 * Wraps around to `eligible[0]` when `lastAssignedCounsellorId` is missing, at the end of the ring, or removed.
 */
export function selectNextRoundRobinCounsellor(
  eligible: EligibleCounsellor[],
  lastAssignedCounsellorId?: string | null
): EligibleCounsellor | null {
  if (!eligible || eligible.length === 0) {
    return null;
  }

  // Defensive ensure sorted by canonical ID
  const sorted = [...eligible].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  if (!lastAssignedCounsellorId) {
    return sorted[0];
  }

  const next = sorted.find((c) => c.id > lastAssignedCounsellorId);
  return next || sorted[0];
}

/**
 * Workload-balanced sequential round-robin selector.
 * Chooses from eligible active counsellors holding the minimum active caseload,
 * breaking ties in deterministic round-robin order strictly after `lastAssignedCounsellorId`.
 * When all active counsellors share equal caseloads, this reduces to exact sequential round-robin.
 */
export function selectWorkloadBalancedRoundRobinCounsellor(
  eligible: EligibleCounsellor[],
  workloadByCounsellorId: Map<string, number>,
  lastAssignedCounsellorId?: string | null
): EligibleCounsellor | null {
  if (!eligible || eligible.length === 0) {
    return null;
  }

  const sorted = [...eligible].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let minLoad = Infinity;
  for (const c of sorted) {
    const load = workloadByCounsellorId.get(c.id) ?? 0;
    if (load < minLoad) minLoad = load;
  }

  const leastLoaded = sorted.filter((c) => (workloadByCounsellorId.get(c.id) ?? 0) === minLoad);
  if (!lastAssignedCounsellorId) {
    return leastLoaded[0];
  }

  return leastLoaded.find((c) => c.id > lastAssignedCounsellorId) || leastLoaded[0];
}

function stripUndefined<T extends Record<string, any>>(obj: T): T {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        out[k] = stripUndefined(v);
      } else {
        out[k] = v;
      }
    }
  }
  return out as T;
}

export function sanitizeLockDocId(rawKey: string): string {
  return rawKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
}

/**
 * Verifies Firebase Auth disabled / deleted status for candidate counsellors outside the transaction.
 * Also resolves Auth UID by email when `staff.authUid` is missing on legacy staff records.
 * Failures due to transient connectivity do not falsely mark a valid counsellor disabled.
 */
export async function checkCandidatesAuthStatus(
  adminAuth: Pick<Auth, 'getUser' | 'getUserByEmail'> | null,
  staffRecords: StaffCandidateRecord[],
  resolvedAuthUidByStaffId?: Map<string, string>
): Promise<Map<string, AuthAccountStatus>> {
  const statusMap = new Map<string, AuthAccountStatus>();
  if (!adminAuth || staffRecords.length === 0) {
    return statusMap;
  }

  await Promise.allSettled(
    staffRecords.map(async (staff) => {
      if (staff.role !== 'Counsellor') return;
      const uid = staff.authUid;
      const cleanEmail = String(staff.email || '').trim().toLowerCase();

      if (uid) {
        try {
          const userRecord = await adminAuth.getUser(uid);
          const st: AuthAccountStatus = {
            disabled: Boolean(userRecord.disabled),
            deleted: false,
          };
          statusMap.set(uid, st);
          if (cleanEmail) statusMap.set(`email:${cleanEmail}`, st);
          resolvedAuthUidByStaffId?.set(staff.id, userRecord.uid);
          return;
        } catch (err: any) {
          if (err?.code !== 'auth/user-not-found') return;
        }
      }

      if (cleanEmail) {
        try {
          const byEmail = await adminAuth.getUserByEmail(cleanEmail);
          const st: AuthAccountStatus = {
            disabled: Boolean(byEmail.disabled),
            deleted: false,
          };
          statusMap.set(byEmail.uid, st);
          if (uid) statusMap.set(uid, st);
          statusMap.set(staff.id, st);
          statusMap.set(`email:${cleanEmail}`, st);
          resolvedAuthUidByStaffId?.set(staff.id, byEmail.uid);
        } catch (emailErr: any) {
          if (emailErr?.code === 'auth/user-not-found') {
            const deletedSt: AuthAccountStatus = { disabled: true, deleted: true };
            if (uid) statusMap.set(uid, deletedSt);
            statusMap.set(staff.id, deletedSt);
            statusMap.set(`email:${cleanEmail}`, deletedSt);
          }
        }
      } else if (uid) {
        statusMap.set(uid, { disabled: true, deleted: true });
      }
    })
  );

  return statusMap;
}

export interface AuthoritativeRegistrationResult {
  deduplicated: boolean;
  client: Record<string, any>;
  assignment: Record<string, any> | null;
  notification: Record<string, any> | null;
  counsellorAssigned: boolean;
  eligibleCounsellorCount: number;
  selectedCounsellorId: string | null;
  roundRobinPosition: number | null;
}

/**
 * Atomic, concurrency-safe, idempotent client registration + workload-balanced round-robin counsellor assignment.
 * Runs inside a Firestore `runTransaction` so simultaneous registrations are strictly serialized:
 *  - Idempotency check (`registrationLocks/{lockKey}` and existing `clients` for `authUid`) happens first inside tx.
 *  - Client sequence ID (`GP-XXXX`) and `roundRobinLastCounsellorId` advance together atomically ONLY for non-deduplicated new registrations.
 *  - Counsellor eligibility is freshly queried from `/staff` + `/users` inside the transaction (plus verified Auth status).
 *  - Active caseload workloads are accounted for so new assignments remain balanced even as counsellors join/leave.
 *  - When 0 eligible counsellors exist, client is saved safely as `unassigned_no_active_counsellor`, rotation cursor is untouched, and a Super Admin alert notification is created.
 */
export async function executeAuthoritativeClientRegistration(params: {
  db: Firestore;
  adminAuth: Pick<Auth, 'getUser' | 'getUserByEmail'> | null;
  biodata: RegistrationBiodataInput;
}): Promise<AuthoritativeRegistrationResult> {
  const { db, adminAuth, biodata } = params;

  const cleanAuthUid = (biodata.authUid || '').trim();
  const cleanRequestId = (biodata.registrationRequestId || '').trim();
  const rawLockSeed = cleanAuthUid
    ? `uid_${cleanAuthUid}`
    : cleanRequestId
    ? `req_${cleanRequestId}`
    : '';
  const lockId = rawLockSeed ? sanitizeLockDocId(rawLockSeed) : '';

  // Pre-read candidate staff, users, Auth status, and live active caseload counts outside transaction
  // (Authoritative /staff & /users snapshots are still re-read inside the Firestore transaction!)
  let preCheckStaff: (StaffCandidateRecord & { assignedClientsCount?: number })[] = [];
  const preUsersByEmail = new Map<string, UserProfileRecord>();
  const resolvedAuthUidByStaffId = new Map<string, string>();
  const preTxStaffCountById = new Map<string, number>();

  try {
    const [preStaffSnap, preUsersSnap] = await Promise.all([
      db.collection('staff').where('role', '==', 'Counsellor').get(),
      db.collection('users').where('role', '==', 'Counsellor').get(),
    ]);
    preStaffSnap.forEach((docSnap) => {
      const d = docSnap.data() as StaffCandidateRecord & { assignedClientsCount?: number };
      const id = d.id || docSnap.id;
      preCheckStaff.push({ ...d, id });
      preTxStaffCountById.set(id, typeof d.assignedClientsCount === 'number' ? d.assignedClientsCount : 0);
    });
    preUsersSnap.forEach((uSnap) => {
      const u = uSnap.data() as UserProfileRecord;
      const email = String(u.email || '').trim().toLowerCase();
      if (email) {
        preUsersByEmail.set(email, { ...u, id: u.id || uSnap.id, authUid: u.authUid || uSnap.id });
      }
    });
  } catch {
    preCheckStaff = [];
  }

  const authStatusByUid = await checkCandidatesAuthStatus(adminAuth, preCheckStaff, resolvedAuthUidByStaffId);

  // Snapshot live active client counts per counsellor key & optionally scannedMax GP-XXXX
  const counterRef = db.collection('settings').doc('counters');
  const [existingCounterSnap, allClientsSnap] = await Promise.all([
    counterRef.get(),
    db
      .collection('clients')
      .select(
        'id',
        'assignedCounsellorId',
        'assignedCounsellorAuthUid',
        'status',
        'isDemo',
        'isTest',
        'isProbe',
        'deleted',
        'isDeleted',
        'firstName',
        'lastName',
        'fullName',
        'email',
        'phone'
      )
      .get(),
  ]);

  let scannedMax = BASELINE_CLIENT_SEQ_FLOOR;
  const needScannedMax = !existingCounterSnap.exists || typeof existingCounterSnap.data()?.clientSeq !== 'number';
  const activeClientAssignees: Array<{ cId: string; cAuthUid: string }> = [];

  allClientsSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if (needScannedMax) {
      const idStr = String(d.id || docSnap.id || '');
      const m = idStr.match(/^GP-(\d+)$/i);
      if (m) {
        const num = parseInt(m[1], 10);
        if (!isNaN(num) && num > scannedMax) {
          scannedMax = num;
        }
      }
    }
    if (!isGenuineClientServer(d, docSnap.id) || isClientCompletedOrClosed(d)) {
      return;
    }
    const cId = String(d.assignedCounsellorId || '').trim();
    const cAuthUid = String(d.assignedCounsellorAuthUid || '').trim();
    if (cId || cAuthUid) {
      activeClientAssignees.push({ cId, cAuthUid });
    }
  });

  return db.runTransaction(async (tx) => {
    // ---------------------------------------------------------
    // PHASE 1: ALL FIRESTORE READS (Before any writes)
    // ---------------------------------------------------------
    const lockRef = lockId ? db.collection('registrationLocks').doc(lockId) : null;
    const lockSnap = lockRef ? await tx.get(lockRef) : null;

    if (lockSnap && lockSnap.exists) {
      const lockData = lockSnap.data() || {};
      const existingClientId = String(lockData.clientId || '');
      if (existingClientId) {
        const existingClientSnap = await tx.get(db.collection('clients').doc(existingClientId));
        if (existingClientSnap.exists) {
          const existingClient = existingClientSnap.data()!;
          return {
            deduplicated: true,
            client: existingClient,
            assignment: null,
            notification: null,
            counsellorAssigned: Boolean(existingClient.assignedCounsellorId),
            eligibleCounsellorCount: -1,
            selectedCounsellorId: existingClient.assignedCounsellorId || null,
            roundRobinPosition: null,
          };
        }
      }
    }

    if (cleanAuthUid) {
      const existingByUidSnap = await tx.get(
        db.collection('clients').where('authUid', '==', cleanAuthUid).limit(1)
      );
      if (!existingByUidSnap.empty) {
        const existingClient = existingByUidSnap.docs[0].data();
        return {
          deduplicated: true,
          client: existingClient,
          assignment: null,
          notification: null,
          counsellorAssigned: Boolean(existingClient.assignedCounsellorId),
          eligibleCounsellorCount: -1,
          selectedCounsellorId: existingClient.assignedCounsellorId || null,
          roundRobinPosition: null,
        };
      }
    }

    // Authoritative transactional read of counters & all Counsellor staff records
    const [counterSnap, staffSnap] = await Promise.all([
      tx.get(counterRef),
      tx.get(db.collection('staff').where('role', '==', 'Counsellor')),
    ]);

    const staffRecords: (StaffCandidateRecord & { assignedClientsCount?: number })[] = [];
    const uidRefsToRead = new Set<string>();
    const txStaffDocCountById = new Map<string, number>();
    staffSnap.forEach((docSnap) => {
      const d = docSnap.data() as StaffCandidateRecord & { assignedClientsCount?: number };
      const id = d.id || docSnap.id;
      const rec = { ...d, id };
      staffRecords.push(rec);
      txStaffDocCountById.set(id, typeof d.assignedClientsCount === 'number' ? d.assignedClientsCount : 0);
      const uidCandidate = rec.authUid || resolvedAuthUidByStaffId.get(id) || rec.id;
      if (uidCandidate) uidRefsToRead.add(uidCandidate);
    });

    // Transactionally read /users/{uid} for each candidate
    const usersByUid = new Map<string, UserProfileRecord>();
    if (uidRefsToRead.size > 0) {
      const uidList = Array.from(uidRefsToRead);
      const userSnaps = await Promise.all(
        uidList.map((uid) => tx.get(db.collection('users').doc(uid)))
      );
      userSnaps.forEach((uSnap, idx) => {
        if (uSnap.exists) {
          usersByUid.set(uidList[idx], uSnap.data() as UserProfileRecord);
        }
      });
    }

    // ---------------------------------------------------------
    // PHASE 2: DETERMINISTIC ELIGIBILITY & WORKLOAD-BALANCED ROUND-ROBIN ALLOCATION
    // ---------------------------------------------------------
    const eligible = resolveEligibleCounsellors(
      staffRecords,
      usersByUid,
      authStatusByUid,
      preUsersByEmail,
      resolvedAuthUidByStaffId
    );
    const counterData = (counterSnap.exists ? counterSnap.data() : {}) as RoundRobinCounterState;

    const workloadByCounsellorId = new Map<string, number>();
    for (const c of eligible) {
      const baseLiveCount = activeClientAssignees.filter(
        (a) =>
          a.cId === c.id ||
          a.cAuthUid === c.id ||
          (c.authUid && (a.cId === c.authUid || a.cAuthUid === c.authUid))
      ).length;
      const preStaffCount = preTxStaffCountById.get(c.id) ?? 0;
      const curStaffCount = txStaffDocCountById.get(c.id) ?? 0;
      const concurrentDelta = Math.max(0, curStaffCount - preStaffCount);
      workloadByCounsellorId.set(c.id, baseLiveCount + concurrentDelta);
    }

    const currentSeq =
      typeof counterData?.clientSeq === 'number' ? counterData.clientSeq : BASELINE_CLIENT_SEQ_FLOOR;
    const nextSeq = Math.max(currentSeq, scannedMax, BASELINE_CLIENT_SEQ_FLOOR) + 1;
    const clientId = `GP-${String(nextSeq).padStart(4, '0')}`;
    const secureKey = `sec_${clientId.toLowerCase().replace('-', '')}_${Math.random().toString(36).substring(2, 10)}`;

    const selected = selectWorkloadBalancedRoundRobinCounsellor(
      eligible,
      workloadByCounsellorId,
      counterData?.roundRobinLastCounsellorId
    );
    const now = new Date().toISOString();

    const firstName = String(biodata.firstName || '').trim();
    const lastName = String(biodata.lastName || '').trim();
    const fullName = `${firstName} ${lastName}`.trim();

    const clientDoc: Record<string, any> = stripUndefined({
      id: clientId,
      firstName,
      lastName,
      fullName,
      preferredName: biodata.preferredName?.trim() || undefined,
      age: Number(biodata.age),
      gender: biodata.gender,
      phone: String(biodata.phone || '').trim(),
      email: String(biodata.email || '').trim().toLowerCase(),
      state: String(biodata.state || '').trim() || 'Not specified',
      location: String(biodata.location || '').trim(),
      country: (() => {
        const c = String(biodata.country || '').replace(/\s+/g, ' ').trim();
        return c && c.toLowerCase() !== 'other' ? c : 'Nigeria';
      })(),
      occupation: String(biodata.occupation || '').trim(),
      maritalStatus: biodata.maritalStatus || 'Single',
      howHeard: biodata.howHeard || '',
      emergencyContact: biodata.emergencyContact,
      emergencyContactName: biodata.emergencyContact?.name,
      emergencyContactRelationship: biodata.emergencyContact?.relationship,
      emergencyContactPhone: biodata.emergencyContact?.phone,
      consentGiven: true,
      registrationDate: now,
      createdAt: now,
      registeredAt: now,
      status: 'Active',
      currentStageId: biodata.currentStageId || 'stage-assessment-1',
      currentStageName: biodata.currentStageName || 'Assessment 1.0',
      nextAssessmentId: biodata.nextAssessmentId || 'form-recovery-1',
      nextAssessmentName: biodata.nextAssessmentName || 'Assessment 1.0',
      nextAssessmentDueDate: now,
      assignedCounsellorId: selected ? selected.id : null,
      assignedCounsellorAuthUid: selected ? selected.authUid : null,
      assignedCounsellorName: selected ? selected.name : null,
      assignedCounsellorPhone: selected ? selected.phone : '',
      assignedCounsellorWhatsApp: selected ? selected.whatsappNumber : '',
      assignmentStatus: selected ? 'assigned' : 'unassigned_no_active_counsellor',
      assignmentUpdatedAt: now,
      assignmentNote: selected
        ? 'Automatically assigned via sequential round-robin rotation'
        : 'No eligible active counsellors available at registration; awaiting Super Admin assignment',
      registrationRequestId: cleanRequestId || lockId || undefined,
      lastActivityDate: now,
      totalAssessmentsCompleted: 0,
      totalAssessmentsOverdue: 0,
      riskLevel: 'Medium',
      secureAccessKey: secureKey,
      authUid: cleanAuthUid || undefined,
      isDemo: false,
    });

    // ---------------------------------------------------------
    // PHASE 3: ATOMIC FIRESTORE WRITES
    // ---------------------------------------------------------
    const nextRoundRobinCount = selected
      ? (typeof counterData?.roundRobinAssignedCount === 'number' ? counterData.roundRobinAssignedCount : 0) + 1
      : counterData?.roundRobinAssignedCount || 0;

    const counterUpdate: Record<string, any> = {
      clientSeq: nextSeq,
      updatedAt: now,
    };
    if (selected) {
      counterUpdate.roundRobinLastCounsellorId = selected.id;
      counterUpdate.roundRobinLastCounsellorName = selected.name;
      counterUpdate.roundRobinAssignedCount = nextRoundRobinCount;
      counterUpdate.roundRobinLastAssignedAt = now;
    }
    tx.set(counterRef, counterUpdate, { merge: true });

    if (selected) {
      const nextAssignedCount = (workloadByCounsellorId.get(selected.id) ?? 0) + 1;
      tx.set(
        db.collection('staff').doc(selected.id),
        { assignedClientsCount: nextAssignedCount },
        { merge: true }
      );
    }

    tx.set(db.collection('clients').doc(clientId), clientDoc);

    if (lockRef) {
      tx.set(lockRef, {
        lockId,
        clientId,
        authUid: cleanAuthUid || null,
        registrationRequestId: cleanRequestId || null,
        assignedCounsellorId: selected ? selected.id : null,
        createdAt: now,
      });
    }

    let assignmentRecord: Record<string, any> | null = null;
    let notificationRecord: Record<string, any> | null = null;

    if (selected) {
      const asgnId = `asgn-rr-${Date.now()}-${nextSeq}`;
      assignmentRecord = {
        id: asgnId,
        clientId,
        clientName: fullName,
        previousCounsellorId: '',
        previousCounsellorName: 'None (Initial Registration)',
        newCounsellorId: selected.id,
        newCounsellorAuthUid: selected.authUid,
        newCounsellorName: selected.name,
        changedById: biodata.registeredByUid || cleanAuthUid || 'system-round-robin',
        changedByName: biodata.registeredByName || 'Automatic Round-Robin Intake',
        changedAt: now,
        reason: `Automatic sequential round-robin intake assignment (position #${nextRoundRobinCount})`,
      };
      tx.set(db.collection('counsellorAssignments').doc(asgnId), assignmentRecord);

      const notifId = `notif-rr-${Date.now()}-${nextSeq}`;
      notificationRecord = {
        id: notifId,
        clientId,
        clientName: fullName,
        channel: 'Dashboard',
        recipient: selected.email,
        recipientTarget: selected.authUid || selected.id,
        recipientUserId: selected.authUid || selected.id,
        counsellorId: selected.id,
        counsellorAuthUid: selected.authUid || selected.id,
        counsellorName: selected.name,
        subject: 'New Client Assigned',
        messageBody: `You have been assigned a new client, ${clientId}.`,
        triggerType: 'New Client Assigned',
        status: 'Sent',
        scheduledFor: now,
        sentAt: now,
        isRead: false,
        readBy: [],
      };
      tx.set(db.collection('notifications').doc(notifId), notificationRecord);

      const auditId = `aud-rr-${Date.now()}-${nextSeq}`;
      tx.set(db.collection('auditLogs').doc(auditId), {
        id: auditId,
        timestamp: now,
        userId: biodata.registeredByUid || cleanAuthUid || 'system',
        userName: biodata.registeredByName || fullName || 'Client Intake',
        userRole: biodata.registeredByUid ? 'Staff' : 'Client',
        action: 'AUTO_ASSIGN_ROUND_ROBIN',
        targetType: 'Client',
        targetId: clientId,
        details: `Client ${clientId} automatically assigned to active counsellor ${selected.name} (${selected.id}) via round-robin rotation #${nextRoundRobinCount}.`,
      });
    } else {
      // Zero eligible active counsellors: safely leave unassigned & alert Super Admins
      const alertNotifId = `notif-unassigned-${Date.now()}-${nextSeq}`;
      notificationRecord = {
        id: alertNotifId,
        clientId,
        clientName: fullName,
        channel: 'Dashboard',
        recipientRole: 'Super Admin',
        recipient: 'super-admin',
        recipientTarget: 'super-admin',
        subject: `Manual Assignment Required: ${clientId}`,
        messageBody: `New client ${fullName} (${clientId}) registered while zero eligible active counsellors were available. Client has been kept safely unassigned for Super Admin intervention.`,
        triggerType: 'Manual Assignment Required',
        severity: 'high',
        status: 'Sent',
        scheduledFor: now,
        sentAt: now,
        isRead: false,
        readBy: [],
      };
      tx.set(db.collection('notifications').doc(alertNotifId), notificationRecord);

      const auditId = `aud-unassigned-${Date.now()}-${nextSeq}`;
      tx.set(db.collection('auditLogs').doc(auditId), {
        id: auditId,
        timestamp: now,
        userId: biodata.registeredByUid || cleanAuthUid || 'system',
        userName: biodata.registeredByName || fullName || 'Client Intake',
        userRole: biodata.registeredByUid ? 'Staff' : 'Client',
        action: 'AUTO_ASSIGNMENT_NO_ACTIVE_COUNSELLOR',
        targetType: 'Client',
        targetId: clientId,
        details: `Client ${clientId} registered with 0 eligible active counsellors available. Safely saved as unassigned_no_active_counsellor; Super Admin notified.`,
      });
    }

    return {
      deduplicated: false,
      client: clientDoc,
      assignment: assignmentRecord,
      notification: notificationRecord,
      counsellorAssigned: Boolean(selected),
      eligibleCounsellorCount: eligible.length,
      selectedCounsellorId: selected ? selected.id : null,
      roundRobinPosition: selected ? nextRoundRobinCount : null,
    };
  });
}
