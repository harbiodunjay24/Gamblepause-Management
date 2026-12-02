import { Client, StaffUser } from '../types';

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

export interface ClientSafeEligibleCounsellor {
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

export function normalizeClientRecord(raw: any): Client {
  if (!raw || typeof raw !== 'object') return raw;
  return {
    ...raw,
    assignedCounsellorId: raw.assignedCounsellorId || undefined,
    assignedCounsellorAuthUid: raw.assignedCounsellorAuthUid || undefined,
    assignedCounsellorName: raw.assignedCounsellorName || undefined,
    assignedCounsellorPhone: raw.assignedCounsellorPhone || '',
    assignedCounsellorWhatsApp: raw.assignedCounsellorWhatsApp || '',
    isDemo: Boolean(raw.isDemo),
  };
}

export function isStaffCounsellorEligible(
  staff: Partial<StaffUser> & { deleted?: boolean; isDeleted?: boolean },
  linkedUser?: { role?: string; active?: boolean; status?: string; deleted?: boolean; isDeleted?: boolean; name?: string; email?: string } | null
): boolean {
  if (!staff || !staff.id) return false;
  const cleanEmail = String(staff.email || '').trim().toLowerCase();
  if (DECOMMISSIONED_STAFF_IDS.has(staff.id) || (cleanEmail && DECOMMISSIONED_EMAILS.has(cleanEmail))) {
    return false;
  }
  if (staff.deleted === true || staff.isDeleted === true) return false;
  if (staff.role !== 'Counsellor') return false;
  if (staff.active === false) return false;

  const staffStatus = String(staff.status || '').trim().toLowerCase();
  if (staffStatus && (INACTIVE_STATUSES.has(staffStatus) || staffStatus !== 'active')) {
    return false;
  }

  if (linkedUser) {
    if (linkedUser.deleted === true || linkedUser.isDeleted === true) return false;
    if (linkedUser.active === false) return false;
    const uStatus = String(linkedUser.status || '').trim().toLowerCase();
    if (uStatus && INACTIVE_STATUSES.has(uStatus)) return false;
    if (linkedUser.role && linkedUser.role !== 'Counsellor') return false;
  }

  return true;
}

export function resolveEligibleCounsellorsClientSide(
  staffRecords: Array<Partial<StaffUser> & { deleted?: boolean; isDeleted?: boolean }>,
  usersByUid: Map<string, any>
): ClientSafeEligibleCounsellor[] {
  const candidates: ClientSafeEligibleCounsellor[] = [];

  for (const s of staffRecords) {
    if (!s.id) continue;
    const uidKey = s.authUid || s.id;
    const linkedUser =
      usersByUid.get(uidKey) ||
      (s.authUid ? usersByUid.get(s.authUid) : undefined) ||
      usersByUid.get(s.id) ||
      null;

    if (!isStaffCounsellorEligible(s, linkedUser)) continue;

    candidates.push({
      id: s.id,
      authUid: s.authUid || s.id,
      name: String(linkedUser?.name || s.name || 'Counsellor').trim(),
      email: String(linkedUser?.email || s.email || '').trim().toLowerCase(),
      phone: String(s.phone || '').trim(),
      whatsappNumber: String(s.whatsappNumber || s.phone || '').trim(),
      role: 'Counsellor',
      active: true,
      status: 'Active',
    });
  }

  candidates.sort((a, b) => {
    const aHasUid = a.authUid && a.authUid !== a.id ? 0 : 1;
    const bHasUid = b.authUid && b.authUid !== b.id ? 0 : 1;
    if (aHasUid !== bHasUid) return aHasUid - bHasUid;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const deduped = new Map<string, ClientSafeEligibleCounsellor>();
  for (const c of candidates) {
    const identityKey =
      (c.authUid && c.authUid !== c.id ? `uid:${c.authUid}` : '') ||
      (c.email ? `email:${c.email}` : '') ||
      `id:${c.id}`;
    if (!deduped.has(identityKey)) {
      deduped.set(identityKey, c);
    }
  }

  return Array.from(deduped.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function selectNextRoundRobinCounsellor<T extends { id: string }>(
  eligible: T[],
  lastAssignedCounsellorId?: string | null
): T | null {
  if (!eligible || eligible.length === 0) return null;
  const sorted = [...eligible].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!lastAssignedCounsellorId) return sorted[0];
  return sorted.find((c) => c.id > lastAssignedCounsellorId) || sorted[0];
}

export function selectWorkloadBalancedRoundRobinCounsellor<T extends { id: string }>(
  eligible: T[],
  workloadByCounsellorId: Map<string, number>,
  lastAssignedCounsellorId?: string | null
): T | null {
  if (!eligible || eligible.length === 0) return null;
  const sorted = [...eligible].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let minLoad = Infinity;
  for (const c of sorted) {
    const load = workloadByCounsellorId.get(c.id) ?? 0;
    if (load < minLoad) minLoad = load;
  }
  const leastLoaded = sorted.filter((c) => (workloadByCounsellorId.get(c.id) ?? 0) === minLoad);
  if (!lastAssignedCounsellorId) return leastLoaded[0];
  return leastLoaded.find((c) => c.id > lastAssignedCounsellorId) || leastLoaded[0];
}

export function matchesCounsellorIdentity(client: Client, staff: StaffUser): boolean {
  if (!client || !staff) return false;
  if (
    client.assignedCounsellorId &&
    (client.assignedCounsellorId === staff.id ||
      (staff.authUid && client.assignedCounsellorId === staff.authUid))
  ) {
    return true;
  }
  if (
    client.assignedCounsellorAuthUid &&
    (client.assignedCounsellorAuthUid === staff.id ||
      (staff.authUid && client.assignedCounsellorAuthUid === staff.authUid))
  ) {
    return true;
  }
  return false;
}
