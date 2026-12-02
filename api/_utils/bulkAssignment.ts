import type { Firestore, DocumentReference } from 'firebase-admin/firestore';
import type { Auth } from 'firebase-admin/auth';
import {
  checkCandidatesAuthStatus,
  classifyClientAuthenticity,
  EligibleCounsellor,
  isClientCompletedOrClosed,
  resolveEligibleCounsellors,
  RoundRobinCounterState,
  StaffCandidateRecord,
  UserProfileRecord,
} from './roundRobinAssignment';

export class BulkAssignmentConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BulkAssignmentConflictError';
  }
}

export class BulkAssignmentNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BulkAssignmentNotFoundError';
  }
}

export interface BulkAssignInitiator {
  uid: string;
  name: string;
  email: string;
}

export interface SkippedRecordEntry {
  clientId: string;
  clientName: string;
  reason:
    | 'test_or_probe'
    | 'scanner'
    | 'demo'
    | 'deleted'
    | 'invalid'
    | 'duplicate_client_record'
    | 'historical_completed_preserved'
    | 'already_assigned_concurrently';
  detail: string;
}

export interface CounsellorBreakdownEntry {
  counsellorId: string;
  authUid: string;
  name: string;
  email: string;
  beforeActiveCount: number;
  beforeTotalCount: number;
  newlyAssignedCount: number;
  afterActiveCount: number;
  afterTotalCount: number;
}

export type BulkAssignmentJobStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'partially_completed'
  | 'failed';

export interface BulkAssignmentReport {
  runId: string;
  jobId?: string;
  jobStatus?: BulkAssignmentJobStatus;
  verified?: boolean;
  executedAt: string;
  dryRun: boolean;
  initiatedBy: BulkAssignInitiator;
  totalClientDocsScanned: number;
  totalGenuineClients: number;
  previouslyUnassignedCount: number;
  newlyAssignedCount: number;
  remainingUnassignedCount: number;
  alreadyAssignedProtectedCount: number;
  activeCounsellorsCount: number;
  totalBatches?: number;
  completedBatches?: number;
  perCounsellorBreakdown: CounsellorBreakdownEntry[];
  skippedSummary: {
    alreadyAssignedActive: number;
    testOrProbeOrScanner: number;
    demo: number;
    deleted: number;
    invalid: number;
    duplicate: number;
    historicalCompletedPreserved: number;
    alreadyAssignedConcurrently: number;
  };
  skippedRecords: SkippedRecordEntry[];
  message: string;
}

export interface BulkAssignmentPlanItem {
  docId: string;
  clientId: string;
  clientName: string;
  isCompleted: boolean;
  previousCounsellorId: string;
  previousCounsellorAuthUid: string;
  previousCounsellorName: string;
  isOrphanReassign: boolean;
  targetCounsellorId: string;
}

export interface StoredCounsellorSnapshot {
  id: string;
  authUid: string;
  name: string;
  email: string;
  phone: string;
  whatsappNumber: string;
  beforeActiveCount: number;
  beforeTotalCount: number;
}

export interface BulkAssignmentJobRecord {
  jobId: string;
  status: BulkAssignmentJobStatus;
  verified: boolean;
  initiatedBy: BulkAssignInitiator;
  startedAt: string;
  updatedAt: string;
  completedAt?: string | null;
  batchSize: number;
  totalBatches: number;
  completedBatches: number;
  nextIndex: number;
  totalClientDocsScanned: number;
  totalGenuineClients: number;
  previouslyUnassignedCount: number;
  processedCount: number;
  successCount: number;
  skippedCount: number;
  failureCount: number;
  alreadyAssignedProtectedCount: number;
  activeCounsellorsCount: number;
  eligibleCounsellors: StoredCounsellorSnapshot[];
  planItems: BulkAssignmentPlanItem[];
  assignedByCounsellorCounts: Record<string, number>;
  sampleAssignedIdsByCounsellor: Record<string, string[]>;
  lastCommittedCounsellorId?: string | null;
  lastCommittedCounsellorName?: string | null;
  lastError?: string | null;
  skippedSummary: BulkAssignmentReport['skippedSummary'];
  skippedRecords: SkippedRecordEntry[];
  failedRecords: Array<{ clientId: string; error: string }>;
  finalReport?: BulkAssignmentReport | null;
}

export interface BulkAssignmentJobSummary {
  jobId: string;
  status: BulkAssignmentJobStatus;
  verified: boolean;
  initiatedBy: BulkAssignInitiator;
  startedAt: string;
  updatedAt: string;
  completedAt?: string | null;
  batchSize: number;
  totalBatches: number;
  completedBatches: number;
  nextIndex: number;
  previouslyUnassignedCount: number;
  processedCount: number;
  successCount: number;
  skippedCount: number;
  failureCount: number;
  lastError?: string | null;
}

interface ScannedClientDoc {
  docId: string;
  ref: DocumentReference;
  data: Record<string, any>;
  clientId: string;
  clientName: string;
  isCompleted: boolean;
}

interface ComputedAuditAndPlan {
  runId: string;
  executedAt: string;
  totalClientDocsScanned: number;
  totalGenuineClients: number;
  previouslyUnassignedCount: number;
  alreadyAssignedProtectedCount: number;
  eligibleCounsellors: EligibleCounsellor[];
  counsellorSnapshots: StoredCounsellorSnapshot[];
  planItems: BulkAssignmentPlanItem[];
  previewBreakdown: CounsellorBreakdownEntry[];
  skippedSummary: BulkAssignmentReport['skippedSummary'];
  skippedRecords: SkippedRecordEntry[];
}

const DEFAULT_BATCH_SIZE = 50;
const LOCK_TTL_MS = 180_000;
const MAX_SKIPPED_RECORD_DETAILS = 400;

const EMPTY_COUNSELLOR_SENTINELS = new Set([
  '',
  'none',
  'unassigned',
  'null',
  'undefined',
  'n/a',
  'na',
]);

function normalizeCounsellorRef(val: unknown): string {
  const s = String(val || '').trim();
  if (EMPTY_COUNSELLOR_SENTINELS.has(s.toLowerCase())) {
    return '';
  }
  return s;
}

function buildEligibleLookup(eligible: EligibleCounsellor[]): Map<string, EligibleCounsellor> {
  const map = new Map<string, EligibleCounsellor>();
  for (const c of eligible) {
    map.set(c.id, c);
    if (c.authUid) {
      map.set(c.authUid, c);
    }
  }
  return map;
}

function toJobSummary(job: BulkAssignmentJobRecord): BulkAssignmentJobSummary {
  return {
    jobId: job.jobId,
    status: job.status,
    verified: Boolean(job.verified),
    initiatedBy: job.initiatedBy,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt ?? null,
    batchSize: job.batchSize,
    totalBatches: job.totalBatches,
    completedBatches: job.completedBatches,
    nextIndex: job.nextIndex,
    previouslyUnassignedCount: job.previouslyUnassignedCount,
    processedCount: job.processedCount,
    successCount: job.successCount,
    skippedCount: job.skippedCount,
    failureCount: job.failureCount,
    lastError: job.lastError ?? null,
  };
}

function pickBalancedCounsellor(
  counsellors: EligibleCounsellor[],
  stateById: Map<
    string,
    {
      activeCount: number;
      totalCount: number;
      newlyAssignedCount: number;
    }
  >,
  preferActiveMetric: boolean,
  lastCursorId: string | null
): EligibleCounsellor {
  const sorted = [...counsellors].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let bestMetric = Infinity;
  for (const c of sorted) {
    const st = stateById.get(c.id)!;
    const primary = preferActiveMetric ? st.activeCount : st.totalCount;
    if (primary < bestMetric) bestMetric = primary;
  }

  let candidates = sorted.filter((c) => {
    const st = stateById.get(c.id)!;
    return (preferActiveMetric ? st.activeCount : st.totalCount) === bestMetric;
  });

  // Secondary metric tie-break (totalCount if balancing active, or activeCount if balancing completed)
  let bestSecondary = Infinity;
  for (const c of candidates) {
    const st = stateById.get(c.id)!;
    const secondary = preferActiveMetric ? st.totalCount : st.activeCount;
    if (secondary < bestSecondary) bestSecondary = secondary;
  }
  candidates = candidates.filter((c) => {
    const st = stateById.get(c.id)!;
    return (preferActiveMetric ? st.totalCount : st.activeCount) === bestSecondary;
  });

  // Tertiary tie-break: fewest assigned in this bulk batch so every eligible counsellor participates evenly
  let minBatch = Infinity;
  for (const c of candidates) {
    const st = stateById.get(c.id)!;
    if (st.newlyAssignedCount < minBatch) minBatch = st.newlyAssignedCount;
  }
  candidates = candidates.filter((c) => stateById.get(c.id)!.newlyAssignedCount === minBatch);

  if (!lastCursorId) {
    return candidates[0];
  }
  return candidates.find((c) => c.id > lastCursorId) || candidates[0];
}

async function computeAuthoritativeAuditAndPlan(params: {
  db: Firestore;
  adminAuth: Pick<Auth, 'getUser' | 'getUserByEmail'> | null;
  runId: string;
  executedAt: string;
}): Promise<ComputedAuditAndPlan> {
  const { db, adminAuth, runId, executedAt } = params;

  const [staffSnap, usersSnap, counterSnap, clientsSnap] = await Promise.all([
    db.collection('staff').get(),
    db.collection('users').get(),
    db.collection('settings').doc('counters').get(),
    db.collection('clients').get(),
  ]);

  const staffRecords: StaffCandidateRecord[] = [];
  staffSnap.forEach((docSnap) => {
    const d = docSnap.data() as StaffCandidateRecord;
    staffRecords.push({ ...d, id: d.id || docSnap.id });
  });

  const usersByUid = new Map<string, UserProfileRecord>();
  const usersByEmail = new Map<string, UserProfileRecord>();
  usersSnap.forEach((uSnap) => {
    const u = uSnap.data() as UserProfileRecord;
    const rec: UserProfileRecord = {
      ...u,
      id: u.id || uSnap.id,
      authUid: u.authUid || uSnap.id,
    };
    usersByUid.set(uSnap.id, rec);
    if (u.id && u.id !== uSnap.id) {
      usersByUid.set(u.id, rec);
    }
    const cleanEmail = String(u.email || '').trim().toLowerCase();
    if (cleanEmail) {
      usersByEmail.set(cleanEmail, rec);
    }
  });

  const resolvedAuthUidByStaffId = new Map<string, string>();
  const authStatusByUid = await checkCandidatesAuthStatus(adminAuth, staffRecords, resolvedAuthUidByStaffId);
  const eligibleCounsellors = resolveEligibleCounsellors(
    staffRecords,
    usersByUid,
    authStatusByUid,
    usersByEmail,
    resolvedAuthUidByStaffId
  );
  const eligibleByKey = buildEligibleLookup(eligibleCounsellors);
  const counterData = (counterSnap.exists ? counterSnap.data() : {}) as RoundRobinCounterState;

  const skippedSummary: BulkAssignmentReport['skippedSummary'] = {
    alreadyAssignedActive: 0,
    testOrProbeOrScanner: 0,
    demo: 0,
    deleted: 0,
    invalid: 0,
    duplicate: 0,
    historicalCompletedPreserved: 0,
    alreadyAssignedConcurrently: 0,
  };
  const skippedRecords: SkippedRecordEntry[] = [];

  const counsellorState = new Map<
    string,
    {
      beforeActiveCount: number;
      beforeTotalCount: number;
      activeCount: number;
      totalCount: number;
      newlyAssignedCount: number;
    }
  >();
  for (const c of eligibleCounsellors) {
    counsellorState.set(c.id, {
      beforeActiveCount: 0,
      beforeTotalCount: 0,
      activeCount: 0,
      totalCount: 0,
      newlyAssignedCount: 0,
    });
  }

  const rawDocs: Array<{
    docId: string;
    ref: DocumentReference;
    data: Record<string, any>;
    clientId: string;
    clientName: string;
    hasEligibleAssignee: boolean;
    regTs: number;
  }> = [];

  clientsSnap.forEach((docSnap) => {
    const data = docSnap.data() || {};
    const clientId = String(data.id || docSnap.id || '').trim();
    const clientName =
      String(data.fullName || `${data.firstName || ''} ${data.lastName || ''}`.trim()).trim() || clientId || docSnap.id;
    const cId = normalizeCounsellorRef(data.assignedCounsellorId);
    const cAuthUid = normalizeCounsellorRef(data.assignedCounsellorAuthUid);
    const hasEligibleAssignee = Boolean(eligibleByKey.get(cId) || eligibleByKey.get(cAuthUid));
    const regTs = new Date(data.createdAt || data.registeredAt || data.registrationDate || 0).getTime() || 0;

    rawDocs.push({
      docId: docSnap.id,
      ref: docSnap.ref,
      data,
      clientId,
      clientName,
      hasEligibleAssignee,
      regTs,
    });
  });

  rawDocs.sort((a, b) => {
    if (a.hasEligibleAssignee !== b.hasEligibleAssignee) {
      return a.hasEligibleAssignee ? -1 : 1;
    }
    if (a.regTs !== b.regTs) return a.regTs - b.regTs;
    return a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0;
  });

  const seenClientIds = new Set<string>();
  const seenAuthUids = new Set<string>();
  const unassignedClients: ScannedClientDoc[] = [];
  let totalGenuineClients = 0;

  for (const item of rawDocs) {
    const authResult = classifyClientAuthenticity(item.data, item.docId);
    if (!authResult.genuine) {
      const reason = authResult.reason || 'invalid';
      if (reason === 'test_or_probe' || reason === 'scanner') skippedSummary.testOrProbeOrScanner++;
      else if (reason === 'demo') skippedSummary.demo++;
      else if (reason === 'deleted') skippedSummary.deleted++;
      else skippedSummary.invalid++;

      if (skippedRecords.length < MAX_SKIPPED_RECORD_DETAILS) {
        skippedRecords.push({
          clientId: item.clientId || item.docId,
          clientName: item.clientName,
          reason,
          detail: authResult.detail || 'Non-genuine or invalid client record',
        });
      }
      continue;
    }

    const normAuthUid = String(item.data.authUid || '').trim();
    if (seenClientIds.has(item.clientId) || (normAuthUid && seenAuthUids.has(normAuthUid))) {
      skippedSummary.duplicate++;
      if (skippedRecords.length < MAX_SKIPPED_RECORD_DETAILS) {
        skippedRecords.push({
          clientId: item.clientId,
          clientName: item.clientName,
          reason: 'duplicate_client_record',
          detail: seenClientIds.has(item.clientId)
            ? `Duplicate client ID (${item.clientId})`
            : `Duplicate Firebase Auth UID (${normAuthUid})`,
        });
      }
      continue;
    }
    seenClientIds.add(item.clientId);
    if (normAuthUid) seenAuthUids.add(normAuthUid);

    totalGenuineClients++;

    const cId = normalizeCounsellorRef(item.data.assignedCounsellorId);
    const cAuthUid = normalizeCounsellorRef(item.data.assignedCounsellorAuthUid);
    const matchedCounsellor = eligibleByKey.get(cId) || eligibleByKey.get(cAuthUid) || null;
    const isCompleted = isClientCompletedOrClosed(item.data);

    if (matchedCounsellor) {
      skippedSummary.alreadyAssignedActive++;
      const st = counsellorState.get(matchedCounsellor.id)!;
      st.beforeTotalCount++;
      st.totalCount++;
      if (!isCompleted) {
        st.beforeActiveCount++;
        st.activeCount++;
      }
      continue;
    }

    const hasLegacyOrInactiveRef = Boolean(cId || cAuthUid);
    if (hasLegacyOrInactiveRef && isCompleted) {
      skippedSummary.historicalCompletedPreserved++;
      if (skippedRecords.length < MAX_SKIPPED_RECORD_DETAILS) {
        skippedRecords.push({
          clientId: item.clientId,
          clientName: item.clientName,
          reason: 'historical_completed_preserved',
          detail: `Completed/closed historical record referencing prior counsellor "${item.data.assignedCounsellorName || cId || cAuthUid}" preserved intact`,
        });
      }
      continue;
    }

    unassignedClients.push({
      docId: item.docId,
      ref: item.ref,
      data: item.data,
      clientId: item.clientId,
      clientName: item.clientName,
      isCompleted,
    });
  }

  const orderedUnassigned = [...unassignedClients].sort((a, b) => {
    if (a.isCompleted !== b.isCompleted) return a.isCompleted ? 1 : -1;
    const tsA = new Date(a.data.createdAt || a.data.registeredAt || a.data.registrationDate || 0).getTime() || 0;
    const tsB = new Date(b.data.createdAt || b.data.registeredAt || b.data.registrationDate || 0).getTime() || 0;
    if (tsA !== tsB) return tsA - tsB;
    return a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0;
  });

  const planItems: BulkAssignmentPlanItem[] = [];
  if (eligibleCounsellors.length > 0) {
    let cursorCounsellorId: string | null = counterData?.roundRobinLastCounsellorId || null;

    for (const cl of orderedUnassigned) {
      const target = pickBalancedCounsellor(
        eligibleCounsellors,
        counsellorState,
        !cl.isCompleted,
        cursorCounsellorId
      );

      const st = counsellorState.get(target.id)!;
      st.totalCount++;
      if (!cl.isCompleted) st.activeCount++;
      st.newlyAssignedCount++;
      cursorCounsellorId = target.id;

      const prevCId = normalizeCounsellorRef(cl.data.assignedCounsellorId);
      const prevCAuthUid = normalizeCounsellorRef(cl.data.assignedCounsellorAuthUid);
      const prevCName = String(cl.data.assignedCounsellorName || '').trim();
      const isOrphanReassign = Boolean(prevCId || prevCAuthUid);

      planItems.push({
        docId: cl.docId,
        clientId: cl.clientId,
        clientName: cl.clientName,
        isCompleted: cl.isCompleted,
        previousCounsellorId: prevCId,
        previousCounsellorAuthUid: prevCAuthUid,
        previousCounsellorName: prevCName || (isOrphanReassign ? 'Inactive / Removed Counsellor' : 'None (Unassigned)'),
        isOrphanReassign,
        targetCounsellorId: target.id,
      });
    }
  }

  const counsellorSnapshots: StoredCounsellorSnapshot[] = eligibleCounsellors.map((c) => {
    const st = counsellorState.get(c.id)!;
    return {
      id: c.id,
      authUid: c.authUid,
      name: c.name,
      email: c.email,
      phone: c.phone,
      whatsappNumber: c.whatsappNumber,
      beforeActiveCount: st.beforeActiveCount,
      beforeTotalCount: st.beforeTotalCount,
    };
  });

  const previewBreakdown: CounsellorBreakdownEntry[] = eligibleCounsellors.map((c) => {
    const st = counsellorState.get(c.id)!;
    return {
      counsellorId: c.id,
      authUid: c.authUid,
      name: c.name,
      email: c.email,
      beforeActiveCount: st.beforeActiveCount,
      beforeTotalCount: st.beforeTotalCount,
      newlyAssignedCount: st.newlyAssignedCount,
      afterActiveCount: st.activeCount,
      afterTotalCount: st.totalCount,
    };
  });

  return {
    runId,
    executedAt,
    totalClientDocsScanned: clientsSnap.size,
    totalGenuineClients,
    previouslyUnassignedCount: unassignedClients.length,
    alreadyAssignedProtectedCount: skippedSummary.alreadyAssignedActive,
    eligibleCounsellors,
    counsellorSnapshots,
    planItems,
    previewBreakdown,
    skippedSummary,
    skippedRecords,
  };
}

export async function getLatestBulkAssignmentJob(
  db: Firestore,
  specificJobId?: string
): Promise<{ latestJob: BulkAssignmentJobSummary | null; resumableJob: BulkAssignmentJobSummary | null; job?: BulkAssignmentJobRecord | null }> {
  if (specificJobId) {
    const snap = await db.collection('bulkAssignmentJobs').doc(specificJobId).get();
    if (!snap.exists) {
      return { latestJob: null, resumableJob: null, job: null };
    }
    const job = snap.data() as BulkAssignmentJobRecord;
    const summary = toJobSummary(job);
    const isResumable =
      job.status === 'running' ||
      job.status === 'partially_completed' ||
      job.status === 'pending' ||
      (job.status === 'failed' && job.processedCount < job.previouslyUnassignedCount);
    return {
      latestJob: summary,
      resumableJob: isResumable && !job.verified ? summary : null,
      job,
    };
  }

  const snap = await db
    .collection('bulkAssignmentJobs')
    .orderBy('startedAt', 'desc')
    .limit(5)
    .get();

  let latestJob: BulkAssignmentJobSummary | null = null;
  let resumableJob: BulkAssignmentJobSummary | null = null;

  snap.forEach((docSnap) => {
    const job = docSnap.data() as BulkAssignmentJobRecord;
    if (!job || !job.jobId) return;
    const summary = toJobSummary(job);
    if (!latestJob) {
      latestJob = summary;
    }
    const isIncomplete =
      !job.verified &&
      (job.status === 'running' ||
        job.status === 'partially_completed' ||
        job.status === 'pending' ||
        (job.status === 'failed' && job.processedCount > 0 && job.processedCount < job.previouslyUnassignedCount));
    if (!resumableJob && isIncomplete && job.previouslyUnassignedCount > 0) {
      resumableJob = summary;
    }
  });

  return { latestJob, resumableJob };
}

export async function previewBulkAssignmentPlan(params: {
  db: Firestore;
  adminAuth: Pick<Auth, 'getUser' | 'getUserByEmail'> | null;
  initiatedBy: BulkAssignInitiator;
}): Promise<{ report: BulkAssignmentReport; resumableJob: BulkAssignmentJobSummary | null; latestJob: BulkAssignmentJobSummary | null }> {
  const { db, adminAuth, initiatedBy } = params;
  const runId = `preview-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const executedAt = new Date().toISOString();

  const [audit, jobMeta] = await Promise.all([
    computeAuthoritativeAuditAndPlan({ db, adminAuth, runId, executedAt }),
    getLatestBulkAssignmentJob(db).catch(() => ({ latestJob: null, resumableJob: null })),
  ]);

  if (audit.eligibleCounsellors.length === 0) {
    return {
      report: {
        runId,
        executedAt,
        dryRun: true,
        verified: true,
        initiatedBy,
        totalClientDocsScanned: audit.totalClientDocsScanned,
        totalGenuineClients: audit.totalGenuineClients,
        previouslyUnassignedCount: audit.previouslyUnassignedCount,
        newlyAssignedCount: 0,
        remainingUnassignedCount: audit.previouslyUnassignedCount,
        alreadyAssignedProtectedCount: audit.alreadyAssignedProtectedCount,
        activeCounsellorsCount: 0,
        totalBatches: 0,
        completedBatches: 0,
        perCounsellorBreakdown: [],
        skippedSummary: audit.skippedSummary,
        skippedRecords: audit.skippedRecords,
        message: 'No eligible active counsellors found in Firebase. All unassigned clients were safely kept unassigned.',
      },
      resumableJob: jobMeta.resumableJob,
      latestJob: jobMeta.latestJob,
    };
  }

  const totalBatches = Math.ceil(audit.planItems.length / DEFAULT_BATCH_SIZE);

  return {
    report: {
      runId,
      executedAt,
      dryRun: true,
      verified: true,
      initiatedBy,
      totalClientDocsScanned: audit.totalClientDocsScanned,
      totalGenuineClients: audit.totalGenuineClients,
      previouslyUnassignedCount: audit.previouslyUnassignedCount,
      newlyAssignedCount: audit.planItems.length,
      remainingUnassignedCount: 0,
      alreadyAssignedProtectedCount: audit.alreadyAssignedProtectedCount,
      activeCounsellorsCount: audit.eligibleCounsellors.length,
      totalBatches,
      completedBatches: 0,
      perCounsellorBreakdown: audit.previewBreakdown,
      skippedSummary: audit.skippedSummary,
      skippedRecords: audit.skippedRecords,
      message:
        audit.planItems.length > 0
          ? `Preview ready: ${audit.planItems.length} unassigned genuine client(s) would be fairly distributed across ${audit.eligibleCounsellors.length} active counsellor(s) in ${totalBatches} resumable batch${totalBatches === 1 ? '' : 'es'}.`
          : 'All genuine clients already have active eligible counsellors assigned.',
    },
    resumableJob: jobMeta.resumableJob,
    latestJob: jobMeta.latestJob,
  };
}

async function acquireOrRefreshBulkLock(
  db: Firestore,
  jobId: string,
  initiatedBy: BulkAssignInitiator
): Promise<void> {
  const lockRef = db.collection('settings').doc('bulkAssignmentLock');
  const nowIso = new Date().toISOString();
  await db.runTransaction(async (tx) => {
    const lockSnap = await tx.get(lockRef);
    if (lockSnap.exists) {
      const lockData = lockSnap.data() || {};
      const expiresMs = lockData.expiresAt ? new Date(lockData.expiresAt).getTime() : 0;
      const activeRunId = String(lockData.runId || '');
      if (lockData.inProgress === true && expiresMs > Date.now() && activeRunId !== jobId) {
        throw new BulkAssignmentConflictError(
          `A bulk assignment job (${activeRunId || 'active'}) is already in progress, started by ${lockData.startedByEmail || 'a Super Admin'}. Resume that job or wait for it to finish.`
        );
      }
    }
    tx.set(
      lockRef,
      {
        inProgress: true,
        runId: jobId,
        startedAt: nowIso,
        expiresAt: new Date(Date.now() + LOCK_TTL_MS).toISOString(),
        startedByUid: initiatedBy.uid,
        startedByEmail: initiatedBy.email,
        startedByName: initiatedBy.name,
      },
      { merge: true }
    );
  });
}

async function releaseBulkLock(db: Firestore, jobId: string): Promise<void> {
  const lockRef = db.collection('settings').doc('bulkAssignmentLock');
  await lockRef
    .set(
      {
        inProgress: false,
        lastRunId: jobId,
        lastCompletedAt: new Date().toISOString(),
      },
      { merge: true }
    )
    .catch(() => {});
}

export async function startBulkAssignmentJob(params: {
  db: Firestore;
  adminAuth: Pick<Auth, 'getUser' | 'getUserByEmail'> | null;
  initiatedBy: BulkAssignInitiator;
  batchSize?: number;
}): Promise<{ job: BulkAssignmentJobSummary; completedImmediately?: boolean; report?: BulkAssignmentReport }> {
  const { db, adminAuth, initiatedBy } = params;
  const batchSize = Math.max(10, Math.min(100, params.batchSize || DEFAULT_BATCH_SIZE));
  const jobId = `bulk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = new Date().toISOString();

  await acquireOrRefreshBulkLock(db, jobId, initiatedBy);

  try {
    const audit = await computeAuthoritativeAuditAndPlan({
      db,
      adminAuth,
      runId: jobId,
      executedAt: startedAt,
    });

    // Edge case 1: zero eligible active counsellors
    if (audit.eligibleCounsellors.length === 0) {
      if (audit.previouslyUnassignedCount > 0) {
        const auditId = `aud-${jobId}`;
        await db.collection('auditLogs').doc(auditId).set({
          id: auditId,
          timestamp: startedAt,
          userId: initiatedBy.uid,
          userName: initiatedBy.name,
          userRole: 'Super Admin',
          action: 'BULK_AUTO_ASSIGN_NO_ACTIVE_COUNSELLORS',
          targetType: 'System',
          targetId: 'counsellors',
          details: `Bulk assignment halted by ${initiatedBy.name} (${initiatedBy.email}): 0 eligible active counsellors available for ${audit.previouslyUnassignedCount} unassigned genuine client(s). All records safely preserved.`,
        });
      }

      const emptyReport: BulkAssignmentReport = {
        runId: jobId,
        jobId,
        jobStatus: 'failed',
        verified: true,
        executedAt: startedAt,
        dryRun: false,
        initiatedBy,
        totalClientDocsScanned: audit.totalClientDocsScanned,
        totalGenuineClients: audit.totalGenuineClients,
        previouslyUnassignedCount: audit.previouslyUnassignedCount,
        newlyAssignedCount: 0,
        remainingUnassignedCount: audit.previouslyUnassignedCount,
        alreadyAssignedProtectedCount: audit.alreadyAssignedProtectedCount,
        activeCounsellorsCount: 0,
        totalBatches: 0,
        completedBatches: 0,
        perCounsellorBreakdown: [],
        skippedSummary: audit.skippedSummary,
        skippedRecords: audit.skippedRecords,
        message: 'No eligible active counsellors found in Firebase. All unassigned clients were safely kept unassigned.',
      };

      const jobRecord: BulkAssignmentJobRecord = {
        jobId,
        status: 'failed',
        verified: true,
        initiatedBy,
        startedAt,
        updatedAt: startedAt,
        completedAt: startedAt,
        batchSize,
        totalBatches: 0,
        completedBatches: 0,
        nextIndex: 0,
        totalClientDocsScanned: audit.totalClientDocsScanned,
        totalGenuineClients: audit.totalGenuineClients,
        previouslyUnassignedCount: audit.previouslyUnassignedCount,
        processedCount: 0,
        successCount: 0,
        skippedCount: 0,
        failureCount: 0,
        alreadyAssignedProtectedCount: audit.alreadyAssignedProtectedCount,
        activeCounsellorsCount: 0,
        eligibleCounsellors: [],
        planItems: [],
        assignedByCounsellorCounts: {},
        sampleAssignedIdsByCounsellor: {},
        lastError: emptyReport.message,
        skippedSummary: audit.skippedSummary,
        skippedRecords: audit.skippedRecords,
        failedRecords: [],
        finalReport: emptyReport,
      };
      await db.collection('bulkAssignmentJobs').doc(jobId).set(jobRecord);
      await releaseBulkLock(db, jobId);

      return { job: toJobSummary(jobRecord), completedImmediately: true, report: emptyReport };
    }

    // Edge case 2: zero unassigned clients to process
    if (audit.planItems.length === 0) {
      const zeroReport: BulkAssignmentReport = {
        runId: jobId,
        jobId,
        jobStatus: 'completed',
        verified: true,
        executedAt: startedAt,
        dryRun: false,
        initiatedBy,
        totalClientDocsScanned: audit.totalClientDocsScanned,
        totalGenuineClients: audit.totalGenuineClients,
        previouslyUnassignedCount: 0,
        newlyAssignedCount: 0,
        remainingUnassignedCount: 0,
        alreadyAssignedProtectedCount: audit.alreadyAssignedProtectedCount,
        activeCounsellorsCount: audit.eligibleCounsellors.length,
        totalBatches: 0,
        completedBatches: 0,
        perCounsellorBreakdown: audit.previewBreakdown,
        skippedSummary: audit.skippedSummary,
        skippedRecords: audit.skippedRecords,
        message: 'No eligible unassigned clients required assignment.',
      };

      const jobRecord: BulkAssignmentJobRecord = {
        jobId,
        status: 'completed',
        verified: true,
        initiatedBy,
        startedAt,
        updatedAt: startedAt,
        completedAt: startedAt,
        batchSize,
        totalBatches: 0,
        completedBatches: 0,
        nextIndex: 0,
        totalClientDocsScanned: audit.totalClientDocsScanned,
        totalGenuineClients: audit.totalGenuineClients,
        previouslyUnassignedCount: 0,
        processedCount: 0,
        successCount: 0,
        skippedCount: 0,
        failureCount: 0,
        alreadyAssignedProtectedCount: audit.alreadyAssignedProtectedCount,
        activeCounsellorsCount: audit.eligibleCounsellors.length,
        eligibleCounsellors: audit.counsellorSnapshots,
        planItems: [],
        assignedByCounsellorCounts: {},
        sampleAssignedIdsByCounsellor: {},
        skippedSummary: audit.skippedSummary,
        skippedRecords: audit.skippedRecords,
        failedRecords: [],
        finalReport: zeroReport,
      };
      await db.collection('bulkAssignmentJobs').doc(jobId).set(jobRecord);
      await releaseBulkLock(db, jobId);

      return { job: toJobSummary(jobRecord), completedImmediately: true, report: zeroReport };
    }

    const totalBatches = Math.ceil(audit.planItems.length / batchSize);
    const initialAssignedCounts: Record<string, number> = {};
    const initialSamples: Record<string, string[]> = {};
    for (const c of audit.counsellorSnapshots) {
      initialAssignedCounts[c.id] = 0;
      initialSamples[c.id] = [];
    }

    const jobRecord: BulkAssignmentJobRecord = {
      jobId,
      status: 'running',
      verified: false,
      initiatedBy,
      startedAt,
      updatedAt: startedAt,
      completedAt: null,
      batchSize,
      totalBatches,
      completedBatches: 0,
      nextIndex: 0,
      totalClientDocsScanned: audit.totalClientDocsScanned,
      totalGenuineClients: audit.totalGenuineClients,
      previouslyUnassignedCount: audit.previouslyUnassignedCount,
      processedCount: 0,
      successCount: 0,
      skippedCount: 0,
      failureCount: 0,
      alreadyAssignedProtectedCount: audit.alreadyAssignedProtectedCount,
      activeCounsellorsCount: audit.eligibleCounsellors.length,
      eligibleCounsellors: audit.counsellorSnapshots,
      planItems: audit.planItems,
      assignedByCounsellorCounts: initialAssignedCounts,
      sampleAssignedIdsByCounsellor: initialSamples,
      lastCommittedCounsellorId: null,
      lastCommittedCounsellorName: null,
      lastError: null,
      skippedSummary: audit.skippedSummary,
      skippedRecords: audit.skippedRecords,
      failedRecords: [],
      finalReport: null,
    };

    await db.collection('bulkAssignmentJobs').doc(jobId).set(jobRecord);
    return { job: toJobSummary(jobRecord), completedImmediately: false };
  } catch (err) {
    await releaseBulkLock(db, jobId);
    throw err;
  }
}

export async function stepBulkAssignmentJob(params: {
  db: Firestore;
  initiatedBy: BulkAssignInitiator;
  jobId: string;
}): Promise<{
  job: BulkAssignmentJobSummary;
  hasMore: boolean;
  batchAssignedCount: number;
  batchSkippedCount: number;
  report?: BulkAssignmentReport;
}> {
  const { db, initiatedBy, jobId } = params;
  const jobRef = db.collection('bulkAssignmentJobs').doc(jobId);
  const jobSnap = await jobRef.get();

  if (!jobSnap.exists) {
    throw new BulkAssignmentNotFoundError(`Bulk assignment job "${jobId}" was not found.`);
  }

  const job = jobSnap.data() as BulkAssignmentJobRecord;
  if (job.verified && job.status === 'completed' && job.finalReport) {
    return {
      job: toJobSummary(job),
      hasMore: false,
      batchAssignedCount: 0,
      batchSkippedCount: 0,
      report: job.finalReport,
    };
  }

  await acquireOrRefreshBulkLock(db, jobId, initiatedBy);

  const startIdx = Math.max(0, job.nextIndex || 0);
  const chunk = (job.planItems || []).slice(startIdx, startIdx + (job.batchSize || DEFAULT_BATCH_SIZE));

  if (chunk.length === 0) {
    return {
      job: toJobSummary(job),
      hasMore: false,
      batchAssignedCount: 0,
      batchSkippedCount: 0,
    };
  }

  const eligibleByKey = new Map<string, StoredCounsellorSnapshot>();
  for (const c of job.eligibleCounsellors || []) {
    eligibleByKey.set(c.id, c);
    if (c.authUid) eligibleByKey.set(c.authUid, c);
  }

  try {
    const chunkResult = await db.runTransaction(async (tx) => {
      const refs = chunk.map((p) => db.collection('clients').doc(p.docId));
      const snaps = await tx.getAll(...refs);
      const nowChunk = new Date().toISOString();
      const committedItems: Array<{ clientId: string; target: StoredCounsellorSnapshot }> = [];
      const skippedInTx: SkippedRecordEntry[] = [];

      snaps.forEach((snap, idx) => {
        const item = chunk[idx];
        if (!snap.exists) {
          skippedInTx.push({
            clientId: item.clientId,
            clientName: item.clientName,
            reason: 'invalid',
            detail: 'Client document no longer exists during transaction',
          });
          return;
        }

        const liveData = snap.data() || {};
        const liveCId = normalizeCounsellorRef(liveData.assignedCounsellorId);
        const liveCAuthUid = normalizeCounsellorRef(liveData.assignedCounsellorAuthUid);
        const alreadyValid = Boolean(eligibleByKey.get(liveCId) || eligibleByKey.get(liveCAuthUid));

        if (alreadyValid) {
          skippedInTx.push({
            clientId: item.clientId,
            clientName: item.clientName,
            reason: 'already_assigned_concurrently',
            detail: `Client was already assigned to ${liveData.assignedCounsellorName || liveCId} before batch commit`,
          });
          return;
        }

        const target = eligibleByKey.get(item.targetCounsellorId);
        if (!target) {
          skippedInTx.push({
            clientId: item.clientId,
            clientName: item.clientName,
            reason: 'invalid',
            detail: `Target counsellor snapshot (${item.targetCounsellorId}) missing from job plan`,
          });
          return;
        }

        const note = item.isOrphanReassign
          ? `Bulk workload-balanced reassignment from inactive/removed counsellor (${item.previousCounsellorName}) by ${initiatedBy.name}`
          : `Bulk workload-balanced automatic assignment to active counsellor by ${initiatedBy.name}`;

        // Update strictly assignment fields — never modify assessments, case notes, biodata, or IDs
        tx.update(snap.ref, {
          assignedCounsellorId: target.id,
          assignedCounsellorAuthUid: target.authUid,
          assignedCounsellorName: target.name,
          assignedCounsellorPhone: target.phone,
          assignedCounsellorWhatsApp: target.whatsappNumber,
          assignmentStatus: item.isOrphanReassign ? 'reassigned' : 'assigned',
          assignmentUpdatedAt: nowChunk,
          assignmentNote: note,
          lastActivityDate: nowChunk,
        });

        const safeClientId = item.clientId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const asgnId = `asgn-${jobId}-${safeClientId}`;
        tx.set(db.collection('counsellorAssignments').doc(asgnId), {
          id: asgnId,
          clientId: item.clientId,
          clientName: item.clientName,
          previousCounsellorId: item.previousCounsellorId,
          previousCounsellorAuthUid: item.previousCounsellorAuthUid,
          previousCounsellorName: item.previousCounsellorName,
          newCounsellorId: target.id,
          newCounsellorAuthUid: target.authUid,
          newCounsellorName: target.name,
          changedById: initiatedBy.uid,
          changedByName: initiatedBy.name,
          changedAt: nowChunk,
          reason: note,
        });

        committedItems.push({ clientId: item.clientId, target });
      });

      return { committedItems, skippedInTx };
    });

    const assignedCounts = { ...(job.assignedByCounsellorCounts || {}) };
    const samples = { ...(job.sampleAssignedIdsByCounsellor || {}) };
    let lastCounsellorId = job.lastCommittedCounsellorId || null;
    let lastCounsellorName = job.lastCommittedCounsellorName || null;

    for (const cItem of chunkResult.committedItems) {
      const cid = cItem.target.id;
      assignedCounts[cid] = (assignedCounts[cid] || 0) + 1;
      const existingSamples = Array.isArray(samples[cid]) ? [...samples[cid]] : [];
      if (existingSamples.length < 5 && !existingSamples.includes(cItem.clientId)) {
        existingSamples.push(cItem.clientId);
      }
      samples[cid] = existingSamples;
      lastCounsellorId = cItem.target.id;
      lastCounsellorName = cItem.target.name;
    }

    const updatedSkippedSummary = { ...job.skippedSummary };
    const updatedSkippedRecords = [...(job.skippedRecords || [])];

    for (const sk of chunkResult.skippedInTx) {
      if (sk.reason === 'already_assigned_concurrently') {
        updatedSkippedSummary.alreadyAssignedConcurrently++;
      } else {
        updatedSkippedSummary.invalid++;
      }
      if (updatedSkippedRecords.length < MAX_SKIPPED_RECORD_DETAILS) {
        updatedSkippedRecords.push(sk);
      }
    }

    const nextIndex = startIdx + chunk.length;
    const completedBatches = (job.completedBatches || 0) + 1;
    const successCount = (job.successCount || 0) + chunkResult.committedItems.length;
    const skippedCount = (job.skippedCount || 0) + chunkResult.skippedInTx.length;
    const processedCount = nextIndex;
    const updatedAt = new Date().toISOString();
    const hasMore = nextIndex < (job.planItems || []).length;

    const patch: Partial<BulkAssignmentJobRecord> = {
      status: 'running',
      updatedAt,
      nextIndex,
      completedBatches,
      processedCount,
      successCount,
      skippedCount,
      assignedByCounsellorCounts: assignedCounts,
      sampleAssignedIdsByCounsellor: samples,
      lastCommittedCounsellorId: lastCounsellorId,
      lastCommittedCounsellorName: lastCounsellorName,
      lastError: null,
      skippedSummary: updatedSkippedSummary,
      skippedRecords: updatedSkippedRecords,
    };

    await jobRef.set(patch, { merge: true });

    const mergedJob: BulkAssignmentJobRecord = {
      ...job,
      ...patch,
    };

    return {
      job: toJobSummary(mergedJob),
      hasMore,
      batchAssignedCount: chunkResult.committedItems.length,
      batchSkippedCount: chunkResult.skippedInTx.length,
    };
  } catch (err: any) {
    const errMsg = err?.message || 'Batch transaction failed';
    await jobRef
      .set(
        {
          status: (job.successCount || 0) > 0 ? 'partially_completed' : 'failed',
          updatedAt: new Date().toISOString(),
          lastError: errMsg,
        },
        { merge: true }
      )
      .catch(() => {});
    throw err;
  }
}

export async function finalizeBulkAssignmentJob(params: {
  db: Firestore;
  initiatedBy: BulkAssignInitiator;
  jobId: string;
}): Promise<{ job: BulkAssignmentJobSummary; report: BulkAssignmentReport }> {
  const { db, initiatedBy, jobId } = params;
  const jobRef = db.collection('bulkAssignmentJobs').doc(jobId);
  const jobSnap = await jobRef.get();

  if (!jobSnap.exists) {
    throw new BulkAssignmentNotFoundError(`Bulk assignment job "${jobId}" was not found.`);
  }

  const job = jobSnap.data() as BulkAssignmentJobRecord;
  if (job.verified && job.status === 'completed' && job.finalReport) {
    await releaseBulkLock(db, jobId);
    return { job: toJobSummary(job), report: job.finalReport };
  }

  const eligibleSnapshots = job.eligibleCounsellors || [];
  const eligibleByKey = new Map<string, StoredCounsellorSnapshot>();
  for (const c of eligibleSnapshots) {
    eligibleByKey.set(c.id, c);
    if (c.authUid) eligibleByKey.set(c.authUid, c);
  }

  // Independent authoritative post-run verification directly from Firestore /clients
  const [postClientsSnap, counterSnap] = await Promise.all([
    db
      .collection('clients')
      .select(
        'id',
        'authUid',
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
        'phone',
        'createdAt',
        'registeredAt',
        'registrationDate'
      )
      .get(),
    db.collection('settings').doc('counters').get(),
  ]);

  const counterData = (counterSnap.exists ? counterSnap.data() : {}) as RoundRobinCounterState;

  const verifiedAfterActive = new Map<string, number>();
  const verifiedAfterTotal = new Map<string, number>();
  for (const c of eligibleSnapshots) {
    verifiedAfterActive.set(c.id, 0);
    verifiedAfterTotal.set(c.id, 0);
  }

  const postDocs: Array<{
    docId: string;
    data: Record<string, any>;
    clientId: string;
    hasEligibleAssignee: boolean;
    regTs: number;
  }> = [];

  postClientsSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    const cid = String(d.id || docSnap.id || '').trim();
    const cId = normalizeCounsellorRef(d.assignedCounsellorId);
    const cAuthUid = normalizeCounsellorRef(d.assignedCounsellorAuthUid);
    const hasEligibleAssignee = Boolean(eligibleByKey.get(cId) || eligibleByKey.get(cAuthUid));
    const regTs = new Date(d.createdAt || d.registeredAt || d.registrationDate || 0).getTime() || 0;
    postDocs.push({
      docId: docSnap.id,
      data: d,
      clientId: cid,
      hasEligibleAssignee,
      regTs,
    });
  });

  postDocs.sort((a, b) => {
    if (a.hasEligibleAssignee !== b.hasEligibleAssignee) {
      return a.hasEligibleAssignee ? -1 : 1;
    }
    if (a.regTs !== b.regTs) return a.regTs - b.regTs;
    return a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0;
  });

  let remainingUnassignedCount = 0;
  const postSeenIds = new Set<string>();
  const postSeenUids = new Set<string>();

  for (const item of postDocs) {
    const d = item.data;
    if (!classifyClientAuthenticity(d, item.docId).genuine) continue;
    const cid = item.clientId;
    const uid = String(d.authUid || '').trim();
    if (postSeenIds.has(cid) || (uid && postSeenUids.has(uid))) continue;
    postSeenIds.add(cid);
    if (uid) postSeenUids.add(uid);

    const assignedId = normalizeCounsellorRef(d.assignedCounsellorId);
    const assignedUid = normalizeCounsellorRef(d.assignedCounsellorAuthUid);
    const matched = eligibleByKey.get(assignedId) || eligibleByKey.get(assignedUid) || null;
    const completed = isClientCompletedOrClosed(d);

    if (matched) {
      verifiedAfterTotal.set(matched.id, (verifiedAfterTotal.get(matched.id) ?? 0) + 1);
      if (!completed) {
        verifiedAfterActive.set(matched.id, (verifiedAfterActive.get(matched.id) ?? 0) + 1);
      }
    } else if (!assignedId && !assignedUid) {
      remainingUnassignedCount++;
    } else if (!completed) {
      remainingUnassignedCount++;
    }
  }

  const finalNow = new Date().toISOString();
  const finalBatch = db.batch();
  const assignedCounts = job.assignedByCounsellorCounts || {};
  const sampleMap = job.sampleAssignedIdsByCounsellor || {};

  const perCounsellorBreakdown: CounsellorBreakdownEntry[] = eligibleSnapshots.map((c) => {
    const newlyAssigned = assignedCounts[c.id] || 0;
    const samples = Array.isArray(sampleMap[c.id]) ? sampleMap[c.id] : [];
    const afterActive = verifiedAfterActive.get(c.id) ?? c.beforeActiveCount;
    const afterTotal = verifiedAfterTotal.get(c.id) ?? c.beforeTotalCount;

    finalBatch.set(
      db.collection('staff').doc(c.id),
      { assignedClientsCount: afterActive },
      { merge: true }
    );

    if (newlyAssigned > 0) {
      const sampleIds = samples.slice(0, 5).join(', ');
      const extraSuffix = newlyAssigned > samples.slice(0, 5).length ? ` and ${newlyAssigned - samples.slice(0, 5).length} more` : '';
      const notifId = `notif-${jobId}-${c.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      finalBatch.set(db.collection('notifications').doc(notifId), {
        id: notifId,
        clientId: samples[0] || 'BULK',
        clientName: `${newlyAssigned} Client${newlyAssigned === 1 ? '' : 's'} Assigned`,
        channel: 'Dashboard',
        recipient: c.email,
        recipientTarget: c.authUid || c.id,
        recipientUserId: c.authUid || c.id,
        counsellorId: c.id,
        counsellorAuthUid: c.authUid || c.id,
        counsellorName: c.name,
        subject: `Bulk Client Assignment: ${newlyAssigned} Client${newlyAssigned === 1 ? '' : 's'} Assigned`,
        messageBody: `You have been assigned ${newlyAssigned} previously unassigned client${newlyAssigned === 1 ? '' : 's'}${sampleIds ? ` (${sampleIds}${extraSuffix})` : ''} to balance caseloads across active counsellors.`,
        triggerType: 'Bulk Client Assignment',
        status: 'Sent',
        scheduledFor: finalNow,
        sentAt: finalNow,
        isRead: false,
        readBy: [],
      });
    }

    return {
      counsellorId: c.id,
      authUid: c.authUid,
      name: c.name,
      email: c.email,
      beforeActiveCount: c.beforeActiveCount,
      beforeTotalCount: c.beforeTotalCount,
      newlyAssignedCount: newlyAssigned,
      afterActiveCount: afterActive,
      afterTotalCount: afterTotal,
    };
  });

  const totalCommittedCount = job.successCount || 0;
  if (job.lastCommittedCounsellorId && totalCommittedCount > 0) {
    const nextRRCount =
      (typeof counterData?.roundRobinAssignedCount === 'number'
        ? counterData.roundRobinAssignedCount
        : 0) + totalCommittedCount;
    finalBatch.set(
      db.collection('settings').doc('counters'),
      {
        roundRobinLastCounsellorId: job.lastCommittedCounsellorId,
        roundRobinLastCounsellorName: job.lastCommittedCounsellorName || '',
        roundRobinAssignedCount: nextRRCount,
        roundRobinLastAssignedAt: finalNow,
        lastBulkAssignmentAt: finalNow,
        lastBulkAssignmentRunId: jobId,
        updatedAt: finalNow,
      },
      { merge: true }
    );
  }

  const breakdownSummaryText = perCounsellorBreakdown
    .map(
      (b) =>
        `${b.name}: ${b.beforeActiveCount} -> ${b.afterActiveCount} active (+${b.newlyAssignedCount}, total ${b.afterTotalCount})`
    )
    .join('; ');

  const auditId = `aud-${jobId}`;
  finalBatch.set(db.collection('auditLogs').doc(auditId), {
    id: auditId,
    timestamp: finalNow,
    userId: initiatedBy.uid,
    userName: initiatedBy.name,
    userRole: 'Super Admin',
    action: 'BULK_AUTO_ASSIGN_CLIENTS',
    targetType: 'System',
    targetId: jobId,
    details: `Super Admin ${initiatedBy.name} (${initiatedBy.email}) executed bulk automatic assignment: ${totalCommittedCount} of ${job.previouslyUnassignedCount} unassigned genuine client(s) assigned across ${eligibleSnapshots.length} active counsellor(s). Remaining unassigned verified from Firestore: ${remainingUnassignedCount}. Distribution: ${breakdownSummaryText || 'None'}.`,
  });

  await finalBatch.commit();

  const finalStatus: BulkAssignmentJobStatus =
    remainingUnassignedCount === 0 && (job.failureCount || 0) === 0
      ? 'completed'
      : 'partially_completed';

  const report: BulkAssignmentReport = {
    runId: jobId,
    jobId,
    jobStatus: finalStatus,
    verified: true,
    executedAt: finalNow,
    dryRun: false,
    initiatedBy: job.initiatedBy || initiatedBy,
    totalClientDocsScanned: job.totalClientDocsScanned,
    totalGenuineClients: job.totalGenuineClients,
    previouslyUnassignedCount: job.previouslyUnassignedCount,
    newlyAssignedCount: totalCommittedCount,
    remainingUnassignedCount,
    alreadyAssignedProtectedCount: job.alreadyAssignedProtectedCount,
    activeCounsellorsCount: eligibleSnapshots.length,
    totalBatches: job.totalBatches,
    completedBatches: job.completedBatches,
    perCounsellorBreakdown,
    skippedSummary: job.skippedSummary,
    skippedRecords: job.skippedRecords,
    message:
      totalCommittedCount > 0
        ? `Verified in Firestore: assigned ${totalCommittedCount} client${totalCommittedCount === 1 ? '' : 's'} fairly across ${eligibleSnapshots.length} active counsellor${eligibleSnapshots.length === 1 ? '' : 's'}. Remaining unassigned: ${remainingUnassignedCount}.`
        : remainingUnassignedCount === 0
          ? 'Verified in Firestore: all eligible unassigned clients are now assigned.'
          : `Bulk assignment finalized with ${remainingUnassignedCount} remaining unassigned client(s).`,
  };

  await jobRef.set(
    {
      status: finalStatus,
      verified: true,
      completedAt: finalNow,
      updatedAt: finalNow,
      finalReport: report,
    },
    { merge: true }
  );

  await releaseBulkLock(db, jobId);

  const updatedJob: BulkAssignmentJobRecord = {
    ...job,
    status: finalStatus,
    verified: true,
    completedAt: finalNow,
    updatedAt: finalNow,
    finalReport: report,
  };

  return {
    job: toJobSummary(updatedJob),
    report,
  };
}

/**
 * Authoritative, concurrency-safe, idempotent server-side bulk assignment engine.
 * Supports single-call full execution as well as the checkpointed resumable job lifecycle
 * (`previewBulkAssignmentPlan`, `startBulkAssignmentJob`, `stepBulkAssignmentJob`, `finalizeBulkAssignmentJob`).
 */
export async function executeBulkAssignUnassignedClients(params: {
  db: Firestore;
  adminAuth: Pick<Auth, 'getUser' | 'getUserByEmail'> | null;
  initiatedBy: BulkAssignInitiator;
  dryRun?: boolean;
}): Promise<BulkAssignmentReport> {
  const { db, adminAuth, initiatedBy, dryRun = false } = params;

  if (dryRun) {
    const preview = await previewBulkAssignmentPlan({ db, adminAuth, initiatedBy });
    return preview.report;
  }

  const started = await startBulkAssignmentJob({ db, adminAuth, initiatedBy });
  if (started.completedImmediately && started.report) {
    return started.report;
  }

  let hasMore = true;
  while (hasMore) {
    const stepRes = await stepBulkAssignmentJob({
      db,
      initiatedBy,
      jobId: started.job.jobId,
    });
    hasMore = stepRes.hasMore;
  }

  const finalized = await finalizeBulkAssignmentJob({
    db,
    initiatedBy,
    jobId: started.job.jobId,
  });
  return finalized.report;
}
