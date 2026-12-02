import {
  Client,
  ClientStatus,
  FormDefinition,
  WorkflowStage,
  AssessmentSubmission,
  CaseNote,
  StaffUser,
  NotificationLog,
  AuditLogEntry,
  ScoringRange,
  CounsellorAssignmentHistory,
  AssessmentAccessMode,
} from '../types';
import {
  INITIAL_CLIENTS,
  INITIAL_FORMS,
  INITIAL_WORKFLOW_STAGES,
  INITIAL_SUBMISSIONS,
  INITIAL_CASE_NOTES,
  INITIAL_STAFF,
  INITIAL_NOTIFICATIONS,
  INITIAL_AUDIT_LOGS,
  INITIAL_ASSIGNMENTS,
} from '../data/demoData';
import { authService, AuthUser } from './authService';
import { auth, db, isFirebaseConfigured } from '../lib/firebase';
import { resolveApiUrl, describeApiTarget } from '../lib/apiClient';
import {
  doc,
  updateDoc,
  deleteDoc,
  collection,
  addDoc,
  setDoc,
  getDoc,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  query,
  where,
  limit,
  serverTimestamp,
  writeBatch,
  runTransaction,
} from 'firebase/firestore';
import { perfMonitor } from '../utils/perfMonitor';
import { monitoringService, OperationType } from './monitoringService';
import {
  isStaffCounsellorEligible,
  matchesCounsellorIdentity,
  normalizeClientRecord,
  resolveEligibleCounsellorsClientSide,
  selectNextRoundRobinCounsellor,
  selectWorkloadBalancedRoundRobinCounsellor,
} from '../utils/roundRobinSelector';

export interface BulkAssignmentSkippedRecord {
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

export interface BulkAssignmentCounsellorBreakdown {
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

export interface BulkAssignmentJobSummary {
  jobId: string;
  status: BulkAssignmentJobStatus;
  verified: boolean;
  initiatedBy: { uid: string; name: string; email: string };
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

export interface BulkAssignmentReport {
  runId: string;
  jobId?: string;
  jobStatus?: BulkAssignmentJobStatus;
  verified?: boolean;
  executedAt: string;
  dryRun: boolean;
  initiatedBy: { uid: string; name: string; email: string };
  totalClientDocsScanned: number;
  totalGenuineClients: number;
  previouslyUnassignedCount: number;
  newlyAssignedCount: number;
  remainingUnassignedCount: number;
  alreadyAssignedProtectedCount: number;
  activeCounsellorsCount: number;
  totalBatches?: number;
  completedBatches?: number;
  perCounsellorBreakdown: BulkAssignmentCounsellorBreakdown[];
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
  skippedRecords: BulkAssignmentSkippedRecord[];
  message: string;
}

const STORAGE_KEYS = {
  CLIENTS: 'gamblepause_clients',
  FORMS: 'gamblepause_forms',
  WORKFLOWS: 'gamblepause_workflows',
  SUBMISSIONS: 'gamblepause_submissions',
  CASE_NOTES: 'gamblepause_case_notes',
  STAFF: 'gamblepause_staff',
  NOTIFICATIONS: 'gamblepause_notifications',
  AUDIT_LOGS: 'gamblepause_audit_logs',
  COUNSELLOR_ASSIGNMENTS: 'gamblepause_counsellor_assignments',
  SETTINGS: 'gamblepause_settings',
};

const TRANSIENT_FIRESTORE_CODES = new Set([
  'unavailable',
  'deadline-exceeded',
  'aborted',
  'resource-exhausted',
  'internal',
  'unknown',
]);

async function withFirestoreRetry<T>(
  operationName: string,
  fn: () => Promise<T>,
  options?: {
    retries?: number;
    delayMs?: number;
    timeoutMs?: number;
    path?: string | null;
    operationType?: OperationType;
  }
): Promise<T> {
  const maxRetries = options?.retries ?? 1;
  const delayMs = options?.delayMs ?? 450;
  const timeoutMs = options?.timeoutMs ?? 12000;
  const startedAt = Date.now();
  let lastError: any;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await Promise.race([
        fn(),
        new Promise<T>((_, reject) =>
          setTimeout(() => reject(new Error(`${operationName} timed out after ${timeoutMs}ms`)), timeoutMs)
        ),
      ]);
      const elapsed = Date.now() - startedAt;
      monitoringService.recordSlowOperation(operationName, elapsed);
      return result;
    } catch (err: any) {
      lastError = err;
      const code = String(err?.code || '').toLowerCase();
      const msg = String(err?.message || '').toLowerCase();
      const isNonRetryable =
        code.includes('permission-denied') ||
        code.includes('unauthenticated') ||
        code.includes('invalid-argument') ||
        code.includes('not-found') ||
        msg.includes('permission-denied');
      const isTransient =
        !isNonRetryable &&
        (TRANSIENT_FIRESTORE_CODES.has(code) ||
          msg.includes('timed out') ||
          msg.includes('network') ||
          msg.includes('offline') ||
          msg.includes('unavailable'));

      if (!isTransient || attempt >= maxRetries) {
        monitoringService.recordEvent(
          'firestore',
          'error',
          code ? `FS_${code.toUpperCase()}` : 'FS_OP_ERROR',
          err?.message || `${operationName} failed`,
          { path: options?.path ?? undefined, durationMs: Date.now() - startedAt }
        );
        throw err;
      }

      const expDelay = Math.round(delayMs * Math.pow(2, attempt) * (0.8 + Math.random() * 0.4));
      monitoringService.recordEvent(
        'firestore',
        'warn',
        'FS_RETRY',
        `Retrying ${operationName} in ${expDelay}ms (attempt ${attempt + 2})`,
        { path: options?.path ?? undefined }
      );
      await new Promise((resolve) => setTimeout(resolve, expDelay));
    }
  }

  throw lastError;
}

/**
 * Recursively removes or converts undefined values to null to ensure Firestore setDoc/updateDoc
 * calls never fail with 'Function setDoc() called with invalid data. Unsupported field value: undefined'.
 */
function cleanForFirestore<T>(data: T): T {
  if (data === undefined) return null as any;
  if (data === null || typeof data !== 'object') return data;
  if (Array.isArray(data)) {
    return data.map((item) => cleanForFirestore(item)) as any;
  }
  const cleaned: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) {
      cleaned[key] = cleanForFirestore(value);
    } else {
      cleaned[key] = null;
    }
  }
  return cleaned as any;
}

export type SyncStatus = 'loading' | 'synced' | 'syncing' | 'stale' | 'error';
export type DomainLoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

class DataService {
  private clients: Client[] = [];
  private genuineClientsCache: Client[] | null = null;
  private readCacheVersion: number = 0;
  private clientsViewCache: Map<string, Client[]> = new Map();
  private staffViewCache: { version: number; userKey: string; data: StaffUser[] } | null = null;
  private submissionsViewCache: { version: number; userKey: string; data: AssessmentSubmission[] } | null = null;
  private forms: FormDefinition[] = [];
  private workflows: WorkflowStage[] = [];
  private submissions: AssessmentSubmission[] = [];
  private caseNotes: CaseNote[] = [];
  private staff: StaffUser[] = [];
  private notifications: NotificationLog[] = [];
  private auditLogs: AuditLogEntry[] = [];
  private counsellorAssignments: CounsellorAssignmentHistory[] = [];
  private listeners: Set<() => void> = new Set();
  private statusListeners: Set<(client: Client, oldStatus: ClientStatus, newStatus: ClientStatus) => void> = new Set();
  private firestoreClientsUnsubscribe: (() => void) | null = null;
  private firestoreCounsellorClientsUnsubs: (() => void)[] = [];
  private firestoreWorkflowsUnsubscribe: (() => void) | null = null;
  private firestoreFormsUnsubscribe: (() => void) | null = null;
  private firestoreSettingsUnsubscribe: (() => void) | null = null;
  private firestoreAssessmentResponsesUnsubscribe: (() => void) | null = null;
  private firestoreNotificationsUnsubscribe: (() => void) | null = null;
  private firestoreSyncActive: boolean = false;
  private authoritativeLoaded: boolean = false;
  private clientsLoaded: boolean = false;
  private staffLoaded: boolean = false;
  private submissionsLoaded: boolean = false;
  private submissionsStatus: DomainLoadStatus = 'idle';
  private submissionsError: string | null = null;
  private assignmentsStatus: DomainLoadStatus = 'idle';
  private assignmentsError: string | null = null;
  private notificationsStatus: DomainLoadStatus = 'idle';
  private notificationsError: string | null = null;
  private allCaseNotesStatus: DomainLoadStatus = 'idle';
  private clientDetailLoadedIds: Set<string> = new Set();
  private inFlightClientDetailBundles: Map<string, Promise<void>> = new Map();
  private inFlightSubmissionsPromise: Promise<void> | null = null;
  private inFlightAssignmentsPromise: Promise<void> | null = null;
  private inFlightNotificationsPromise: Promise<void> | null = null;
  private inFlightAllCaseNotesPromise: Promise<void> | null = null;
  private inFlightStaffPromise: Promise<void> | null = null;
  private lastStaffSyncAt: number = 0;
  private lastSubmissionsSyncAt: number = 0;
  private lastAssignmentsSyncAt: number = 0;
  private lastNotificationsSyncAt: number = 0;
  private lastClientsFingerprint: string = '';
  private inFlightRegistrations: Set<string> = new Set();
  private inFlightSubmissions: Set<string> = new Set();
  private isServerConfirmed: boolean = false;
  private syncStatus: SyncStatus = 'loading';
  private lastSyncTime: Date | null = null;
  private syncError: string | null = null;
  private offlineFallbackTimeout: any = null;
  private assessmentAccessMode: AssessmentAccessMode = 'scheduled';
  private activeSyncUserKey: string | null = null;
  private syncGeneration: number = 0;
  private inFlightSyncPromise: Promise<void> | null = null;
  private workflowReconciledForUid: string | null = null;
  private dirtyStorageKeys: Set<string> = new Set();
  private storageFlushTimer: any = null;

  constructor() {
    this.loadFromStorage();
    this.cleanseStaleStaff();
    this.cleanseWorkflows();

    // Sync public schemas once; authenticated collections sync once auth state settles
    this.syncPublicSchemasFromFirestore().catch(() => {});

    const initialUser = authService.getCurrentUser();
    if (initialUser) {
      this.activeSyncUserKey = `${initialUser.id}:${initialUser.role}`;
      this.syncAllFromFirestore().catch(() => {});
    }

    // Re-sync with Firestore only when the authenticated identity/role meaningfully changes
    authService.subscribe((user) => {
      if (user) {
        const nextKey = `${user.id}:${user.role}`;
        if (this.activeSyncUserKey === nextKey && this.firestoreSyncActive) {
          return;
        }
        this.activeSyncUserKey = nextKey;
        this.syncGeneration++;
        this.clearFirestoreListeners();
        this.authoritativeLoaded = false;
        this.clientsLoaded = false;
        this.staffLoaded = false;
        this.submissionsLoaded = false;
        this.submissionsStatus = 'idle';
        this.submissionsError = null;
        this.assignmentsStatus = 'idle';
        this.assignmentsError = null;
        this.notificationsStatus = 'idle';
        this.notificationsError = null;
        this.allCaseNotesStatus = 'idle';
        this.clientDetailLoadedIds.clear();
        this.inFlightClientDetailBundles.clear();
        this.isServerConfirmed = false;
        this.syncStatus = 'loading';
        this.syncError = null;
        this.syncAllFromFirestore().catch(() => {});
        if (user.role === 'Super Admin' && this.workflowReconciledForUid !== user.id) {
          this.workflowReconciledForUid = user.id;
          this.reconcileCanonicalWorkflowIfSuperAdmin(false).catch(() => {});
        }
        this.notify();
      } else if (authService.isAuthReady() && authService.getProfileStatus() !== 'error') {
        // Never wipe session data while auth profile resolution is merely retrying or failed transiently
        this.clearSensitiveSessionData();
        this.notify();
      }
    });
  }

  private invalidateReadCaches(): void {
    this.readCacheVersion++;
    this.genuineClientsCache = null;
    this.clientsViewCache.clear();
    this.staffViewCache = null;
    this.submissionsViewCache = null;
  }

  private invalidateClientsCache(): void {
    this.invalidateReadCaches();
  }

  private clearSensitiveSessionData(): void {
    this.syncGeneration++;
    this.activeSyncUserKey = null;
    this.workflowReconciledForUid = null;
    this.clearFirestoreListeners();
    this.clients = [];
    this.invalidateClientsCache();
    this.submissions = [];
    this.caseNotes = [];
    this.notifications = [];
    this.counsellorAssignments = [];
    this.auditLogs = [];
    this.staff = [];
    this.authoritativeLoaded = false;
    this.clientsLoaded = false;
    this.staffLoaded = false;
    this.submissionsLoaded = false;
    this.submissionsStatus = 'idle';
    this.submissionsError = null;
    this.assignmentsStatus = 'idle';
    this.assignmentsError = null;
    this.notificationsStatus = 'idle';
    this.notificationsError = null;
    this.allCaseNotesStatus = 'idle';
    this.clientDetailLoadedIds.clear();
    this.inFlightClientDetailBundles.clear();
    this.inFlightSubmissionsPromise = null;
    this.inFlightAssignmentsPromise = null;
    this.inFlightNotificationsPromise = null;
    this.inFlightAllCaseNotesPromise = null;
    this.inFlightStaffPromise = null;
    this.lastStaffSyncAt = 0;
    this.lastSubmissionsSyncAt = 0;
    this.lastAssignmentsSyncAt = 0;
    this.lastNotificationsSyncAt = 0;
    this.lastClientsFingerprint = '';
    this.isServerConfirmed = false;
    this.syncStatus = 'loading';
    this.syncError = null;
    try {
      localStorage.removeItem(STORAGE_KEYS.CLIENTS);
      localStorage.removeItem(STORAGE_KEYS.SUBMISSIONS);
      localStorage.removeItem(STORAGE_KEYS.CASE_NOTES);
      localStorage.removeItem(STORAGE_KEYS.NOTIFICATIONS);
      localStorage.removeItem(STORAGE_KEYS.COUNSELLOR_ASSIGNMENTS);
      localStorage.removeItem(STORAGE_KEYS.AUDIT_LOGS);
      localStorage.removeItem(STORAGE_KEYS.STAFF);
    } catch {}
  }

  public clearFirestoreListeners(): void {
    if (this.offlineFallbackTimeout) {
      clearTimeout(this.offlineFallbackTimeout);
      this.offlineFallbackTimeout = null;
    }
    if (this.firestoreClientsUnsubscribe) {
      this.firestoreClientsUnsubscribe();
      this.firestoreClientsUnsubscribe = null;
    }
    if (this.firestoreCounsellorClientsUnsubs.length > 0) {
      this.firestoreCounsellorClientsUnsubs.forEach((u) => {
        try { u(); } catch {}
      });
      this.firestoreCounsellorClientsUnsubs = [];
    }
    if (this.firestoreWorkflowsUnsubscribe) {
      this.firestoreWorkflowsUnsubscribe();
      this.firestoreWorkflowsUnsubscribe = null;
    }
    if (this.firestoreFormsUnsubscribe) {
      this.firestoreFormsUnsubscribe();
      this.firestoreFormsUnsubscribe = null;
    }
    if (this.firestoreSettingsUnsubscribe) {
      this.firestoreSettingsUnsubscribe();
      this.firestoreSettingsUnsubscribe = null;
    }
    if (this.firestoreAssessmentResponsesUnsubscribe) {
      this.firestoreAssessmentResponsesUnsubscribe();
      this.firestoreAssessmentResponsesUnsubscribe = null;
    }
    if (this.firestoreNotificationsUnsubscribe) {
      this.firestoreNotificationsUnsubscribe();
      this.firestoreNotificationsUnsubscribe = null;
    }
    this.firestoreSyncActive = false;
    this.isServerConfirmed = false;
  }

  public isAuthoritativeLoaded(): boolean {
    return this.authoritativeLoaded;
  }

  public isClientsLoaded(): boolean {
    return this.clientsLoaded;
  }

  public isStaffLoaded(): boolean {
    return this.staffLoaded;
  }

  public isSubmissionsLoaded(): boolean {
    return this.submissionsLoaded;
  }

  public getSubmissionsStatus(): DomainLoadStatus {
    return this.submissionsStatus;
  }

  public getSubmissionsError(): string | null {
    return this.submissionsError;
  }

  public getAssignmentsStatus(): DomainLoadStatus {
    return this.assignmentsStatus;
  }

  public getNotificationsStatus(): DomainLoadStatus {
    return this.notificationsStatus;
  }

  public getSyncStatus(): SyncStatus {
    return this.syncStatus;
  }

  public getLastSyncTime(): Date | null {
    return this.lastSyncTime;
  }

  public getSyncError(): string | null {
    return this.syncError;
  }

  public async retrySync(): Promise<void> {
    this.syncError = null;
    this.syncStatus = 'loading';
    this.activeSyncUserKey = null;
    this.clearFirestoreListeners();
    this.notify();
    await this.syncAllFromFirestore();
  }

  public async ensureAuthoritativeData(): Promise<void> {
    if (this.authoritativeLoaded && (this.isServerConfirmed || this.clientsLoaded)) return;
    await this.syncAllFromFirestore();
  }

  public async ensureSubmissionsLoaded(force: boolean = false): Promise<void> {
    const TTL_MS = 60_000;
    if (!force && this.submissionsStatus === 'loaded' && Date.now() - this.lastSubmissionsSyncAt < TTL_MS) return;
    if (!force && this.submissionsStatus === 'loaded' && this.lastSubmissionsSyncAt > 0) return;
    if (this.inFlightSubmissionsPromise) return this.inFlightSubmissionsPromise;

    this.inFlightSubmissionsPromise = this.syncAssessmentResponsesFromFirestore()
      .then(() => {
        if (this.submissionsStatus === 'loaded') {
          this.lastSubmissionsSyncAt = Date.now();
        }
      })
      .finally(() => {
        this.inFlightSubmissionsPromise = null;
      });
    return this.inFlightSubmissionsPromise;
  }

  public async retrySubmissionsSync(): Promise<void> {
    this.submissionsError = null;
    await this.ensureSubmissionsLoaded(true);
  }

  public async ensureAssignmentsLoaded(force: boolean = false): Promise<void> {
    if (!force && this.assignmentsStatus === 'loaded') return;
    if (this.inFlightAssignmentsPromise) return this.inFlightAssignmentsPromise;

    this.inFlightAssignmentsPromise = this.syncAssignmentsFromFirestore()
      .then(() => {
        if (this.assignmentsStatus === 'loaded') {
          this.lastAssignmentsSyncAt = Date.now();
        }
      })
      .finally(() => {
        this.inFlightAssignmentsPromise = null;
      });
    return this.inFlightAssignmentsPromise;
  }

  public async ensureNotificationsLoaded(force: boolean = false): Promise<void> {
    if (!force && this.notificationsStatus === 'loaded') return;
    if (this.inFlightNotificationsPromise) return this.inFlightNotificationsPromise;

    this.inFlightNotificationsPromise = this.syncNotificationsFromFirestore()
      .then(() => {
        if (this.notificationsStatus === 'loaded') {
          this.lastNotificationsSyncAt = Date.now();
        }
      })
      .finally(() => {
        this.inFlightNotificationsPromise = null;
      });
    return this.inFlightNotificationsPromise;
  }

  public async ensureAllCaseNotesLoaded(force: boolean = false): Promise<void> {
    if (!db || !isFirebaseConfigured) return;
    const user = authService.getCurrentUser();
    if (!user || (user.role !== 'Super Admin' && user.role !== 'Staff')) return;
    if (!force && this.allCaseNotesStatus === 'loaded') return;
    if (this.inFlightAllCaseNotesPromise) return this.inFlightAllCaseNotesPromise;

    this.inFlightAllCaseNotesPromise = (async () => {
      this.allCaseNotesStatus = 'loading';
      try {
        const snap = await withFirestoreRetry(
          'allCaseNotesSync',
          () => getDocs(collection(db!, 'caseNotes')),
          { path: 'caseNotes', operationType: OperationType.LIST }
        );
        const noteMap = new Map<string, CaseNote>();
        for (const n of this.caseNotes) noteMap.set(n.id, n);
        snap.forEach((docSnap) => {
          const data = docSnap.data() as CaseNote;
          if (data && data.clientId) {
            noteMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
          }
        });
        this.caseNotes = Array.from(noteMap.values()).sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        this.allCaseNotesStatus = 'loaded';
        this.notify();
      } catch (err: any) {
        this.allCaseNotesStatus = 'error';
        console.warn('[DataService] All caseNotes fetch notice:', err?.message || err);
      }
    })().finally(() => {
      this.inFlightAllCaseNotesPromise = null;
    });
    return this.inFlightAllCaseNotesPromise;
  }

  /**
   * Deduplicated, scoped on-demand retrieval of clinical detail records (assessmentResponses,
   * caseNotes, and counsellorAssignments) for a single client profile.
   */
  public async fetchClientDetailBundle(clientId: string, force: boolean = false): Promise<void> {
    if (!db || !isFirebaseConfigured || !clientId) return;
    const user = authService.getCurrentUser();
    if (!user) return;
    if (!force && this.clientDetailLoadedIds.has(clientId)) return;

    const existing = this.inFlightClientDetailBundles.get(clientId);
    if (existing) return existing;

    const run = (async () => {
      perfMonitor.start('clientDetailFetch');
      const isAnalystOrClient = user.role === 'Analyst' || user.role === 'Analyst / Viewer' || user.role === 'Client';

      const subsPromise = withFirestoreRetry(
        'clientSubmissionsFetch',
        () => getDocs(query(collection(db!, 'assessmentResponses'), where('clientId', '==', clientId))),
        { path: `assessmentResponses?clientId=${clientId}`, operationType: OperationType.LIST }
      );

      const notesPromise = !isAnalystOrClient
        ? withFirestoreRetry(
            'clientCaseNotesFetch',
            () => getDocs(query(collection(db!, 'caseNotes'), where('clientId', '==', clientId))),
            { path: `caseNotes?clientId=${clientId}`, operationType: OperationType.LIST }
          )
        : Promise.resolve(null);

      const asgnPromise =
        user.role === 'Super Admin' || user.role === 'Staff'
          ? withFirestoreRetry(
              'clientAssignmentsFetch',
              () => getDocs(query(collection(db!, 'counsellorAssignments'), where('clientId', '==', clientId))),
              { path: `counsellorAssignments?clientId=${clientId}`, operationType: OperationType.LIST }
            )
          : Promise.resolve(null);

      const [subsRes, notesRes, asgnRes] = await Promise.allSettled([subsPromise, notesPromise, asgnPromise]);

      const clientObj = this.clients.find((c) => c.id === clientId);
      const fallbackName = clientObj
        ? clientObj.fullName || `${clientObj.firstName} ${clientObj.lastName}`.trim()
        : 'Client';

      if (subsRes.status === 'fulfilled' && subsRes.value) {
        const fetchedSubs: AssessmentSubmission[] = [];
        subsRes.value.forEach((docSnap) => {
          const data = docSnap.data();
          if (data && data.clientId) {
            fetchedSubs.push(this.mapAssessmentDoc(docSnap.id, data, fallbackName));
          }
        });
        if (fetchedSubs.length > 0) {
          this.mergeFirestoreSubmissions(fetchedSubs, false);
        }
      }

      if (notesRes.status === 'fulfilled' && notesRes.value) {
        const noteMap = new Map<string, CaseNote>();
        for (const n of this.caseNotes) noteMap.set(n.id, n);
        notesRes.value.forEach((docSnap) => {
          const data = docSnap.data() as CaseNote;
          if (data && data.clientId) {
            noteMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
          }
        });
        this.caseNotes = Array.from(noteMap.values()).sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      }

      if (asgnRes.status === 'fulfilled' && asgnRes.value) {
        const asgnMap = new Map<string, CounsellorAssignmentHistory>();
        for (const a of this.counsellorAssignments) asgnMap.set(a.id, a);
        asgnRes.value.forEach((docSnap) => {
          const data = docSnap.data() as CounsellorAssignmentHistory;
          if (data && data.clientId) {
            asgnMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
          }
        });
        this.counsellorAssignments = Array.from(asgnMap.values()).sort(
          (a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime()
        );
      }

      this.clientDetailLoadedIds.add(clientId);
      const dur = perfMonitor.end('clientDetailFetch', { clientId });
      monitoringService.recordSlowOperation('dataService.fetchClientDetailBundle', dur);
      this.notify();
    })().finally(() => {
      this.inFlightClientDetailBundles.delete(clientId);
    });

    this.inFlightClientDetailBundles.set(clientId, run);
    return run;
  }

  private async syncPublicSchemasFromFirestore(): Promise<void> {
    await Promise.allSettled([
      this.syncFormsAndWorkflowsFromFirestore(),
      this.syncSettingsFromFirestore(),
    ]);
  }

  /**
   * Layered authoritative sync for Cloud Firestore collections based on authenticated role.
   * Only fetches core directory/caseload collections at login; secondary domains (all submissions,
   * assignment history, global notifications, case notes) load lazily on demand.
   */
  public async syncAllFromFirestore(): Promise<void> {
    if (this.inFlightSyncPromise) {
      return this.inFlightSyncPromise;
    }

    const gen = this.syncGeneration;
    const run = async () => {
      const user = authService.getCurrentUser();
      await this.syncPublicSchemasFromFirestore();

      if (!user || gen !== this.syncGeneration) {
        return;
      }

      const cleanEmail = (user.email || '').toLowerCase().trim();
      const isSuperAdminUser =
        user.role === 'Super Admin' ||
        ['ayodejiharbiodun24@gmail.com', 'ladipo.abiose@gamblepause.org', 'stevobenjo@gmail.com'].includes(cleanEmail);

      if (isSuperAdminUser || user.role === 'Analyst / Viewer' || user.role === 'Analyst' || user.role === 'Staff') {
        this.activeSyncUserKey = `${user.id}:${user.role}`;
        await Promise.allSettled([
          this.syncStaffFromFirestore(),
          this.syncClientsFromFirestore(),
        ]);
      } else if (user.role === 'Counsellor') {
        this.activeSyncUserKey = `${user.id}:${user.role}`;
        await Promise.allSettled([
          this.syncStaffFromFirestore(),
          this.syncClientsFromFirestore(),
        ]);
        if (gen !== this.syncGeneration) return;
        this.syncNotificationsFromFirestore().catch(() => {});
      } else if (user.role === 'Client') {
        this.activeSyncUserKey = `${user.id}:${user.role}`;
        await Promise.allSettled([
          this.syncClientsFromFirestore(),
          this.ensureSubmissionsLoaded(),
        ]);
      }
    };

    this.inFlightSyncPromise = run().finally(() => {
      this.inFlightSyncPromise = null;
    });
    return this.inFlightSyncPromise;
  }

  /**
   * Authoritative real-time retrieval of global settings (e.g. assessmentAccessMode) from Cloud Firestore
   * Single onSnapshot listener avoids duplicate getDoc + onSnapshot read.
   */
  public async syncSettingsFromFirestore(): Promise<void> {
    if (!db || !isFirebaseConfigured) return;
    if (this.firestoreSettingsUnsubscribe) return;
    try {
      this.firestoreSettingsUnsubscribe = onSnapshot(
        doc(db, 'settings', 'app'),
        (docSnap) => {
          if (docSnap.exists()) {
            const data = docSnap.data();
            if (data && (data.assessmentAccessMode === 'scheduled' || data.assessmentAccessMode === 'testing')) {
              const changed = this.assessmentAccessMode !== data.assessmentAccessMode;
              this.assessmentAccessMode = data.assessmentAccessMode;
              if (changed) {
                this.saveToStorage([STORAGE_KEYS.SETTINGS]);
                this.notify();
              }
            }
          }
        },
        (err) => {
          console.warn('[DataService] Firestore settings listener notice:', err?.message || err);
        }
      );
    } catch (err: any) {
      console.warn('[DataService] Firestore settings sync notice:', err?.message || err);
    }
  }

  public getAssessmentAccessMode(): AssessmentAccessMode {
    return this.assessmentAccessMode;
  }

  public async setAssessmentAccessMode(mode: AssessmentAccessMode): Promise<{ success: boolean; error?: string }> {
    const user = authService.getCurrentUser();
    if (!user || user.role !== 'Super Admin') {
      return { success: false, error: 'Unauthorized: Only Super Admins can configure assessment access mode.' };
    }
    if (mode !== 'scheduled' && mode !== 'testing') {
      return { success: false, error: 'Invalid mode. Must be "scheduled" or "testing".' };
    }

    const oldMode = this.assessmentAccessMode;

    if (db && isFirebaseConfigured) {
      try {
        await setDoc(
          doc(db, 'settings', 'app'),
          {
            assessmentAccessMode: mode,
            updatedAt: serverTimestamp(),
            updatedBy: user.email || user.id,
            updatedByName: user.name || 'Super Admin',
          },
          { merge: true }
        );
        console.log(`[Firestore] assessmentAccessMode updated to "${mode}" in settings/app.`);
      } catch (err: any) {
        console.error('[DataService] Error saving assessmentAccessMode to Firestore:', err);
        return { success: false, error: `Firestore Error: ${err?.message || err}` };
      }
    }

    this.assessmentAccessMode = mode;
    this.saveToStorage();
    this.logAudit(
      'CHANGE_ACCESS_MODE',
      'System',
      'app',
      `Assessment access mode changed from "${oldMode}" to "${mode}" by ${user.name || user.email}.`
    );
    this.notify();
    return { success: true };
  }

  public async updateStageDelay(stageId: string, newDelayDays: number): Promise<{ success: boolean; error?: string }> {
    const user = authService.getCurrentUser();
    if (!user || user.role !== 'Super Admin') {
      return { success: false, error: 'Unauthorized: Only Super Admins can configure stage delay intervals.' };
    }
    if (typeof newDelayDays !== 'number' || isNaN(newDelayDays) || newDelayDays < 0 || !Number.isInteger(newDelayDays)) {
      return { success: false, error: 'Delay interval must be a valid non-negative integer (e.g. 0, 7, 14).' };
    }

    const stage = this.workflows.find((w) => w.id === stageId);
    if (!stage) {
      return { success: false, error: `Workflow stage "${stageId}" not found.` };
    }

    const oldDelay = stage.delayDaysFromPrevious;

    if (db && isFirebaseConfigured) {
      try {
        await setDoc(
          doc(db, 'workflows', stageId),
          {
            delayDaysFromPrevious: newDelayDays,
            updatedAt: serverTimestamp(),
            updatedBy: user.email || user.id,
          },
          { merge: true }
        );
        console.log(`[Firestore] Stage "${stageId}" delay updated to ${newDelayDays} days.`);
      } catch (err: any) {
        console.error(`[Firestore] Error updating stage delay for ${stageId}:`, err);
        return { success: false, error: `Firestore Error: ${err?.message || err}` };
      }
    }

    stage.delayDaysFromPrevious = newDelayDays;
    this.saveToStorage();
    this.logAudit(
      'UPDATE_WORKFLOW_DELAY',
      'Workflow',
      stageId,
      `Wait interval for stage "${stage.stageName}" updated from ${oldDelay} to ${newDelayDays} days by ${user.name || user.email}.`
    );
    this.notify();
    return { success: true };
  }

  /**
   * Atomically reconciles the canonical 6-stage clinical pathway in Cloud Firestore
   */
  public async reconcileCanonicalWorkflowIfSuperAdmin(force: boolean = true): Promise<{ success: boolean; error?: string }> {
    const user = authService.getCurrentUser();
    if (!user || user.role !== 'Super Admin') {
      return { success: false, error: 'Unauthorized: Super Admin required' };
    }
    if (!db || !isFirebaseConfigured) {
      return { success: false, error: 'Firestore not configured' };
    }

    const canonicalIds = [
      'stage-assessment-1',
      'stage-assessment-2',
      'stage-assessment-3',
      'stage-assessment-4',
      'stage-assessment-5',
      'stage-feedback',
    ];
    const legacyStageIds = [
      'stage-initial',
      'stage-followup-1',
      'stage-followup-2',
      'stage-recovery',
      'stage-final',
    ];

    // Skip unnecessary batch writes on normal Super Admin logins when workflow state is already canonical
    if (!force && this.workflows.length > 0) {
      const hasAllCanonical = canonicalIds.every((id) =>
        this.workflows.some((w) => w.id === id && w.isActive !== false)
      );
      const hasActiveLegacy = this.workflows.some(
        (w) => legacyStageIds.includes(w.id) && (w.isActive !== false || w.isLegacy !== true)
      );
      if (hasAllCanonical && !hasActiveLegacy) {
        return { success: true };
      }
    }

    try {
      const batch = writeBatch(db);

      // 1. Six canonical active clinical pathway stages
      const canonicalStages: WorkflowStage[] = [
        {
          id: 'stage-assessment-1',
          formId: 'form-recovery-1',
          stageName: 'Assessment 1.0',
          order: 1,
          delayDaysFromPrevious: 0,
          description: 'Baseline clinical assessment, gambling budget, Exercise 1.0, and diagnostic screening.',
          isInitialRegistration: false,
          isActive: true,
          isLegacy: false,
        },
        {
          id: 'stage-assessment-2',
          formId: 'form-assessment-2',
          stageName: 'Assessment 2.0',
          order: 2,
          delayDaysFromPrevious: 7,
          description: 'Dealing With Family Members & Consequences of Gambling.',
          isInitialRegistration: false,
          isActive: true,
          isLegacy: false,
        },
        {
          id: 'stage-assessment-3',
          formId: 'form-assessment-3',
          stageName: 'Assessment 3.0',
          order: 3,
          delayDaysFromPrevious: 7,
          description: 'Developing Alternative Thoughts & Cognitive Restructuring.',
          isInitialRegistration: false,
          isActive: true,
          isLegacy: false,
        },
        {
          id: 'stage-assessment-4',
          formId: 'form-assessment-4',
          stageName: 'Assessment 4.0',
          order: 4,
          delayDaysFromPrevious: 7,
          description: 'Recognizing and Dealing With Triggers (8 Techniques & Homework #5).',
          isInitialRegistration: false,
          isActive: true,
          isLegacy: false,
        },
        {
          id: 'stage-assessment-5',
          formId: 'form-assessment-5',
          stageName: 'Assessment 5.0',
          order: 5,
          delayDaysFromPrevious: 7,
          description: 'Avoiding Avoidance, Rating Coping Strategies & New Activities.',
          isInitialRegistration: false,
          isActive: true,
          isLegacy: false,
        },
        {
          id: 'stage-feedback',
          formId: 'form-feedback',
          stageName: 'Client Feedback',
          order: 6,
          delayDaysFromPrevious: 7,
          description: 'Quality of Psychological Support & Perceived Improvement Evaluation.',
          isInitialRegistration: false,
          isActive: true,
          isLegacy: false,
        },
      ];

      for (const st of canonicalStages) {
        const existing = this.workflows.find((w) => w.id === st.id);
        if (existing && typeof existing.delayDaysFromPrevious === 'number') {
          st.delayDaysFromPrevious = existing.delayDaysFromPrevious;
        }
        batch.set(doc(db, 'workflows', st.id), cleanForFirestore(st), { merge: true });
      }

      // 2. Mark legacy old 5-stage workflow records inactive
      for (const legId of legacyStageIds) {
        batch.set(doc(db, 'workflows', legId), { isActive: false, isLegacy: true }, { merge: true });
      }

      // 3. Ensure settings document exists
      batch.set(
        doc(db, 'settings', 'app'),
        {
          assessmentAccessMode: this.assessmentAccessMode || 'scheduled',
        },
        { merge: true }
      );

      await batch.commit();
      console.log('[Firestore] Canonical 6-stage clinical pathway atomically reconciled in Firestore.');

      this.logAudit(
        'RECONCILE_WORKFLOW',
        'Workflow',
        'canonical-6-stage',
        'Canonical 6-stage clinical pathway atomically reconciled in Firestore.'
      );
      return { success: true };
    } catch (err: any) {
      console.error('[Firestore] Error reconciling canonical workflow in Firestore:', err);
      return { success: false, error: err?.message || 'Firestore commit error' };
    }
  }

  /**
   * Authoritative real-time and snapshot retrieval of real clients from Cloud Firestore
   */
  public async syncClientsFromFirestore(): Promise<void> {
    if (!db || !isFirebaseConfigured) {
      console.warn('[DataService] Firestore db instance not available for sync.');
      return;
    }

    const user = authService.getCurrentUser();
    if (!user) {
      return;
    }

    // Role-specific client retrieval
    if (user.role === 'Client') {
      const clientAuthUid = auth.currentUser?.uid || user.id;
      if (clientAuthUid) {
        await this.getClientByAuthUid(clientAuthUid);
      }
      this.clientsLoaded = true;
      this.authoritativeLoaded = true;
      this.isServerConfirmed = true;
      this.syncStatus = 'synced';
      this.lastSyncTime = new Date();
      this.notify();
      return;
    }

    if (user.role === 'Counsellor') {
      // Tear down previous counsellor snapshot listeners before re-attaching
      this.firestoreCounsellorClientsUnsubs.forEach((u) => {
        try { u(); } catch {}
      });
      this.firestoreCounsellorClientsUnsubs = [];

      const staffMember = this.staff.find(
        (s) => s.authUid === user.id || s.id === user.id
      );
      const staffId = staffMember?.id;

      const clientsByIdSource = new Map<string, Client>();
      const clientsByAuthUidSource = new Map<string, Client>();
      const clientsByStaffIdSource = new Map<string, Client>();

      let idSnapReady = false;
      let authUidSnapReady = false;
      let staffIdReady = !(staffId && staffId !== user.id);
      let initialResolved = false;

      let resolveInitialPromise!: () => void;
      const initialDone = new Promise<void>((resolve) => {
        resolveInitialPromise = resolve;
      });
      const fallbackTimer = setTimeout(() => {
        if (!initialResolved) {
          initialResolved = true;
          this.clientsLoaded = true;
          this.authoritativeLoaded = true;
          resolveInitialPromise();
        }
      }, 6000);

      const belongsToThisCounsellor = (c: Client): boolean => {
        const assignedUid = (c.assignedCounsellorAuthUid || '').trim();
        if (assignedUid) {
          return assignedUid === user.id;
        }
        const assignedId = (c.assignedCounsellorId || '').trim();
        return assignedId === user.id || Boolean(staffId && assignedId === staffId);
      };

      const recomputeCounsellorCaseload = (triggerResponsesRefresh: boolean) => {
        const merged = new Map<string, Client>();
        clientsByStaffIdSource.forEach((c, id) => {
          if (belongsToThisCounsellor(c)) merged.set(id, c);
        });
        clientsByAuthUidSource.forEach((c, id) => {
          if (belongsToThisCounsellor(c)) merged.set(id, c);
        });
        clientsByIdSource.forEach((c, id) => {
          if (belongsToThisCounsellor(c)) merged.set(id, c);
        });

        const prevIds = new Set(this.clients.map((c) => c.id));
        const nextList = Array.from(merged.values());
        const hasNewClientIds = nextList.some((c) => !prevIds.has(c.id));
        const allReady = idSnapReady && authUidSnapReady && staffIdReady;
        const fp = nextList
          .map((c) => `${c.id}:${c.status}:${c.assignedCounsellorId || ''}:${c.assignedCounsellorAuthUid || ''}:${c.lastActivityDate || ''}`)
          .sort()
          .join('|');

        const changed = fp !== this.lastClientsFingerprint || (allReady && !this.isServerConfirmed);

        if (allReady) {
          this.clientsLoaded = true;
          this.authoritativeLoaded = true;
          this.isServerConfirmed = true;
          this.syncStatus = 'synced';
          this.lastSyncTime = new Date();
          this.syncError = null;
          if (!initialResolved) {
            initialResolved = true;
            clearTimeout(fallbackTimer);
            resolveInitialPromise();
          }
        }

        if (changed) {
          this.lastClientsFingerprint = fp;
          this.mergeFirestoreClients(nextList, false);
          this.notify();
        }

        if (triggerResponsesRefresh && hasNewClientIds && initialResolved) {
          this.ensureSubmissionsLoaded(true).catch(() => {});
        }
      };

      try {
        // Real-time Listener 1: assignedCounsellorId == user.id (Auth UID)
        const qId = query(collection(db, 'clients'), where('assignedCounsellorId', '==', user.id));
        const unsubId = onSnapshot(
          qId,
          (snap) => {
            clientsByIdSource.clear();
            snap.forEach((docSnap) => {
              const data = docSnap.data() as Client;
              if (data && (data.id || docSnap.id)) {
                const cId = data.id || docSnap.id;
                clientsByIdSource.set(cId, normalizeClientRecord({ ...data, id: cId }));
              }
            });
            idSnapReady = true;
            recomputeCounsellorCaseload(true);
          },
          (e) => {
            console.warn('[DataService] Counsellor live assignedCounsellorId listener notice:', e?.message || e);
            idSnapReady = true;
            recomputeCounsellorCaseload(false);
          }
        );
        this.firestoreCounsellorClientsUnsubs.push(unsubId);

        // Real-time Listener 1b: assignedCounsellorAuthUid == user.id (canonical UID linkage)
        const qAuthUid = query(collection(db, 'clients'), where('assignedCounsellorAuthUid', '==', user.id));
        const unsubAuthUid = onSnapshot(
          qAuthUid,
          (snap) => {
            clientsByAuthUidSource.clear();
            snap.forEach((docSnap) => {
              const data = docSnap.data() as Client;
              if (data && (data.id || docSnap.id)) {
                const cId = data.id || docSnap.id;
                clientsByAuthUidSource.set(cId, normalizeClientRecord({ ...data, id: cId }));
              }
            });
            authUidSnapReady = true;
            recomputeCounsellorCaseload(true);
          },
          (e) => {
            console.warn('[DataService] Counsellor live assignedCounsellorAuthUid listener notice:', e?.message || e);
            authUidSnapReady = true;
            recomputeCounsellorCaseload(false);
          }
        );
        this.firestoreCounsellorClientsUnsubs.push(unsubAuthUid);

        // Real-time Listener 2 (legacy compatibility): assignedCounsellorId == verified /staff/{staffId}
        // Authorized strictly by Firestore rules verifying /staff/{staffId}.authUid == request.auth.uid
        if (staffId && staffId !== user.id) {
          const qStaff = query(collection(db, 'clients'), where('assignedCounsellorId', '==', staffId));
          const unsubStaff = onSnapshot(
            qStaff,
            (snapStaff) => {
              clientsByStaffIdSource.clear();
              snapStaff.forEach((docSnap) => {
                const data = docSnap.data() as Client;
                if (data && (data.id || docSnap.id)) {
                  const cId = data.id || docSnap.id;
                  clientsByStaffIdSource.set(cId, normalizeClientRecord({ ...data, id: cId }));
                }
              });
              staffIdReady = true;
              recomputeCounsellorCaseload(true);
            },
            (e) => {
              console.warn('[DataService] Counsellor legacy staffId listener notice:', e?.message || e);
              staffIdReady = true;
              recomputeCounsellorCaseload(false);
            }
          );
          this.firestoreCounsellorClientsUnsubs.push(unsubStaff);
        }

        this.firestoreSyncActive = true;
        await initialDone;
      } catch (err: any) {
        console.warn('[DataService] Counsellor clients sync notice:', err?.message || err);
        this.syncStatus = 'error';
        this.syncError = err?.message || 'Unable to load counsellor caseload.';
        this.clientsLoaded = true;
        this.authoritativeLoaded = true;
        clearTimeout(fallbackTimer);
        this.notify();
      }
      return;
    }

    // Super Admin & Analyst: single authoritative real-time listener on clients
    try {
      const clientsCol = collection(db, 'clients');

      if (this.firestoreClientsUnsubscribe) {
        this.firestoreClientsUnsubscribe();
        this.firestoreClientsUnsubscribe = null;
      }

      if (this.offlineFallbackTimeout) clearTimeout(this.offlineFallbackTimeout);
      this.offlineFallbackTimeout = setTimeout(() => {
        if (!this.isServerConfirmed && this.clients.length > 0) {
          console.warn('[DataService] Server handshake delayed. Operating in cached mode with stale status.');
          this.clientsLoaded = true;
          this.authoritativeLoaded = true;
          this.syncStatus = 'stale';
          this.notify();
        }
      }, 3500);

      perfMonitor.start('clientsSync');
      this.firestoreClientsUnsubscribe = onSnapshot(
        clientsCol,
        { includeMetadataChanges: true },
        (snapshot) => {
          const isFromCache = snapshot.metadata.fromCache;

          const realtimeClients: Client[] = [];
          snapshot.forEach((docSnap) => {
            const data = docSnap.data() as Client;
            if (data && data.id) {
              realtimeClients.push({
                ...data,
                isDemo: Boolean(data.isDemo),
              });
            }
          });
          const sorted = realtimeClients.sort((a, b) => {
            const timeA = new Date(a.registrationDate).getTime() || 0;
            const timeB = new Date(b.registrationDate).getTime() || 0;
            return timeB - timeA;
          });

          const fp = `${sorted.length}:${sorted[0]?.id || ''}:${sorted
            .map((c) => `${c.id}:${c.status}:${c.assignedCounsellorId || ''}:${c.lastActivityDate || ''}`)
            .join(',')}`;

          if (isFromCache && !this.isServerConfirmed) {
            this.syncStatus = 'syncing';
            if (sorted.length > 0 && fp !== this.lastClientsFingerprint) {
              this.lastClientsFingerprint = fp;
              this.clients = sorted;
              this.invalidateClientsCache();
              this.clientsLoaded = true;
              this.authoritativeLoaded = true;
              this.notify();
            }
          } else {
            if (this.offlineFallbackTimeout) {
              clearTimeout(this.offlineFallbackTimeout);
              this.offlineFallbackTimeout = null;
            }
            const firstServerConfirm = !this.isServerConfirmed;
            if (firstServerConfirm) {
              const dur = perfMonitor.end('clientsSync', { count: sorted.length });
              monitoringService.recordSlowOperation('dataService.clientsSync', dur);
            }
            const dataChanged = fp !== this.lastClientsFingerprint || firstServerConfirm || this.syncStatus !== 'synced';
            this.isServerConfirmed = true;
            this.syncStatus = 'synced';
            this.lastSyncTime = new Date();
            this.syncError = null;
            if (dataChanged) {
              this.lastClientsFingerprint = fp;
              this.clients = sorted;
              this.invalidateClientsCache();
              this.clientsLoaded = true;
              this.authoritativeLoaded = true;
              this.notify();
            }
          }
        },
        (err) => {
          perfMonitor.end('clientsSync', { status: 'error' });
          monitoringService.handleFirestoreError(err, OperationType.LIST, 'clients', false);
          console.warn('[DataService] Firestore real-time clients listener warning:', err?.message || err);
          this.syncStatus = 'error';
          this.syncError = err?.message || 'Firestore connection error';
          this.clientsLoaded = true;
          if (this.clients.length > 0) {
            this.authoritativeLoaded = true;
          }
          this.notify();
        }
      );
      this.firestoreSyncActive = true;
    } catch (err: any) {
      perfMonitor.end('clientsSync', { status: 'error' });
      monitoringService.handleFirestoreError(err, OperationType.LIST, 'clients', false);
      console.warn('[DataService] Firestore clients sync notice:', err?.message || err);
      this.syncStatus = 'error';
      this.syncError = err?.message || 'Sync initialization error';
      this.clientsLoaded = true;
      this.notify();
    }
  }

  /**
   * Authoritative synchronization of staff and counsellors from Cloud Firestore
   * Includes in-flight promise deduplication and 30s TTL freshness guard.
   */
  public async syncStaffFromFirestore(force: boolean = false): Promise<void> {
    if (!db || !isFirebaseConfigured) return;
    const STAFF_TTL_MS = 30_000;
    if (!force && this.staffLoaded && this.staff.length > 0 && Date.now() - this.lastStaffSyncAt < STAFF_TTL_MS) {
      return;
    }
    if (this.inFlightStaffPromise) {
      return this.inFlightStaffPromise;
    }

    const user = authService.getCurrentUser();
    const userEmailLower = (user?.email || '').toLowerCase();
    const isStaffUser =
      user &&
      (user.role === 'Super Admin' ||
        user.role === 'Counsellor' ||
        user.role === 'Staff' ||
        user.role === 'Analyst' ||
        user.role === 'Analyst / Viewer' ||
        ['ayodejiharbiodun24@gmail.com', 'ladipo.abiose@gamblepause.org', 'stevobenjo@gmail.com'].includes(userEmailLower));
    if (!isStaffUser) return;

    this.inFlightStaffPromise = (async () => {
      perfMonitor.start('staffSync');
      try {
        const staffSnapPromise = withFirestoreRetry(
          'staffSync',
          () => getDocs(collection(db!, 'staff')),
          { path: 'staff', operationType: OperationType.LIST }
        );
        const usersSnapPromise =
          user.role === 'Super Admin'
            ? withFirestoreRetry('usersSync', () => getDocs(collection(db!, 'users')), {
                path: 'users',
                operationType: OperationType.LIST,
              })
            : Promise.resolve(null);
        const [staffRes, usersRes] = await Promise.allSettled([staffSnapPromise, usersSnapPromise]);

        const firestoreStaff: StaffUser[] = [];
        if (staffRes.status === 'fulfilled') {
          staffRes.value.forEach((docSnap) => {
            const data = docSnap.data() as StaffUser;
            if (data && data.name && data.role) {
              firestoreStaff.push({
                ...data,
                id: data.id || docSnap.id,
                active: data.active !== false && data.status !== 'Deactivated' && data.status !== 'Removed',
                status: data.status || (data.active !== false ? 'Active' : 'Deactivated'),
              });
            }
          });
        }

        if (user.role === 'Super Admin' && usersRes.status === 'fulfilled' && usersRes.value) {
          usersRes.value.forEach((docSnap) => {
            const u = docSnap.data();
            if (u && u.role && u.role !== 'Client') {
              const uEmail = (u.email || '').toLowerCase().trim();
              if (
                docSnap.id === 'counsellor-micheal' ||
                docSnap.id === 'counsellor-celia' ||
                docSnap.id === 'IyLiOsrXVTQM1o3Z4fQIKhkRnfR2' ||
                docSnap.id === '6fpOmyu1EXYMoB5cp8Gtohm6ih32' ||
                uEmail === 'micheal.akinniku@gamblepause.org' ||
                uEmail === 'celia.badmus@gamblepause.org'
              ) {
                return;
              }
              const existing = firestoreStaff.find(
                (s) => s.authUid === docSnap.id || (uEmail && (s.email || '').toLowerCase() === uEmail)
              );
              if (existing) {
                existing.authUid = docSnap.id;
                if (u.name) existing.name = u.name;
                if (u.email) existing.email = u.email;
                if (u.role) existing.role = u.role;
                if (u.country && !existing.country) existing.country = u.country;
                if (u.status) existing.status = u.status;
                if (u.active !== undefined) {
                  existing.active = u.active !== false && u.status !== 'Deactivated' && u.status !== 'Removed';
                }
              } else if (u.name && u.email) {
                firestoreStaff.push({
                  id: `user-${docSnap.id.substring(0, 10)}`,
                  authUid: docSnap.id,
                  name: u.name,
                  email: u.email,
                  ...(u.country ? { country: u.country } : {}),
                  role: u.role,
                  assignedClientsCount: 0,
                  active: u.active !== false && u.status !== 'Deactivated' && u.status !== 'Removed',
                  status: u.status || (u.active !== false ? 'Active' : 'Deactivated'),
                });
              }
            }
          });
        }

        if (firestoreStaff.length > 0) {
          this.mergeFirestoreStaff(firestoreStaff);
        }
        this.staffLoaded = true;
        this.lastStaffSyncAt = Date.now();
        perfMonitor.end('staffSync', { count: firestoreStaff.length });
      } catch (err: any) {
        perfMonitor.end('staffSync', { status: 'error' });
        console.warn('[DataService] Firestore staff sync notice:', err?.message || err);
        this.staffLoaded = true;
      }
    })().finally(() => {
      this.inFlightStaffPromise = null;
    });
    return this.inFlightStaffPromise;
  }

  private mergeFirestoreStaff(firestoreStaff: StaffUser[]): void {
    if (!Array.isArray(firestoreStaff) || firestoreStaff.length === 0) return;
    const decommissionedStaffIds = new Set(['counsellor-micheal', 'counsellor-celia']);
    const decommissionedEmails = new Set([
      'micheal.akinniku@gamblepause.org',
      'celia.badmus@gamblepause.org',
    ]);

    const staffMap = new Map<string, StaffUser>();

    for (const fs of firestoreStaff) {
      const fsEmail = (fs.email || '').toLowerCase().trim();
      if (decommissionedStaffIds.has(fs.id) || decommissionedEmails.has(fsEmail)) {
        continue;
      }
      staffMap.set(fs.id, fs);
    }

    for (const s of this.staff) {
      const sEmail = (s.email || '').toLowerCase().trim();
      if (decommissionedStaffIds.has(s.id) || decommissionedEmails.has(sEmail)) {
        continue;
      }
      if (!staffMap.has(s.id)) {
        staffMap.set(s.id, s);
      }
    }

    this.staff = Array.from(staffMap.values()).filter((s) => {
      const sEmail = (s.email || '').toLowerCase().trim();
      return !decommissionedStaffIds.has(s.id) && !decommissionedEmails.has(sEmail);
    });
    this.cleanseStaleStaff();
    this.notify();
  }

  private mapAssessmentDoc(docId: string, data: any, fallbackName: string = 'Client'): AssessmentSubmission {
    return {
      id: data.id || docId,
      clientId: data.clientId,
      clientName: data.clientName || fallbackName,
      formId: data.formId,
      formName: data.formTitle || data.formName || 'Assessment',
      stageId: data.stageId || 'stage-initial',
      submittedAt: data.submittedAt || new Date().toISOString(),
      answers: Array.isArray(data.answers) ? data.answers : [],
      totalScore: typeof data.totalScore === 'number' ? data.totalScore : (typeof data.score === 'number' ? data.score : undefined),
      section5Score: typeof data.section5Score === 'number' ? data.section5Score : undefined,
      gpdsScore: typeof data.gpdsScore === 'number' ? data.gpdsScore : undefined,
      scoreRiskLevel: data.scoreRiskLevel || data.severity || data.riskLevel,
      status: data.status || 'Completed',
      counsellorNotes: data.counsellorNotes,
    };
  }

  /**
   * Authoritative, non-persistent on-demand synchronization of assessment responses from Cloud Firestore.
   * Never drops authenticated session or demotes roles on secondary failure.
   */
  public async syncAssessmentResponsesFromFirestore(): Promise<void> {
    if (!db || !isFirebaseConfigured) return;
    const user = authService.getCurrentUser();
    if (!user) return;

    this.submissionsStatus = 'loading';
    this.submissionsError = null;
    this.notify();
    perfMonitor.start('submissionsSync');

    if (user.role === 'Client') {
      const clientAuthUid = auth.currentUser?.uid || user.id;
      if (!clientAuthUid) {
        this.submissionsStatus = 'loaded';
        this.submissionsLoaded = true;
        perfMonitor.end('submissionsSync', { role: 'Client', count: 0 });
        return;
      }
      try {
        const snap = await withFirestoreRetry(
          'clientSubmissionsSync',
          () => getDocs(query(collection(db!, 'assessmentResponses'), where('authUid', '==', clientAuthUid))),
          { path: 'assessmentResponses', operationType: OperationType.LIST }
        );
        const firestoreSubmissions: AssessmentSubmission[] = [];
        snap.forEach((docSnap) => {
          const data = docSnap.data();
          if (data && data.clientId) {
            firestoreSubmissions.push(this.mapAssessmentDoc(docSnap.id, data));
          }
        });
        this.submissionsLoaded = true;
        this.submissionsStatus = 'loaded';
        this.mergeFirestoreSubmissions(firestoreSubmissions, true);
        perfMonitor.end('submissionsSync', { role: 'Client', count: firestoreSubmissions.length });
      } catch (err: any) {
        console.warn('[DataService] Client own assessmentResponses sync notice:', err?.message || err);
        this.submissionsStatus = 'error';
        this.submissionsError = err?.message || 'Unable to load assessment history.';
        perfMonitor.end('submissionsSync', { role: 'Client', status: 'error' });
        this.notify();
      }
      return;
    }

    if (user.role === 'Counsellor') {
      // Batched parallel 'in' queries (max 30 clientIds per query) replace sequential N+1 loop
      try {
        const assignedClients = this.getClients();
        const clientById = new Map(assignedClients.map((c) => [c.id, c]));
        const clientIds = assignedClients.map((c) => c.id).filter(Boolean);

        if (clientIds.length === 0) {
          this.submissionsLoaded = true;
          this.submissionsStatus = 'loaded';
          perfMonitor.end('submissionsSync', { role: 'Counsellor', count: 0 });
          this.notify();
          return;
        }

        const chunks: string[][] = [];
        for (let i = 0; i < clientIds.length; i += 30) {
          chunks.push(clientIds.slice(i, i + 30));
        }

        const firestoreSubmissions: AssessmentSubmission[] = [];
        await Promise.all(
          chunks.map(async (chunk) => {
            try {
              const snap = await withFirestoreRetry(
                'counsellorSubmissionsChunk',
                () => getDocs(query(collection(db!, 'assessmentResponses'), where('clientId', 'in', chunk))),
                { path: 'assessmentResponses', operationType: OperationType.LIST }
              );
              snap.forEach((docSnap) => {
                const data = docSnap.data();
                if (data && data.clientId) {
                  const cl = clientById.get(data.clientId);
                  const fallbackName = cl ? (cl.fullName || `${cl.firstName} ${cl.lastName}`.trim()) : 'Client';
                  firestoreSubmissions.push(this.mapAssessmentDoc(docSnap.id, data, fallbackName));
                }
              });
            } catch {
              await Promise.allSettled(
                chunk.map(async (cid) => {
                  try {
                    const snap = await getDocs(query(collection(db!, 'assessmentResponses'), where('clientId', '==', cid)));
                    snap.forEach((docSnap) => {
                      const data = docSnap.data();
                      if (data && data.clientId) {
                        const cl = clientById.get(data.clientId);
                        const fallbackName = cl ? (cl.fullName || `${cl.firstName} ${cl.lastName}`.trim()) : 'Client';
                        firestoreSubmissions.push(this.mapAssessmentDoc(docSnap.id, data, fallbackName));
                      }
                    });
                  } catch {}
                })
              );
            }
          })
        );

        this.submissionsLoaded = true;
        this.submissionsStatus = 'loaded';
        this.mergeFirestoreSubmissions(firestoreSubmissions, true);
        perfMonitor.end('submissionsSync', { role: 'Counsellor', count: firestoreSubmissions.length });
      } catch (err: any) {
        console.warn('[DataService] Counsellor assessmentResponses sync notice:', err?.message || err);
        this.submissionsStatus = 'error';
        this.submissionsError = err?.message || 'Unable to load caseload assessments.';
        perfMonitor.end('submissionsSync', { role: 'Counsellor', status: 'error' });
        this.notify();
      }
      return;
    }

    const userEmailLower = (user.email || '').toLowerCase();
    const isAuthorizedForGlobalSubmissions =
      user.role === 'Super Admin' ||
      user.role === 'Analyst' ||
      user.role === 'Analyst / Viewer' ||
      ['ayodejiharbiodun24@gmail.com', 'ladipo.abiose@gamblepause.org', 'stevobenjo@gmail.com', 'harbiodunjay2027@gmail.com'].includes(
        userEmailLower
      );
    if (!isAuthorizedForGlobalSubmissions) {
      this.submissionsStatus = 'loaded';
      perfMonitor.end('submissionsSync', { status: 'skipped' });
      return;
    }

    try {
      if (this.firestoreAssessmentResponsesUnsubscribe) {
        this.firestoreAssessmentResponsesUnsubscribe();
        this.firestoreAssessmentResponsesUnsubscribe = null;
      }

      const snapshot = await withFirestoreRetry(
        'globalSubmissionsSync',
        () => getDocs(collection(db!, 'assessmentResponses')),
        { path: 'assessmentResponses', operationType: OperationType.LIST, timeoutMs: 18000 }
      );
      const firestoreSubmissions: AssessmentSubmission[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        if (data && data.clientId) {
          firestoreSubmissions.push(this.mapAssessmentDoc(docSnap.id, data));
        }
      });
      this.submissionsLoaded = true;
      this.submissionsStatus = 'loaded';
      this.submissionsError = null;
      this.mergeFirestoreSubmissions(firestoreSubmissions, true);
      perfMonitor.end('submissionsSync', { count: firestoreSubmissions.length });
    } catch (err: any) {
      console.warn('[DataService] Firestore assessmentResponses sync notice:', err?.message || err);
      this.submissionsStatus = 'error';
      this.submissionsError = err?.message || 'Unable to load assessment responses from Cloud Firestore.';
      perfMonitor.end('submissionsSync', { status: 'error' });
      this.notify();
    }
  }

  private mergeFirestoreSubmissions(firestoreSubmissions: AssessmentSubmission[], emitNotify: boolean = true): void {
    if (!Array.isArray(firestoreSubmissions)) return;
    if (firestoreSubmissions.length === 0 && this.submissions.length === 0) {
      if (emitNotify) this.notify();
      return;
    }
    const subMap = new Map<string, AssessmentSubmission>();
    for (const s of this.submissions) {
      subMap.set(s.id, s);
    }
    for (const fs of firestoreSubmissions) {
      subMap.set(fs.id, fs);
    }
    this.submissions = Array.from(subMap.values()).sort(
      (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
    );
    if (emitNotify) {
      this.notify();
    }
  }

  /**
   * Authoritative synchronization of counsellor assignments from Cloud Firestore
   */
  public async syncAssignmentsFromFirestore(): Promise<void> {
    if (!db || !isFirebaseConfigured) return;
    const user = authService.getCurrentUser();
    if (!user) return;

    this.assignmentsStatus = 'loading';
    this.assignmentsError = null;

    if (user.role === 'Counsellor') {
      try {
        const asgnsMap = new Map<string, CounsellorAssignmentHistory>();
        const userEmail = (user.email || '').toLowerCase().trim();
        const staffMember = this.staff.find(
          (s) => s.authUid === user.id || s.id === user.id || (userEmail && (s.email || '').toLowerCase() === userEmail)
        );
        const staffId = staffMember?.id;

        const queries: Promise<void>[] = [
          getDocs(query(collection(db, 'counsellorAssignments'), where('newCounsellorId', '==', user.id)))
            .then((snapId) => {
              snapId.forEach((docSnap) => {
                const data = docSnap.data() as CounsellorAssignmentHistory;
                if (data && data.clientId) asgnsMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
              });
            })
            .catch((e) => console.warn('[DataService] Counsellor assignments by user.id notice:', e?.message || e)),
          getDocs(query(collection(db, 'counsellorAssignments'), where('newCounsellorAuthUid', '==', user.id)))
            .then((snapAuthUid) => {
              snapAuthUid.forEach((docSnap) => {
                const data = docSnap.data() as CounsellorAssignmentHistory;
                if (data && data.clientId) asgnsMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
              });
            })
            .catch(() => {}),
        ];

        if (staffId && staffId !== user.id) {
          queries.push(
            getDocs(query(collection(db, 'counsellorAssignments'), where('newCounsellorId', '==', staffId)))
              .then((snapStaff) => {
                snapStaff.forEach((docSnap) => {
                  const data = docSnap.data() as CounsellorAssignmentHistory;
                  if (data && data.clientId) asgnsMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
                });
              })
              .catch(() => {})
          );
        }

        await Promise.allSettled(queries);

        const firestoreAssignments = Array.from(asgnsMap.values());
        if (firestoreAssignments.length > 0) {
          const asgnMap = new Map<string, CounsellorAssignmentHistory>();
          for (const a of this.counsellorAssignments) asgnMap.set(a.id, a);
          for (const fa of firestoreAssignments) asgnMap.set(fa.id, fa);
          this.counsellorAssignments = Array.from(asgnMap.values()).sort(
            (a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime()
          );
        }
        this.assignmentsStatus = 'loaded';
        this.notify();
      } catch (err: any) {
        this.assignmentsStatus = 'error';
        this.assignmentsError = err?.message || 'Unable to load assignments.';
        console.warn('[DataService] Counsellor assignments sync notice:', err?.message || err);
      }
      return;
    }

    const userEmailLower = (user.email || '').toLowerCase();
    const isSuperAdminUser =
      user.role === 'Super Admin' ||
      ['ayodejiharbiodun24@gmail.com', 'ladipo.abiose@gamblepause.org', 'stevobenjo@gmail.com'].includes(userEmailLower);
    if (!isSuperAdminUser) {
      this.assignmentsStatus = 'loaded';
      return;
    }

    try {
      const snap = await withFirestoreRetry(
        'assignmentsSync',
        () => getDocs(collection(db!, 'counsellorAssignments')),
        { path: 'counsellorAssignments', operationType: OperationType.LIST }
      );
      const firestoreAssignments: CounsellorAssignmentHistory[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as CounsellorAssignmentHistory;
        if (data && data.clientId && data.newCounsellorId) {
          firestoreAssignments.push({
            ...data,
            id: data.id || docSnap.id,
          });
        }
      });
      const asgnMap = new Map<string, CounsellorAssignmentHistory>();
      for (const fa of firestoreAssignments) {
        asgnMap.set(fa.id, fa);
      }
      this.counsellorAssignments = Array.from(asgnMap.values()).sort(
        (a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime()
      );
      this.assignmentsStatus = 'loaded';
      this.notify();
    } catch (err: any) {
      this.assignmentsStatus = 'error';
      this.assignmentsError = err?.message || 'Unable to load assignments.';
      console.warn('[DataService] Firestore assignments sync notice:', err?.message || err);
      this.notify();
    }
  }

  /**
   * Authoritative synchronization of forms and workflows from Cloud Firestore.
   * Uses single onSnapshot listeners without redundant initial getDocs reads.
   */
  public async syncFormsAndWorkflowsFromFirestore(): Promise<void> {
    if (!db || !isFirebaseConfigured) return;
    try {
      if (!this.firestoreFormsUnsubscribe) {
        this.firestoreFormsUnsubscribe = onSnapshot(
          collection(db, 'forms'),
          (snapshot) => {
            if (snapshot.empty) {
              // Only Super Admin is permitted to seed forms by firestore.rules
              if (authService.isSuperAdmin()) {
                for (const f of INITIAL_FORMS) {
                  setDoc(doc(db!, 'forms', f.id), cleanForFirestore(f), { merge: true }).catch(() => {});
                }
              }
              return;
            }
            const realtimeForms: FormDefinition[] = [];
            snapshot.forEach((docSnap) => {
              const data = docSnap.data() as FormDefinition;
              if (data && data.name) {
                realtimeForms.push({ ...data, id: data.id || docSnap.id });
              }
            });
            if (realtimeForms.length > 0) {
              this.forms = realtimeForms.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
              this.saveToStorage([STORAGE_KEYS.FORMS]);
              this.notify();
            }
          },
          (err) => {
            console.warn('[DataService] Firestore forms listener notice:', err?.message || err);
          }
        );
      }

      if (!this.firestoreWorkflowsUnsubscribe) {
        this.firestoreWorkflowsUnsubscribe = onSnapshot(
          collection(db, 'workflows'),
          (snapshot) => {
            const realtimeWfs: WorkflowStage[] = [];
            snapshot.forEach((docSnap) => {
              const data = docSnap.data() as WorkflowStage;
              if (data && data.stageName) {
                realtimeWfs.push({ ...data, id: data.id || docSnap.id });
              }
            });
            if (realtimeWfs.length > 0) {
              this.workflows = realtimeWfs.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
              this.cleanseWorkflows();
              this.saveToStorage([STORAGE_KEYS.WORKFLOWS]);
              this.notify();
            }
          },
          (err) => {
            console.warn('[DataService] Firestore workflows listener notice:', err?.message || err);
          }
        );
      }
    } catch (err: any) {
      console.warn('[DataService] Firestore forms/workflows sync notice:', err?.message || err);
    }
  }

  /**
   * Authoritative synchronization of notifications from Cloud Firestore
   */
  public async syncNotificationsFromFirestore(): Promise<void> {
    if (!db || !isFirebaseConfigured) return;
    const user = authService.getCurrentUser();
    if (!user) return;

    if (user.role === 'Counsellor') {
      if (this.firestoreNotificationsUnsubscribe) {
        this.firestoreNotificationsUnsubscribe();
        this.firestoreNotificationsUnsubscribe = null;
      }

      const staffMember = this.staff.find(
        (s) => s.authUid === user.id || s.id === user.id
      );
      const staffId = staffMember?.id;

      const byIdMap = new Map<string, NotificationLog>();
      const byAuthUidMap = new Map<string, NotificationLog>();
      const byStaffIdMap = new Map<string, NotificationLog>();
      const unsubs: (() => void)[] = [];

      const publishMerged = () => {
        const merged = new Map<string, NotificationLog>();
        byStaffIdMap.forEach((n, id) => merged.set(id, n));
        byAuthUidMap.forEach((n, id) => merged.set(id, n));
        byIdMap.forEach((n, id) => merged.set(id, n));
        this.notifications = Array.from(merged.values()).sort(
          (a, b) => new Date(b.scheduledFor || b.sentAt || 0).getTime() - new Date(a.scheduledFor || a.sentAt || 0).getTime()
        );
        this.notificationsStatus = 'loaded';
        this.notify();
      };

      try {
        this.notificationsStatus = 'loading';
        const qId = query(collection(db, 'notifications'), where('counsellorId', '==', user.id));
        unsubs.push(
          onSnapshot(
            qId,
            (snap) => {
              byIdMap.clear();
              snap.forEach((docSnap) => {
                const data = docSnap.data() as NotificationLog;
                if (data && data.messageBody) byIdMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
              });
              publishMerged();
            },
            (e) => console.warn('[DataService] Counsellor notifications listener notice:', e?.message || e)
          )
        );

        const qAuthUid = query(collection(db, 'notifications'), where('counsellorAuthUid', '==', user.id));
        unsubs.push(
          onSnapshot(
            qAuthUid,
            (snap) => {
              byAuthUidMap.clear();
              snap.forEach((docSnap) => {
                const data = docSnap.data() as NotificationLog;
                if (data && data.messageBody) byAuthUidMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
              });
              publishMerged();
            },
            () => {}
          )
        );

        if (staffId && staffId !== user.id) {
          const qStaffId = query(collection(db, 'notifications'), where('counsellorId', '==', staffId));
          unsubs.push(
            onSnapshot(
              qStaffId,
              (snap) => {
                byStaffIdMap.clear();
                snap.forEach((docSnap) => {
                  const data = docSnap.data() as NotificationLog;
                  if (data && data.messageBody) byStaffIdMap.set(data.id || docSnap.id, { ...data, id: data.id || docSnap.id });
                });
                publishMerged();
              },
              () => {}
            )
          );
        }

        this.firestoreNotificationsUnsubscribe = () => {
          unsubs.forEach((u) => {
            try { u(); } catch {}
          });
        };
      } catch (err: any) {
        this.notificationsStatus = 'error';
        this.notificationsError = err?.message || 'Unable to load notifications.';
        console.warn('[DataService] Counsellor notifications sync notice:', err?.message || err);
      }
      return;
    }

    const userEmailLower = (user.email || '').toLowerCase();
    const isSuperAdminUser =
      user.role === 'Super Admin' ||
      ['ayodejiharbiodun24@gmail.com', 'ladipo.abiose@gamblepause.org', 'stevobenjo@gmail.com'].includes(userEmailLower);
    if (!isSuperAdminUser) {
      this.notificationsStatus = 'loaded';
      return;
    }

    try {
      this.notificationsStatus = 'loading';
      const snap = await withFirestoreRetry(
        'notificationsSync',
        () => getDocs(collection(db!, 'notifications')),
        { path: 'notifications', operationType: OperationType.LIST }
      );
      const firestoreNotifs: NotificationLog[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as NotificationLog;
        if (data && data.messageBody) {
          firestoreNotifs.push({ ...data, id: data.id || docSnap.id });
        }
      });
      this.notifications = firestoreNotifs.sort(
        (a, b) => new Date(b.scheduledFor || b.sentAt || 0).getTime() - new Date(a.scheduledFor || a.sentAt || 0).getTime()
      );
      this.notificationsStatus = 'loaded';
      this.notificationsError = null;
      this.notify();
    } catch (err: any) {
      this.notificationsStatus = 'error';
      this.notificationsError = err?.message || 'Unable to load notifications.';
      console.warn('[DataService] Firestore notifications sync notice:', err?.message || err);
      this.notify();
    }
  }

  /**
   * Merges real Firestore clients authoritatively without keeping stale demo records
   */
  private mergeFirestoreClients(firestoreClients: Client[], emitNotify: boolean = true): void {
    if (!Array.isArray(firestoreClients)) return;

    this.clients = firestoreClients.sort((a, b) => {
      const timeA = new Date(a.registrationDate).getTime() || 0;
      const timeB = new Date(b.registrationDate).getTime() || 0;
      return timeB - timeA;
    });
    this.invalidateClientsCache();

    this.authoritativeLoaded = true;
    this.clientsLoaded = true;
    if (emitNotify) {
      this.notify();
    }
  }

  private cleanseStaleStaff() {
    const fakeNames = ['counsellor a', 'counsellor b', 'demo counsellor', 'dr. example', 'sarah', 'john'];
    const decommissionedStaffIds = new Set(['counsellor-micheal', 'counsellor-celia']);
    const decommissionedEmails = new Set([
      'micheal.akinniku@gamblepause.org',
      'celia.badmus@gamblepause.org',
    ]);

    this.staff = this.staff.filter((s) => {
      const cleanName = (s.name || '').trim().toLowerCase();
      const cleanEmail = (s.email || '').trim().toLowerCase();
      if (fakeNames.includes(cleanName)) return false;
      if (decommissionedStaffIds.has(s.id)) return false;
      if (decommissionedEmails.has(cleanEmail)) return false;
      return true;
    });
  }

  /**
   * Cleanses the assessment pipeline so that client registration/biodata (which is already
   * permanently recorded during signup/intake) does not appear as an artificial locked assessment stage,
   * and legacy 5-stage workflow records remain inactive.
   */
  private cleanseWorkflows() {
    // 1. Strip redundant standalone registration / biodata stages
    this.workflows = this.workflows.filter((w) => {
      const name = (w.stageName || '').toLowerCase().trim();
      const id = (w.id || '').toLowerCase().trim();
      const formId = (w.formId || '').toLowerCase().trim();
      if (
        name === 'client registration / biodata' ||
        name === 'registration & biodata' ||
        name === 'client registration' ||
        name === 'registration' ||
        name === 'biodata' ||
        id === 'stage-registration' ||
        id === 'stage-biodata' ||
        formId === 'biodata' ||
        formId === 'form-biodata' ||
        formId === 'form-registration'
      ) {
        return false;
      }
      return true;
    });

    // 2. Ensure legacy old 5-stage documents are strictly marked inactive
    this.workflows.forEach((w) => {
      const id = (w.id || '').toLowerCase().trim();
      const name = (w.stageName || '').toLowerCase().trim();
      if (
        id === 'stage-initial' ||
        id === 'stage-followup-1' ||
        id === 'stage-followup-2' ||
        id === 'stage-recovery' ||
        id === 'stage-final' ||
        name === 'initial assessment' ||
        name === 'follow-up assessment 1' ||
        name === 'follow-up assessment 2' ||
        name === 'recovery progress assessment' ||
        name === 'final assessment'
      ) {
        w.isActive = false;
        w.isLegacy = true;
      }
    });

    // 3. Ensure order numbers are defined
    this.workflows.forEach((w, idx) => {
      w.order = typeof w.order === 'number' ? w.order : idx + 1;
    });
  }

  public async syncWithBackend(): Promise<void> {
    // Cloud Firestore (with persistentLocalCache) is the single authoritative source of truth.
    return;
  }

  private loadFromStorage() {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
      this.forms = [...INITIAL_FORMS];
      this.workflows = [...INITIAL_WORKFLOW_STAGES];
      this.cleanseWorkflows();
      return;
    }
    try {
      // Purge any legacy clinical PHI payloads from localStorage; IndexedDB persistentLocalCache is used instead
      localStorage.removeItem(STORAGE_KEYS.CLIENTS);
      localStorage.removeItem(STORAGE_KEYS.SUBMISSIONS);
      localStorage.removeItem(STORAGE_KEYS.CASE_NOTES);
      localStorage.removeItem(STORAGE_KEYS.STAFF);
      localStorage.removeItem(STORAGE_KEYS.NOTIFICATIONS);
      localStorage.removeItem(STORAGE_KEYS.AUDIT_LOGS);
      localStorage.removeItem(STORAGE_KEYS.COUNSELLOR_ASSIGNMENTS);

      const storedForms = localStorage.getItem(STORAGE_KEYS.FORMS);
      const storedWorkflows = localStorage.getItem(STORAGE_KEYS.WORKFLOWS);
      const storedSettings = localStorage.getItem(STORAGE_KEYS.SETTINGS);
      this.forms = storedForms ? JSON.parse(storedForms) : [...INITIAL_FORMS];
      this.workflows = storedWorkflows ? JSON.parse(storedWorkflows) : [...INITIAL_WORKFLOW_STAGES];
      if (storedSettings) {
        const parsedSettings = JSON.parse(storedSettings);
        if (parsedSettings?.assessmentAccessMode === 'scheduled' || parsedSettings?.assessmentAccessMode === 'testing') {
          this.assessmentAccessMode = parsedSettings.assessmentAccessMode;
        }
      }

      this.clients = [];
      this.invalidateClientsCache();
      this.submissions = [];
      this.caseNotes = [];
      this.staff = [];
      this.notifications = [];
      this.auditLogs = [];
      this.counsellorAssignments = [];
      this.cleanseWorkflows();
    } catch (e) {
      console.error('Error loading schema defaults from localStorage, resetting schema defaults', e);
      this.forms = [...INITIAL_FORMS];
      this.workflows = [...INITIAL_WORKFLOW_STAGES];
      this.clients = [];
      this.invalidateClientsCache();
      this.submissions = [];
      this.caseNotes = [];
      this.staff = [];
      this.notifications = [];
      this.auditLogs = [];
      this.counsellorAssignments = [];
      this.cleanseWorkflows();
    }
  }

  private flushDirtyStorageKeys() {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    const keys = Array.from(this.dirtyStorageKeys);
    this.dirtyStorageKeys.clear();
    for (const key of keys) {
      try {
        if (key === STORAGE_KEYS.FORMS) localStorage.setItem(key, JSON.stringify(this.forms));
        else if (key === STORAGE_KEYS.WORKFLOWS) localStorage.setItem(key, JSON.stringify(this.workflows));
        else if (key === STORAGE_KEYS.SETTINGS)
          localStorage.setItem(key, JSON.stringify({ assessmentAccessMode: this.assessmentAccessMode }));
      } catch (e) {
        console.warn('Error saving key to localStorage:', key, e);
      }
    }
  }

  private saveToStorage(keys?: string[]) {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
      return;
    }
    const allowedNonPhiKeys = new Set([STORAGE_KEYS.FORMS, STORAGE_KEYS.WORKFLOWS, STORAGE_KEYS.SETTINGS]);
    const targetKeys =
      keys && keys.length > 0
        ? keys.filter((k) => allowedNonPhiKeys.has(k))
        : [STORAGE_KEYS.FORMS, STORAGE_KEYS.WORKFLOWS, STORAGE_KEYS.SETTINGS];

    if (targetKeys.length === 0) return;
    targetKeys.forEach((k) => this.dirtyStorageKeys.add(k));

    if (this.storageFlushTimer) {
      clearTimeout(this.storageFlushTimer);
    }
    this.storageFlushTimer = setTimeout(() => {
      this.storageFlushTimer = null;
      this.flushDirtyStorageKeys();
    }, 100);
  }

  public subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public onStatusChange(
    listener: (client: Client, oldStatus: ClientStatus, newStatus: ClientStatus) => void
  ) {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private notify() {
    this.invalidateReadCaches();
    this.listeners.forEach((listener) => listener());
  }

  public resetToDefaults() {
    this.clients = [...INITIAL_CLIENTS];
    this.forms = [...INITIAL_FORMS];
    this.workflows = [...INITIAL_WORKFLOW_STAGES];
    this.submissions = [...INITIAL_SUBMISSIONS];
    this.caseNotes = [...INITIAL_CASE_NOTES];
    this.staff = [...INITIAL_STAFF];
    this.notifications = [...INITIAL_NOTIFICATIONS];
    this.auditLogs = [...INITIAL_AUDIT_LOGS];
    this.counsellorAssignments = [...INITIAL_ASSIGNMENTS];
    this.saveToStorage();
    this.logAudit('SYSTEM_RESET', 'System', 'all', 'Reset all records to initial demonstration data.');
  }

  // --- Current User Helper ---
  public getCurrentUser(): StaffUser {
    const authUser = authService.getCurrentUser();
    if (authUser) {
      const match = this.staff.find((s) => s.id === authUser.id || s.email.toLowerCase() === authUser.email.toLowerCase());
      if (match) return match;
      return {
        id: authUser.id,
        name: authUser.name,
        email: authUser.email,
        role: (authUser.role === 'Client' ? 'Staff' : authUser.role) as any,
        assignedClientsCount: 0,
        active: true,
      };
    }
    // Return placeholder when unauthenticated
    return this.staff[0];
  }

  public setCurrentUser(user: StaffUser) {
    this.logAudit('AUTH_SWITCH', 'Staff', user.id, `Switched current session user to ${user.name} (${user.role})`);
  }

  // --- Audit Logs ---
  public getAuditLogs(): AuditLogEntry[] {
    const user = authService.getCurrentUser();
    if (!user || user.role !== 'Super Admin') return [];
    return [...this.auditLogs].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }

  public logAudit(action: string, targetType: AuditLogEntry['targetType'], targetId: string, details: string) {
    const user = authService.getCurrentUser();
    const entry: AuditLogEntry = {
      id: `aud-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      userId: user?.id || 'system',
      userName: user?.name || 'GamblePause System',
      userRole: user?.role || 'System',
      action,
      targetType,
      targetId,
      details,
    };
    this.auditLogs.unshift(entry);
    if (this.auditLogs.length > 200) {
      this.auditLogs.pop();
    }
    this.saveToStorage();
  }

  // --- Clients with STRICT ROLE-BASED ACCESS CONTROL (stable cached reference per version/user) ---
  public getClients(includeNonGenuine: boolean = false): Client[] {
    const user = authService.getCurrentUser();
    if (!user) {
      // Unauthenticated users NEVER receive client data
      return [];
    }

    const cacheKey = `${this.readCacheVersion}:${user.id}:${user.role}:${user.clientId || ''}:${includeNonGenuine ? '1' : '0'}`;
    const cached = this.clientsViewCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    if (
      !includeNonGenuine &&
      (user.role === 'Super Admin' ||
        user.role === 'Staff' ||
        user.role === 'Analyst / Viewer' ||
        user.role === 'Analyst')
    ) {
      if (!this.genuineClientsCache) {
        this.genuineClientsCache = this.clients.filter(isGenuineClient);
      }
      this.clientsViewCache.set(cacheKey, this.genuineClientsCache);
      return this.genuineClientsCache;
    }

    let result: Client[] = [];
    if (user.role === 'Super Admin') {
      result = [...this.clients];
    } else if (user.role === 'Counsellor') {
      // Counsellor sees ONLY clients assigned via Firebase Auth UID or verified immutable /staff/{id}
      const staffMember = this.staff.find(
        (s) => s.authUid === user.id || s.id === user.id
      );
      const staffId = staffMember?.id;

      result = this.clients.filter((c) => {
        const assignedUid = (c.assignedCounsellorAuthUid || '').trim();
        if (assignedUid) {
          return assignedUid === user.id;
        }
        const assignedId = (c.assignedCounsellorId || '').trim();
        return assignedId === user.id || Boolean(staffId && assignedId === staffId);
      });
    } else if (user.role === 'Client') {
      // Client sees ONLY their own client record (by clientId or matching authUid)
      result = this.clients.filter((c) => c.id === user.clientId || c.authUid === user.id);
      this.clientsViewCache.set(cacheKey, result);
      return result;
    } else if (user.role === 'Staff' || user.role === 'Analyst / Viewer' || user.role === 'Analyst') {
      result = [...this.clients];
    }

    if (!includeNonGenuine) {
      result = result.filter(isGenuineClient);
    }

    this.clientsViewCache.set(cacheKey, result);
    return result;
  }

  /**
   * Authoritative lookup of client profile by authenticated Firebase UID
   * Uses query where('authUid', '==', authUid) directly against Firestore
   */
  public async getClientByAuthUid(authUid: string): Promise<Client | undefined> {
    if (!authUid) return undefined;

    // First check in-memory cache
    const existing = this.clients.find((c) => c.authUid === authUid && !c.isDemo);
    if (existing) {
      return existing;
    }

    if (db && isFirebaseConfigured) {
      try {
        const snap = await withFirestoreRetry(
          'getClientByAuthUid',
          () => getDocs(query(collection(db!, 'clients'), where('authUid', '==', authUid), limit(1))),
          { path: 'clients', operationType: OperationType.LIST }
        );
        if (!snap.empty) {
          const docSnap = snap.docs[0];
          const data = docSnap.data() as Client;
          if (data && data.id) {
            const clientRecord: Client = {
              ...data,
              isDemo: Boolean(data.isDemo),
            };
            const currentUser = authService.getCurrentUser();
            if (currentUser?.role === 'Client') {
              const existingIndex = this.clients.findIndex((c) => c.id === clientRecord.id);
              if (existingIndex >= 0) {
                this.clients[existingIndex] = clientRecord;
              } else {
                this.clients.unshift(clientRecord);
              }
              this.invalidateClientsCache();
            } else {
              const existingIndex = this.clients.findIndex((c) => c.id === clientRecord.id);
              if (existingIndex >= 0) {
                this.clients[existingIndex] = clientRecord;
                this.invalidateClientsCache();
              }
            }
            return clientRecord;
          }
        }
      } catch (err: any) {
        console.warn('[DataService] Error querying client by authUid:', err?.message || err);
      }
    }

    return existing;
  }

  public getClientById(id: string): Client | undefined {
    const user = authService.getCurrentUser();
    if (!user) return undefined;

    // Direct match by ID
    const client = this.clients.find((c) => c.id === id);
    if (!client) return undefined;

    if (user.role === 'Super Admin' || user.role === 'Staff' || user.role === 'Analyst / Viewer' || user.role === 'Analyst') {
      return client;
    }

    if (user.role === 'Client') {
      if (user.clientId === client.id || client.authUid === user.id) return client;
      return undefined;
    }

    if (user.role === 'Counsellor') {
      const staffMember = this.staff.find(
        (s) => s.authUid === user.id || s.id === user.id
      );
      const staffId = staffMember?.id;

      const assignedUid = (client.assignedCounsellorAuthUid || '').trim();
      const isAssigned = assignedUid
        ? assignedUid === user.id
        : (client.assignedCounsellorId || '').trim() === user.id ||
          Boolean(staffId && (client.assignedCounsellorId || '').trim() === staffId);
      if (isAssigned) return client;
      return undefined;
    }

    return undefined;
  }

  /**
   * Internal / Secure Token lookup for personalized assessment links
   * Token is an unguessable hash (e.g. sec_tok_...) and does not expose client ID in URL
   */
  public getClientByAccessKey(key: string): Client | undefined {
    if (!key || key.length < 8) return undefined;
    return this.clients.find((c) => c.secureAccessKey === key);
  }

  /**
   * Resolves a personalized assessment token to assessment metadata
   */
  public resolveSecureToken(token: string): {
    valid: boolean;
    client?: Client;
    form?: FormDefinition;
    isCompleted?: boolean;
    isExpired?: boolean;
    error?: string;
  } {
    const client = this.getClientByAccessKey(token);
    if (!client) {
      return {
        valid: false,
        error: 'Invalid or unrecognized assessment link.',
      };
    }

    const targetFormId = client.nextAssessmentId || client.currentStageId || 'form-recovery-1';
    const form = this.forms.find((f) => f.id === targetFormId) || this.forms[0];

    const existingSubmissions = this.submissions.filter((s) => s.clientId === client.id);
    const prior = existingSubmissions.find((s) => s.formId === form?.id || s.formName === form?.name);

    if (prior && client.nextAssessmentId !== form?.id) {
      return {
        valid: true,
        client,
        form,
        isCompleted: true,
      };
    }

    return {
      valid: true,
      client,
      form,
      isCompleted: false,
    };
  }

  /**
   * Asynchronous token resolution that also hydrates the client & their prior assessment
   * responses from Cloud Firestore when an authenticated session hasn't loaded them yet.
   */
  public async resolveSecureTokenAsync(token: string): Promise<{
    valid: boolean;
    client?: Client;
    form?: FormDefinition;
    isCompleted?: boolean;
    isExpired?: boolean;
    error?: string;
  }> {
    if (!token || token.length < 8) {
      return { valid: false, error: 'Invalid or unrecognized assessment link.' };
    }

    let client = this.getClientByAccessKey(token);
    if (!client && db && isFirebaseConfigured && auth.currentUser) {
      try {
        const snap = await getDocs(query(collection(db, 'clients'), where('secureAccessKey', '==', token), limit(1)));
        if (!snap.empty) {
          const data = snap.docs[0].data() as Client;
          if (data && data.id) {
            client = { ...data, isDemo: Boolean(data.isDemo) };
            const idx = this.clients.findIndex((c) => c.id === client!.id);
            if (idx >= 0) this.clients[idx] = client;
            else this.clients.unshift(client);
            this.invalidateClientsCache();
          }
        }
      } catch (err: any) {
        console.warn('[DataService] Async token lookup notice:', err?.message || err);
      }
    }

    if (client && auth.currentUser) {
      await this.fetchClientDetailBundle(client.id).catch(() => {});
    }

    return this.resolveSecureToken(token);
  }

  public async generateNextClientId(): Promise<string> {
    const BASELINE_FLOOR = 3000;

    // 1. Query authenticated server atomic counter endpoint when user session & Admin SDK are available
    try {
      const idToken = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
      if (idToken) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2500);
        const res = await fetch(resolveApiUrl('/api/clients/next-id'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (res.ok) {
          const data = await res.json();
          if (data && data.allocated === true && data.nextId) {
            const match = String(data.nextId).match(/^GP-(\d+)$/i);
            if (match) {
              const num = parseInt(match[1], 10);
              if (!isNaN(num) && num > BASELINE_FLOOR) {
                localStorage.setItem('gp_last_client_seq', String(num));
                return data.nextId;
              }
            }
          }
        }
      }
    } catch {
      // Backend not reachable or Admin SDK not configured; use client-side derivation + collision probe
    }

    // 2. Scan in-memory clients
    const existingNumbers = this.clients
      .map((c) => {
        const match = c.id.match(/^GP-(\d+)$/i);
        return match ? parseInt(match[1], 10) : 0;
      })
      .filter((n) => !isNaN(n));

    // 3. Scan stored sequence in localStorage
    const storedSeq = parseInt(localStorage.getItem('gp_last_client_seq') || '0', 10);
    if (!isNaN(storedSeq) && storedSeq > 0) {
      existingNumbers.push(storedSeq);
    }

    const maxNum = Math.max(BASELINE_FLOOR, ...existingNumbers);
    const nextNum = maxNum + 1;
    localStorage.setItem('gp_last_client_seq', String(nextNum));

    return `GP-${String(nextNum).padStart(4, '0')}`;
  }

  private enqueueWelcomeCommunicationsForClient(client: Client, timestampIso: string) {
    const alreadyHasWelcome = this.notifications.some(
      (n) => n.clientId === client.id && n.triggerType === 'Welcome'
    );
    if (alreadyHasWelcome) return;

    this.queueNotification({
      clientId: client.id,
      clientName: `${client.firstName} ${client.lastName}`,
      channel: 'Email',
      recipient: client.email,
      subject: 'Welcome to GamblePause Initiative Africa',
      messageBody: `Hello ${client.firstName},\n\nThank you for taking the courageous first step with GamblePause. Your registration has been received and your unique client record is created.\n\nYour Initial Assessment is ready now. Please complete it here: https://gamblepause.org/assess/${client.secureAccessKey}\n\nWe are walking this journey with you.\n\nWarmly,\nGamblePause Initiative Africa`,
      triggerType: 'Welcome',
      status: 'Queued',
      scheduledFor: timestampIso,
    });

    this.queueNotification({
      clientId: client.id,
      clientName: `${client.firstName} ${client.lastName}`,
      channel: 'SMS',
      recipient: client.phone,
      messageBody: `GamblePause Africa: Welcome ${client.firstName}. Your assessment link is ready: https://gamblepause.org/a/${client.secureAccessKey}. We are here to support you.`,
      triggerType: 'Welcome',
      status: 'Queued',
      scheduledFor: timestampIso,
    });
  }

  public async registerClient(biodata: {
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
    maritalStatus: 'Single' | 'Married' | 'Divorced' | 'Widowed' | 'Separated';
    howHeard: string;
    emergencyContact?: { name: string; relationship: string; phone: string };
    consentGiven: boolean;
    authUid?: string;
    registrationRequestId?: string;
  }): Promise<Client> {
    const cleanCountry = String(biodata.country || '').replace(/\s+/g, ' ').trim();
    if (cleanCountry.toLowerCase() === 'other') {
      throw new Error('Please enter your actual country name instead of "Other".');
    }
    const normalizedBiodata = {
      ...biodata,
      country: cleanCountry || 'Nigeria',
    };
    const lockKey = (normalizedBiodata.authUid || normalizedBiodata.registrationRequestId || normalizedBiodata.email || 'anonymous')
      .toLowerCase()
      .trim();
    if (this.inFlightRegistrations.has(lockKey)) {
      throw new Error('Registration is already being submitted. Please wait a moment.');
    }

    const requestId =
      biodata.registrationRequestId ||
      `reg-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;

    this.inFlightRegistrations.add(lockKey);
    perfMonitor.start('registerClient');

    try {
      // Check if client record already exists for this authenticated UID (strict idempotency guard)
      if (biodata.authUid) {
        const existingClient = await this.getClientByAuthUid(biodata.authUid);
        if (existingClient) {
          return existingClient;
        }
      }

      const activeStages = this.getWorkflows(false);
      const initialStage =
        activeStages.find((w) => w.order === 1) ||
        activeStages[0] ||
        this.workflows.find((w) => w.id === 'stage-assessment-1' || w.formId === 'form-recovery-1');
      const initialForm =
        this.forms.find((f) => f.id === initialStage?.formId || f.id === 'form-recovery-1') || this.forms[0];

      const stageId = initialStage?.id || 'stage-assessment-1';
      const stageName = initialStage?.stageName || 'Assessment 1.0';
      const nextAssessmentId = initialForm?.id || 'form-recovery-1';
      const nextAssessmentName = initialForm?.name || 'Assessment 1.0';

      // =========================================================================
      // 1. PRIMARY AUTHORITATIVE SERVER-SIDE TRANSACTION (/api/clients/register)
      //    Verifies Firebase Auth user status, /staff & /users eligibility, and
      //    executes atomic round-robin rotation + idempotency lock inside Firestore.
      // =========================================================================
      if (isFirebaseConfigured && auth.currentUser) {
        let serverFallbackRequired = false;
        try {
          const idToken = await auth.currentUser.getIdToken();
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 12000);
          const resp = await fetch(resolveApiUrl('/api/clients/register'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              biodata: {
                ...normalizedBiodata,
                currentStageId: stageId,
                currentStageName: stageName,
                nextAssessmentId,
                nextAssessmentName,
                registrationRequestId: requestId,
              },
            }),
            signal: controller.signal,
          });
          clearTimeout(timeoutId);

          const payload = await resp.json().catch(() => null);
          if (resp.ok && payload && payload.allocated === true && payload.client) {
            const registeredClient = normalizeClientRecord(payload.client);
            const idx = this.clients.findIndex((c) => c.id === registeredClient.id);
            if (idx >= 0) this.clients[idx] = registeredClient;
            else this.clients.unshift(registeredClient);
            this.invalidateClientsCache();

            if (payload.assignment && !this.counsellorAssignments.some((a) => a.id === payload.assignment.id)) {
              this.counsellorAssignments.unshift(payload.assignment);
            }
            if (payload.notification && !this.notifications.some((n) => n.id === payload.notification.id)) {
              this.notifications.unshift(payload.notification);
            }

            if (!payload.deduplicated) {
              const ts = registeredClient.registrationDate || new Date().toISOString();
              this.enqueueWelcomeCommunicationsForClient(registeredClient, ts);

              if (registeredClient.assignedCounsellorId && payload.notification?.id) {
                this.dispatchCounsellorAssignmentEmail({
                  notificationId: payload.notification.id,
                  clientId: registeredClient.id,
                  counsellorId: registeredClient.assignedCounsellorId,
                }).catch((e) => console.warn('[Email Dispatch] Registration email trigger notice:', e));
              }

              this.logAudit(
                'REGISTER_CLIENT',
                'Client',
                registeredClient.id,
                registeredClient.assignedCounsellorId
                  ? `Client ${registeredClient.firstName} ${registeredClient.lastName} registered and automatically assigned to ${registeredClient.assignedCounsellorName || registeredClient.assignedCounsellorId} via round-robin.`
                  : `Client ${registeredClient.firstName} ${registeredClient.lastName} registered as unassigned (no active counsellor available).`
              );
            }

            await authService.registerClientCredentials(
              registeredClient.id,
              registeredClient.email,
              registeredClient.firstName,
              registeredClient.lastName
            );

            this.notify();
            return registeredClient;
          }

          if (payload && payload.fallbackRequired) {
            serverFallbackRequired = true;
          } else if (!resp.ok) {
            throw new Error(payload?.error || `Server registration failed (${resp.status}).`);
          } else {
            serverFallbackRequired = true;
          }
        } catch (apiErr: any) {
          if (apiErr?.name === 'AbortError' || apiErr?.message?.includes('Failed to fetch')) {
            serverFallbackRequired = true;
          } else if (!serverFallbackRequired) {
            throw apiErr;
          }
        }

        // =========================================================================
        // 2. FALLBACK WHEN SERVER ADMIN CREDENTIALS ARE NOT CONFIGURED
        // =========================================================================
        if (serverFallbackRequired && db) {
          const currentUser = authService.getCurrentUser();
          const isAuthorizedAdminCaller = Boolean(
            currentUser &&
              (currentUser.role === 'Super Admin' ||
                currentUser.role === 'Staff' ||
                authService.isSuperAdmin())
          );

          if (isAuthorizedAdminCaller) {
            // 2a. Super Admin / Staff fallback: fresh server read of /staff & /users + atomic Firestore runTransaction
            const [staffSnap, usersSnap] = await Promise.all([
              getDocsFromServer(query(collection(db, 'staff'), where('role', '==', 'Counsellor'))),
              getDocsFromServer(collection(db, 'users')),
            ]);

            const staffRefIds: string[] = [];
            staffSnap.forEach((d) => staffRefIds.push(d.id));
            const userRefIds = new Set<string>();
            usersSnap.forEach((d) => userRefIds.add(d.id));

            // Seed scannedMax if settings/counters missing
            const counterRef = doc(db, 'settings', 'counters');
            const counterPreSnap = await getDoc(counterRef);
            const BASELINE_FLOOR = 3000;
            let scannedMax = BASELINE_FLOOR;
            if (!counterPreSnap.exists() || typeof counterPreSnap.data()?.clientSeq !== 'number') {
              const existingClientsSnap = await getDocs(collection(db, 'clients'));
              existingClientsSnap.forEach((docSnap) => {
                const idStr = String(docSnap.data()?.id || docSnap.id || '');
                const m = idStr.match(/^GP-(\d+)$/i);
                if (m) {
                  const num = parseInt(m[1], 10);
                  if (!isNaN(num) && num > scannedMax) scannedMax = num;
                }
              });
            }

            const sanitizedLockId = (biodata.authUid ? `uid_${biodata.authUid}` : `req_${requestId}`)
              .replace(/[^a-zA-Z0-9_-]/g, '_')
              .slice(0, 120);
            const lockRef = doc(db, 'registrationLocks', sanitizedLockId);

            const txResult = await runTransaction(db, async (tx) => {
              // Phase 1: Document reads inside transaction
              const [lockSnap, counterSnap] = await Promise.all([
                tx.get(lockRef),
                tx.get(counterRef),
              ]);

              if (lockSnap.exists()) {
                const lockedClientId = String(lockSnap.data()?.clientId || '');
                if (lockedClientId) {
                  const existingSnap = await tx.get(doc(db, 'clients', lockedClientId));
                  if (existingSnap.exists()) {
                    return {
                      deduplicated: true,
                      client: normalizeClientRecord(existingSnap.data()),
                      assignment: null as CounsellorAssignmentHistory | null,
                      notification: null as NotificationLog | null,
                    };
                  }
                }
              }

              const staffSnaps = await Promise.all(
                staffRefIds.map((id) => tx.get(doc(db!, 'staff', id)))
              );
              const staffList: StaffUser[] = [];
              const uidsToCheck = new Set<string>();
              staffSnaps.forEach((sSnap) => {
                if (sSnap.exists()) {
                  const sData = sSnap.data() as StaffUser;
                  const sRec = { ...sData, id: sData.id || sSnap.id };
                  staffList.push(sRec);
                  const uidKey = sRec.authUid || sRec.id;
                  if (uidKey && userRefIds.has(uidKey)) uidsToCheck.add(uidKey);
                }
              });

              const usersByUid = new Map<string, any>();
              if (uidsToCheck.size > 0) {
                const uidArr = Array.from(uidsToCheck);
                const uSnaps = await Promise.all(uidArr.map((u) => tx.get(doc(db!, 'users', u))));
                uSnaps.forEach((uSnap, i) => {
                  if (uSnap.exists()) usersByUid.set(uidArr[i], uSnap.data());
                });
              }

              const eligible = resolveEligibleCounsellorsClientSide(staffList, usersByUid);
              const cData = counterSnap.exists() ? counterSnap.data() : {};
              const currentSeq =
                typeof cData?.clientSeq === 'number' ? cData.clientSeq : BASELINE_FLOOR;
              const nextSeq = Math.max(currentSeq, scannedMax, BASELINE_FLOOR) + 1;
              const clientId = `GP-${String(nextSeq).padStart(4, '0')}`;
              const secureKey = `sec_${clientId.toLowerCase().replace('-', '')}_${Math.random().toString(36).substring(2, 10)}`;
              const now = new Date().toISOString();

              const workloadMap = new Map<string, number>();
              const activePool = this.clients.filter(
                (cl) => isGenuineClient(cl) && cl.status !== 'Completed' && cl.status !== 'Closed'
              );
              for (const c of eligible) {
                const count = activePool.filter((cl) => matchesCounsellorIdentity(cl, c as any)).length;
                workloadMap.set(c.id, count);
              }

              const selected =
                selectWorkloadBalancedRoundRobinCounsellor(
                  eligible,
                  workloadMap,
                  cData?.roundRobinLastCounsellorId || null
                ) ||
                selectNextRoundRobinCounsellor(
                  eligible,
                  cData?.roundRobinLastCounsellorId || null
                );

              const newClientObj: any = cleanForFirestore({
                id: clientId,
                ...normalizedBiodata,
                fullName: `${normalizedBiodata.firstName.trim()} ${normalizedBiodata.lastName.trim()}`.trim(),
                registrationDate: now,
                createdAt: now,
                registeredAt: now,
                status: 'Active',
                currentStageId: stageId,
                currentStageName: stageName,
                nextAssessmentId,
                nextAssessmentName,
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
                registrationRequestId: requestId,
                lastActivityDate: now,
                totalAssessmentsCompleted: 0,
                totalAssessmentsOverdue: 0,
                riskLevel: 'Medium',
                secureAccessKey: secureKey,
                isDemo: false,
              });

              // Phase 2: Atomic writes
              const nextRRCount = selected
                ? (typeof cData?.roundRobinAssignedCount === 'number' ? cData.roundRobinAssignedCount : 0) + 1
                : cData?.roundRobinAssignedCount || 0;

              const counterUpdate: Record<string, any> = {
                clientSeq: nextSeq,
                updatedAt: now,
              };
              if (selected) {
                counterUpdate.roundRobinLastCounsellorId = selected.id;
                counterUpdate.roundRobinLastCounsellorName = selected.name;
                counterUpdate.roundRobinAssignedCount = nextRRCount;
                counterUpdate.roundRobinLastAssignedAt = now;
              }
              tx.set(counterRef, counterUpdate, { merge: true });
              if (selected) {
                tx.set(
                  doc(db!, 'staff', selected.id),
                  { assignedClientsCount: (workloadMap.get(selected.id) ?? 0) + 1 },
                  { merge: true }
                );
              }
              tx.set(doc(db!, 'clients', clientId), newClientObj);
              tx.set(lockRef, {
                lockId: sanitizedLockId,
                clientId,
                authUid: biodata.authUid || null,
                registrationRequestId: requestId,
                assignedCounsellorId: selected ? selected.id : null,
                createdAt: now,
              });

              let asgnRec: CounsellorAssignmentHistory | null = null;
              let notifRec: NotificationLog | null = null;

              if (selected) {
                const asgnId = `asgn-rr-${Date.now()}-${nextSeq}`;
                asgnRec = {
                  id: asgnId,
                  clientId,
                  clientName: `${biodata.firstName} ${biodata.lastName}`.trim(),
                  previousCounsellorId: '',
                  previousCounsellorName: 'None (Initial Registration)',
                  newCounsellorId: selected.id,
                  newCounsellorAuthUid: selected.authUid,
                  newCounsellorName: selected.name,
                  changedById: currentUser?.id || 'system-round-robin',
                  changedByName: currentUser?.name || 'Automatic Round-Robin Intake',
                  changedAt: now,
                  reason: `Automatic sequential round-robin intake assignment (position #${nextRRCount})`,
                };
                tx.set(doc(db!, 'counsellorAssignments', asgnId), cleanForFirestore(asgnRec));

                const notifId = `notif-rr-${Date.now()}-${nextSeq}`;
                notifRec = {
                  id: notifId,
                  clientId,
                  clientName: `${biodata.firstName} ${biodata.lastName}`.trim(),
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
                tx.set(doc(db!, 'notifications', notifId), cleanForFirestore(notifRec));
              } else {
                const alertId = `notif-unassigned-${Date.now()}-${nextSeq}`;
                notifRec = {
                  id: alertId,
                  clientId,
                  clientName: `${biodata.firstName} ${biodata.lastName}`.trim(),
                  channel: 'Dashboard',
                  recipientRole: 'Super Admin',
                  recipient: 'super-admin',
                  recipientTarget: 'super-admin',
                  subject: `Manual Assignment Required: ${clientId}`,
                  messageBody: `New client ${biodata.firstName} ${biodata.lastName} (${clientId}) registered while zero eligible active counsellors were available. Safely kept unassigned for manual assignment.`,
                  triggerType: 'Manual Assignment Required',
                  severity: 'high',
                  status: 'Sent',
                  scheduledFor: now,
                  sentAt: now,
                  isRead: false,
                  readBy: [],
                };
                tx.set(doc(db!, 'notifications', alertId), cleanForFirestore(notifRec));
              }

              return {
                deduplicated: false,
                client: normalizeClientRecord(newClientObj),
                assignment: asgnRec,
                notification: notifRec,
              };
            });

            const registeredClient = txResult.client;
            const idx = this.clients.findIndex((c) => c.id === registeredClient.id);
            if (idx >= 0) this.clients[idx] = registeredClient;
            else this.clients.unshift(registeredClient);
            this.invalidateClientsCache();

            if (txResult.assignment) this.counsellorAssignments.unshift(txResult.assignment);
            if (txResult.notification) this.notifications.unshift(txResult.notification);

            if (!txResult.deduplicated) {
              this.enqueueWelcomeCommunicationsForClient(registeredClient, registeredClient.registrationDate);
              if (registeredClient.assignedCounsellorId && txResult.notification?.id) {
                this.dispatchCounsellorAssignmentEmail({
                  notificationId: txResult.notification.id,
                  clientId: registeredClient.id,
                  counsellorId: registeredClient.assignedCounsellorId,
                }).catch((e) => console.warn('[Email Dispatch] Registration email trigger notice:', e));
              }
              this.logAudit(
                'REGISTER_CLIENT',
                'Client',
                registeredClient.id,
                registeredClient.assignedCounsellorId
                  ? `Client ${registeredClient.id} automatically assigned to ${registeredClient.assignedCounsellorName} via round-robin.`
                  : `Client ${registeredClient.id} registered with zero active counsellors; saved unassigned.`
              );
            }

            await authService.registerClientCredentials(
              registeredClient.id,
              registeredClient.email,
              registeredClient.firstName,
              registeredClient.lastName
            );
            this.notify();
            return registeredClient;
          }

          // 2b. Self-registering Client fallback when server Admin SDK creds are absent:
          //     Do NOT read stale local cache or invent an assignment! Save unassigned cleanly & notify Super Admin.
          const clientId = await this.generateNextClientId();
          const now = new Date().toISOString();
          const BASELINE_FLOOR = 3000;
          let candidateClient: any = {
            id: clientId,
            ...normalizedBiodata,
            fullName: `${normalizedBiodata.firstName.trim()} ${normalizedBiodata.lastName.trim()}`.trim(),
            registrationDate: now,
            createdAt: now,
            registeredAt: now,
            status: 'Active',
            currentStageId: stageId,
            currentStageName: stageName,
            nextAssessmentId,
            nextAssessmentName,
            nextAssessmentDueDate: now,
            assignedCounsellorId: null,
            assignedCounsellorAuthUid: null,
            assignedCounsellorName: null,
            assignedCounsellorPhone: '',
            assignedCounsellorWhatsApp: '',
            assignmentStatus: 'pending_super_admin_assignment',
            assignmentUpdatedAt: now,
            assignmentNote: 'Awaiting Super Admin assignment (server round-robin requires Firebase Admin SDK credentials)',
            registrationRequestId: requestId,
            lastActivityDate: now,
            totalAssessmentsCompleted: 0,
            totalAssessmentsOverdue: 0,
            riskLevel: 'Medium',
            secureAccessKey: `sec_${clientId.toLowerCase().replace('-', '')}_${Math.random().toString(36).substring(2, 10)}`,
            isDemo: false,
          };

          let writeSuccess = false;
          let attempts = 0;
          while (!writeSuccess && attempts < 50) {
            try {
              const cleanPayload = cleanForFirestore(candidateClient);
              await setDoc(doc(db, 'clients', cleanPayload.id), cleanPayload, { merge: true });
              writeSuccess = true;
            } catch (err: any) {
              const isPermDenied = err?.code === 'permission-denied' || err?.message?.includes('permission-denied');
              if (isPermDenied && attempts < 49) {
                attempts++;
                await new Promise((resolve) => setTimeout(resolve, 40 + Math.floor(Math.random() * 80)));
                const match = candidateClient.id.match(/^GP-(\d+)$/i);
                const currentNum = match ? parseInt(match[1], 10) : BASELINE_FLOOR;
                const step = attempts <= 10 ? 1 : attempts <= 20 ? 5 : 25;
                const nextNum = Math.max(BASELINE_FLOOR + 1, currentNum + step);
                const nextId = `GP-${String(nextNum).padStart(4, '0')}`;
                candidateClient = {
                  ...candidateClient,
                  id: nextId,
                  secureAccessKey: `sec_${nextId.toLowerCase().replace('-', '')}_${Math.random().toString(36).substring(2, 10)}`,
                };
                continue;
              }
              throw new Error(
                isPermDenied
                  ? 'Firestore Authorization Error (permission-denied): Security rules rejected creating client document for this authenticated account.'
                  : `Failed to save client record to Firestore database (${err?.code || err?.message || err}).`
              );
            }
          }

          const savedClient = normalizeClientRecord(candidateClient);
          this.clients.unshift(savedClient);
          this.invalidateClientsCache();
          this.enqueueWelcomeCommunicationsForClient(savedClient, now);
          this.queueNotification({
            clientId: savedClient.id,
            clientName: `${savedClient.firstName} ${savedClient.lastName}`.trim(),
            channel: 'Dashboard',
            recipientRole: 'Super Admin',
            recipient: 'super-admin',
            recipientTarget: 'super-admin',
            subject: `Manual Assignment Required: ${savedClient.id}`,
            messageBody: `New client ${savedClient.firstName} ${savedClient.lastName} (${savedClient.id}) registered without automated counsellor assignment because server-side round-robin requires Firebase Admin SDK credentials.`,
            triggerType: 'Manual Assignment Required',
            severity: 'high',
            status: 'Sent',
            scheduledFor: now,
            sentAt: now,
          });
          this.logAudit(
            'REGISTER_CLIENT',
            'Client',
            savedClient.id,
            `Client ${savedClient.firstName} ${savedClient.lastName} registered safely as pending_super_admin_assignment.`
          );
          await authService.registerClientCredentials(
            savedClient.id,
            savedClient.email,
            savedClient.firstName,
            savedClient.lastName
          );
          this.notify();
          return savedClient;
        }
      }

      // =========================================================================
      // 3. NON-FIREBASE / OFFLINE FALLBACK (Local mode only)
      // =========================================================================
      const clientId = await this.generateNextClientId();
      const now = new Date().toISOString();
      const eligibleOffline = this.staff
        .filter((s) => isStaffCounsellorEligible(s))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const lastOfflineId = typeof localStorage !== 'undefined' ? localStorage.getItem('gp_rr_last_counsellor_id') : null;
      const assignedCounsellor = selectNextRoundRobinCounsellor(eligibleOffline, lastOfflineId);
      if (assignedCounsellor && typeof localStorage !== 'undefined') {
        localStorage.setItem('gp_rr_last_counsellor_id', assignedCounsellor.id);
      }

      const newClient: Client = {
        id: clientId,
        ...biodata,
        fullName: `${biodata.firstName.trim()} ${biodata.lastName.trim()}`.trim(),
        registrationDate: now,
        createdAt: now,
        registeredAt: now,
        status: 'Active',
        currentStageId: stageId,
        currentStageName: stageName,
        nextAssessmentId,
        nextAssessmentName,
        nextAssessmentDueDate: now,
        assignedCounsellorId: assignedCounsellor?.id,
        assignedCounsellorAuthUid: assignedCounsellor ? (assignedCounsellor.authUid || assignedCounsellor.id) : undefined,
        assignedCounsellorName: assignedCounsellor?.name,
        assignedCounsellorPhone: assignedCounsellor?.phone,
        assignedCounsellorWhatsApp: assignedCounsellor?.whatsappNumber || assignedCounsellor?.phone,
        assignmentStatus: assignedCounsellor ? 'assigned' : 'unassigned_no_active_counsellor',
        assignmentUpdatedAt: now,
        registrationRequestId: requestId,
        lastActivityDate: now,
        totalAssessmentsCompleted: 0,
        totalAssessmentsOverdue: 0,
        riskLevel: 'Medium',
        secureAccessKey: `sec_${clientId.toLowerCase().replace('-', '')}_${Math.random().toString(36).substring(2, 10)}`,
        isDemo: false,
      };

      this.clients.unshift(newClient);
      this.invalidateClientsCache();
      this.enqueueWelcomeCommunicationsForClient(newClient, now);
      this.logAudit('REGISTER_CLIENT', 'Client', newClient.id, `Client ${newClient.firstName} ${newClient.lastName} registered.`);
      await authService.registerClientCredentials(newClient.id, newClient.email, newClient.firstName, newClient.lastName);
      this.notify();
      return newClient;
    } finally {
      this.inFlightRegistrations.delete(lockKey);
      const dur = perfMonitor.end('registerClient');
      monitoringService.recordSlowOperation('dataService.registerClient', dur);
    }
  }

  public async updateClientStatus(clientId: string, status: ClientStatus, noteReason?: string): Promise<{ success: boolean; error?: string }> {
    const client = this.clients.find((c) => c.id === clientId);
    if (!client) return { success: false, error: 'Client not found' };

    const oldStatus = client.status;
    const now = new Date().toISOString();

    // Authoritative Cloud Firestore status sync first
    if (db && isFirebaseConfigured && !client.isDemo) {
      try {
        await updateDoc(doc(db, 'clients', clientId), {
          status,
          lastActivityDate: now,
        });
        console.log(`[Firestore] Client ${clientId} status updated to ${status} in Firestore.`);
      } catch (err: any) {
        console.error('[Firestore] Update status error:', err);
        return { success: false, error: `Failed to update status in Firestore: ${err?.message || err}` };
      }
    }

    client.status = status;
    client.lastActivityDate = now;

    if (noteReason) {
      this.addCaseNote(
        clientId,
        `Status changed from ${oldStatus} to ${status}. Reason / Context: ${noteReason}`,
        undefined,
        ['Status Change']
      ).catch((e) => {
        console.warn('[DataService] Optional status-change note write failed:', e?.message || e);
      });
    }

    this.invalidateClientsCache();
    this.logAudit('UPDATE_CLIENT_STATUS', 'Client', clientId, `Changed status from ${oldStatus} to ${status}`);

    if (oldStatus !== status) {
      this.statusListeners.forEach((listener) => {
        try {
          listener(client, oldStatus, status);
        } catch (err) {
          console.error('Error invoking status listener:', err);
        }
      });
    }

    this.notify();
    return { success: true };
  }

  /**
   * Generates or retrieves the secure assessment token for a given client and form
   */
  public getAssessmentToken(clientId: string, _formId?: string): string {
    const client = this.clients.find((c) => c.id === clientId);
    if (!client) return '';
    return client.secureAccessKey;
  }

  public getCounsellorAssignments(clientId?: string): CounsellorAssignmentHistory[] {
    const user = authService.getCurrentUser();
    if (!user) return [];

    let list = [...this.counsellorAssignments];
    if (clientId) {
      list = list.filter((a) => a.clientId === clientId);
    }

    // Role-based visibility
    if (user.role === 'Counsellor') {
      list = list.filter(
        (a) =>
          a.newCounsellorId === user.id ||
          a.previousCounsellorId === user.id ||
          (user.name && a.newCounsellorName && a.newCounsellorName.toLowerCase() === user.name.toLowerCase()) ||
          (user.name && a.previousCounsellorName && a.previousCounsellorName.toLowerCase() === user.name.toLowerCase())
      );
    }

    return list.sort((a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime());
  }

  public async assignCounsellor(
    clientId: string,
    staffId: string,
    reason?: string
  ): Promise<{ success: boolean; error?: string; assignment?: CounsellorAssignmentHistory }> {
    const client = this.clients.find((c) => c.id === clientId);
    const staff = this.staff.find((s) => s.id === staffId);
    if (!client) {
      return { success: false, error: `Client ${clientId} not found.` };
    }
    if (!staff) {
      return { success: false, error: `Staff member ${staffId} not found.` };
    }

    if (!isStaffCounsellorEligible(staff)) {
      return { success: false, error: 'Only active counsellors can be assigned to clients.' };
    }

    const currentUser = authService.getCurrentUser();
    const isSuperAdmin = currentUser && (
      currentUser.role === 'Super Admin' ||
      ['ayodejiharbiodun24@gmail.com', 'ladipo.abiose@gamblepause.org', 'stevobenjo@gmail.com'].includes(currentUser.email.toLowerCase())
    );

    if (!isSuperAdmin) {
      console.warn('Unauthorized: Only Super Users can reassign counsellors.');
      return { success: false, error: 'Unauthorized: Only Super Users are permitted to reassign counsellors.' };
    }

    const previousCounsellorId = client.assignedCounsellorId;
    const isReassignment = !!previousCounsellorId && previousCounsellorId !== staff.id;
    const prevStaff = this.staff.find((s) => s.id === previousCounsellorId);
    const previousCounsellorName = prevStaff?.name || client.assignedCounsellorName || (previousCounsellorId ? 'Previous Counsellor' : 'None (Initial Registration)');
    const targetAuthUid = staff.authUid || staff.id;
    const prevAuthUid = prevStaff?.authUid || client.assignedCounsellorAuthUid || previousCounsellorId || '';

    const assignerName = currentUser?.name || 'Super User';
    const now = new Date().toISOString();

    // 1. Permanent assignment history record
    const assignmentRecord: CounsellorAssignmentHistory = {
      id: `asgn-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      clientId: client.id,
      clientName: `${client.firstName} ${client.lastName}`,
      previousCounsellorId: previousCounsellorId || '',
      previousCounsellorAuthUid: prevAuthUid,
      previousCounsellorName,
      newCounsellorId: staff.id,
      newCounsellorAuthUid: targetAuthUid,
      newCounsellorName: staff.name,
      changedById: currentUser.id,
      changedByName: assignerName,
      changedAt: now,
      reason: reason?.trim() || (isReassignment ? 'Clinical workload rebalancing' : 'Manual Super Admin assignment'),
    };

    // 2. Notification for new counsellor ONLY (strictly targeted to this counsellor's user ID)
    const notifTitle = isReassignment ? 'Client Reassigned' : 'New Client Assigned';
    const notifBody = isReassignment
      ? `${client.id} has been reassigned to you.`
      : `You have been assigned a new client, ${client.id}.`;

    const counsellorNotification: NotificationLog = {
      id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      clientId: client.id,
      clientName: `${client.firstName} ${client.lastName}`,
      channel: 'Dashboard' as any,
      recipient: staff.email,
      recipientTarget: targetAuthUid,
      recipientUserId: targetAuthUid,
      counsellorId: staff.id,
      counsellorAuthUid: targetAuthUid,
      counsellorName: staff.name,
      subject: notifTitle,
      messageBody: notifBody,
      triggerType: notifTitle,
      status: 'Sent',
      scheduledFor: now,
      sentAt: now,
      isRead: false,
    };

    let prevNotif: NotificationLog | null = null;
    if (isReassignment && previousCounsellorId && prevStaff) {
      const prevNotifTarget = prevStaff.authUid || prevStaff.id;
      prevNotif = {
        id: `notif-prev-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        clientId: client.id,
        clientName: `${client.firstName} ${client.lastName}`,
        channel: 'Dashboard' as any,
        recipient: prevStaff.email,
        recipientTarget: prevNotifTarget,
        recipientUserId: prevNotifTarget,
        counsellorId: prevStaff.id,
        counsellorAuthUid: prevNotifTarget,
        counsellorName: prevStaff.name,
        subject: 'Client Reassigned to Another Counsellor',
        messageBody: `${client.id} has been transferred to counsellor ${staff.name} by ${assignerName}. Reason: ${assignmentRecord.reason}`,
        triggerType: 'Client Reassigned',
        status: 'Sent',
        scheduledFor: now,
        sentAt: now,
        isRead: false,
      };
    }

    // 3. Authoritative Cloud Firestore writes: Await confirmation BEFORE updating local state
    if (db && isFirebaseConfigured) {
      try {
        const clientRef = doc(db, 'clients', client.id);
        await updateDoc(clientRef, cleanForFirestore({
          assignedCounsellorId: staff.id,
          assignedCounsellorAuthUid: targetAuthUid,
          assignedCounsellorName: staff.name,
          assignedCounsellorPhone: staff.phone || '',
          assignedCounsellorWhatsApp: staff.whatsappNumber || staff.phone || '',
          assignmentStatus: isReassignment ? 'reassigned' : 'assigned',
          assignmentUpdatedAt: now,
          assignmentNote: assignmentRecord.reason,
          lastActivityDate: now,
        }));

        await setDoc(doc(db, 'counsellorAssignments', assignmentRecord.id), cleanForFirestore(assignmentRecord));
        await setDoc(doc(db, 'notifications', counsellorNotification.id), cleanForFirestore(counsellorNotification));
        if (prevNotif) {
          await setDoc(doc(db, 'notifications', prevNotif.id), cleanForFirestore(prevNotif));
        }
      } catch (err: any) {
        console.error('[Firestore] Error persisting counsellor assignment:', err);
        return {
          success: false,
          error: `Failed to persist counsellor assignment in Firestore (${err?.message || err}).`,
        };
      }
    }

    // 4. Update in-memory state only after Firestore acknowledges write
    client.assignedCounsellorId = staff.id;
    client.assignedCounsellorAuthUid = targetAuthUid;
    client.assignedCounsellorName = staff.name;
    client.assignedCounsellorPhone = staff.phone || '';
    client.assignedCounsellorWhatsApp = staff.whatsappNumber || staff.phone || '';
    client.assignmentStatus = isReassignment ? 'reassigned' : 'assigned';
    client.assignmentUpdatedAt = now;
    client.assignmentNote = assignmentRecord.reason;
    client.lastActivityDate = now;

    this.counsellorAssignments.unshift(assignmentRecord);
    this.notifications.unshift(counsellorNotification);
    if (prevNotif) {
      this.notifications.unshift(prevNotif);
    }

    // 4b. Non-blocking trigger for real email notification to newly assigned counsellor
    this.dispatchCounsellorAssignmentEmail({
      notificationId: counsellorNotification.id,
      clientId: client.id,
      counsellorId: staff.id,
      actionType: isReassignment ? 'reassignment' : 'assignment',
      previousCounsellorName: isReassignment ? previousCounsellorName : undefined,
      reason: assignmentRecord.reason,
    }).catch((err) => console.warn('[Email Dispatch] Counsellor assignment email notice:', err));

    // 4c. Non-blocking trigger for transfer notification to previous counsellor
    if (isReassignment && prevNotif && previousCounsellorId && prevStaff) {
      this.dispatchCounsellorAssignmentEmail({
        notificationId: prevNotif.id,
        clientId: client.id,
        counsellorId: previousCounsellorId,
        actionType: 'reassignment_previous',
        newCounsellorName: staff.name,
        reason: assignmentRecord.reason,
      }).catch((err) => console.warn('[Email Dispatch] Previous counsellor transfer email notice:', err));
    }

    this.invalidateClientsCache();

    // 5. Audit log
    this.logAudit(
      isReassignment ? 'REASSIGN_COUNSELLOR' : 'ASSIGN_COUNSELLOR',
      'Client',
      clientId,
      `Reassigned client from ${previousCounsellorName} to ${staff.name} by ${assignerName}${reason ? `. Reason: ${reason}` : ''}`
    );

    // 6. Notify listeners
    this.notify();

    return { success: true, assignment: assignmentRecord };
  }

  public getActiveCounsellors(): StaffUser[] {
    return this.staff
      .filter((s) => isStaffCounsellorEligible(s))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  private assertBulkAssignSuperAdminAuth(): { ok: true; idTokenPromise: Promise<string> } | { ok: false; error: string; code: string } {
    const currentUser = authService.getCurrentUser();
    const isSuperAdmin =
      currentUser &&
      (currentUser.role === 'Super Admin' ||
        ['ayodejiharbiodun24@gmail.com', 'ladipo.abiose@gamblepause.org', 'stevobenjo@gmail.com'].includes(
          (currentUser.email || '').toLowerCase()
        ));

    if (!isSuperAdmin) {
      return {
        ok: false,
        code: 'FORBIDDEN_SUPER_ADMIN_ONLY',
        error: 'Unauthorized: Bulk automatic client assignment is strictly restricted to Super Admins.',
      };
    }

    const fbUser = auth?.currentUser;
    if (!fbUser) {
      return {
        ok: false,
        code: 'AUTH_SESSION_UNAVAILABLE',
        error: 'Authentication session unavailable. Please sign in again as Super Admin before executing bulk assignment.',
      };
    }

    return { ok: true, idTokenPromise: fbUser.getIdToken(true) };
  }

  private async callBulkAssignApi<T = any>(
    body: Record<string, any>,
    actionLabel: string,
    timeoutMs: number = 30000
  ): Promise<{ ok: true; payload: T } | { ok: false; status: number; code?: string; error: string }> {
    const authCheck = this.assertBulkAssignSuperAdminAuth();
    if (!authCheck.ok) {
      return { ok: false, status: 403, code: authCheck.code, error: authCheck.error };
    }

    let endpointUrl = '';
    let endpointLabel = '/api/admin/bulk-assign-clients';
    try {
      endpointUrl = resolveApiUrl('/api/admin/bulk-assign-clients');
      endpointLabel = describeApiTarget('/api/admin/bulk-assign-clients');
    } catch (configErr: any) {
      return {
        ok: false,
        status: 0,
        code: 'API_BASE_URL_INVALID',
        error: configErr?.message || 'Invalid VITE_API_BASE_URL configuration.',
      };
    }

    const idToken = await authCheck.idTokenPromise;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetch(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      const rawText = await resp.text();
      const trimmed = rawText.trimStart().toLowerCase();

      // Strict guard: never treat an HTTP 200 HTML SPA fallback as a valid backend response
      if (
        contentType.includes('text/html') ||
        trimmed.startsWith('<!doctype') ||
        trimmed.startsWith('<html')
      ) {
        return {
          ok: false,
          status: resp.status,
          code: 'NON_JSON_HTML_FALLBACK',
          error: `Backend API unreachable at ${endpointLabel}: ${actionLabel} received an HTML page instead of JSON (HTTP ${resp.status}). This host is serving static frontend fallback rather than live backend API routes.`,
        };
      }

      let payload: any = null;
      try {
        payload = rawText ? JSON.parse(rawText) : null;
      } catch {
        return {
          ok: false,
          status: resp.status,
          code: 'INVALID_JSON_RESPONSE',
          error: `Backend API at ${endpointLabel} returned malformed non-JSON payload (HTTP ${resp.status}) during ${actionLabel}.`,
        };
      }

      if (!resp.ok || !payload || payload.success !== true) {
        return {
          ok: false,
          status: resp.status,
          code: payload?.code || `HTTP_${resp.status}`,
          error:
            payload?.error ||
            `Server at ${endpointLabel} rejected ${actionLabel} with HTTP ${resp.status}.`,
        };
      }

      return { ok: true, payload: payload as T };
    } catch (err: any) {
      const isAbort = err?.name === 'AbortError';
      return {
        ok: false,
        status: isAbort ? 504 : 0,
        code: isAbort ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
        error: isAbort
          ? `${actionLabel} timed out after ${Math.round(timeoutMs / 1000)}s. Your checkpoint progress is preserved in Firestore so you can safely resume.`
          : `Failed to reach authoritative bulk-assignment endpoint (${endpointLabel}) during ${actionLabel}: ${err?.message || err}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async previewBulkAssignment(): Promise<{
    success: boolean;
    report?: BulkAssignmentReport;
    resumableJob?: BulkAssignmentJobSummary | null;
    latestJob?: BulkAssignmentJobSummary | null;
    error?: string;
    code?: string;
  }> {
    const res = await this.callBulkAssignApi<{
      success: boolean;
      report: BulkAssignmentReport;
      resumableJob?: BulkAssignmentJobSummary | null;
      latestJob?: BulkAssignmentJobSummary | null;
    }>({ action: 'preview', dryRun: true }, 'bulk assignment audit & preview', 30000);

    if (!res.ok || !res.payload?.report) {
      return {
        success: false,
        code: res.ok ? 'INVALID_PREVIEW_PAYLOAD' : res.code,
        error: res.ok ? 'Preview response omitted required audit report.' : res.error,
      };
    }

    return {
      success: true,
      report: res.payload.report,
      resumableJob: res.payload.resumableJob || null,
      latestJob: res.payload.latestJob || null,
    };
  }

  /**
   * Executes or resumes the persistent, checkpointed, idempotent server-side bulk assignment job:
   *  1. start (creates persistent /bulkAssignmentJobs/{jobId} + lock) OR uses resumeJobId
   *  2. step (commits <= 50 clients per atomic transaction with transient retry + backoff + live progress)
   *  3. finalize (independently re-reads Firestore /clients to confirm remainingUnassignedCount & breakdowns)
   * Strictly refuses to report success unless payload.verified === true and a verified report is returned.
   */
  public async bulkAssignUnassignedClients(options?: {
    dryRun?: boolean;
    resumeJobId?: string;
    batchSize?: number;
    onProgress?: (progress: {
      phase: 'starting' | 'processing' | 'verifying' | 'completed';
      job?: BulkAssignmentJobSummary;
      message: string;
    }) => void;
  }): Promise<{
    success: boolean;
    report?: BulkAssignmentReport;
    resumableJob?: BulkAssignmentJobSummary | null;
    latestJob?: BulkAssignmentJobSummary | null;
    error?: string;
    code?: string;
  }> {
    if (options?.dryRun) {
      return this.previewBulkAssignment();
    }

    let activeJob!: BulkAssignmentJobSummary;

    try {
      if (options?.resumeJobId) {
        options.onProgress?.({
          phase: 'starting',
          message: `Checking saved checkpoint for job ${options.resumeJobId}...`,
        });
        const statusRes = await this.callBulkAssignApi<{
          success: boolean;
          latestJob: BulkAssignmentJobSummary | null;
          report?: BulkAssignmentReport | null;
        }>({ action: 'status', jobId: options.resumeJobId }, 'resume checkpoint check', 20000);

        if (!statusRes.ok || !statusRes.payload.latestJob) {
          return {
            success: false,
            code: statusRes.ok ? 'BULK_JOB_NOT_FOUND' : statusRes.code,
            error: statusRes.ok ? `Checkpoint job ${options.resumeJobId} was not found.` : statusRes.error,
          };
        }

        if (statusRes.payload.latestJob.verified && statusRes.payload.report) {
          options.onProgress?.({
            phase: 'completed',
            job: statusRes.payload.latestJob,
            message: statusRes.payload.report.message,
          });
          return {
            success: true,
            report: statusRes.payload.report,
            latestJob: statusRes.payload.latestJob,
          };
        }
        activeJob = statusRes.payload.latestJob;
      } else {
        options?.onProgress?.({
          phase: 'starting',
          message: 'Acquiring bulk assignment lock and auditing Firestore records...',
        });

        const startRes = await this.callBulkAssignApi<{
          success: boolean;
          verified?: boolean;
          completedImmediately?: boolean;
          job: BulkAssignmentJobSummary;
          report?: BulkAssignmentReport | null;
        }>(
          { action: 'start', batchSize: options?.batchSize || 50 },
          'start bulk assignment job',
          30000
        );

        if (!startRes.ok || !startRes.payload.job) {
          return {
            success: false,
            code: startRes.ok ? 'INVALID_START_PAYLOAD' : startRes.code,
            error: startRes.ok ? 'Start job response missing job state.' : startRes.error,
          };
        }

        activeJob = startRes.payload.job;

        if (startRes.payload.completedImmediately && startRes.payload.report) {
          if (
            activeJob.status === 'failed' &&
            startRes.payload.report.activeCounsellorsCount === 0 &&
            activeJob.previouslyUnassignedCount > 0
          ) {
            return {
              success: false,
              code: 'NO_ACTIVE_COUNSELLORS',
              error: startRes.payload.report.message,
              report: startRes.payload.report,
            };
          }
          options?.onProgress?.({
            phase: 'completed',
            job: activeJob,
            message: startRes.payload.report.message,
          });
          return {
            success: true,
            report: startRes.payload.report,
            latestJob: activeJob,
          };
        }
      }

      // 2. Process checkpointed batches sequentially with controlled exponential backoff + jitter on transient network failures
      let hasMore = activeJob.processedCount < activeJob.previouslyUnassignedCount;
      while (hasMore) {
        const currentJob: BulkAssignmentJobSummary = activeJob;
        const nextBatchNum = Math.min(currentJob.totalBatches, currentJob.completedBatches + 1);
        options?.onProgress?.({
          phase: 'processing',
          job: currentJob,
          message: `Executing batch ${nextBatchNum} of ${Math.max(1, currentJob.totalBatches)} (${currentJob.processedCount}/${currentJob.previouslyUnassignedCount} clients processed)...`,
        });

        let stepSucceeded = false;
        let lastStepErr: { code?: string; error: string; status: number } | null = null;
        const MAX_STEP_RETRIES = 2;

        type StepPayload = {
          success: boolean;
          job: BulkAssignmentJobSummary;
          hasMore: boolean;
          report?: BulkAssignmentReport | null;
        };

        for (let attempt = 0; attempt <= MAX_STEP_RETRIES; attempt++) {
          const stepRes = await this.callBulkAssignApi<StepPayload>(
            { action: 'step', jobId: currentJob.jobId },
            `batch ${nextBatchNum} execution`,
            30000
          );

          if (stepRes.ok && stepRes.payload.job) {
            activeJob = stepRes.payload.job;
            hasMore = Boolean(stepRes.payload.hasMore);
            stepSucceeded = true;
            if (stepRes.payload.report && activeJob.verified) {
              return {
                success: true,
                report: stepRes.payload.report,
                latestJob: activeJob,
              };
            }
            break;
          }

          lastStepErr = {
            code: stepRes.ok ? 'INVALID_STEP_PAYLOAD' : stepRes.code,
            error: stepRes.ok ? 'Invalid batch step response.' : stepRes.error,
            status: stepRes.ok ? 500 : stepRes.status,
          };

          const isRetryable =
            lastStepErr.status === 0 ||
            lastStepErr.status === 502 ||
            lastStepErr.status === 503 ||
            lastStepErr.status === 504 ||
            lastStepErr.code === 'REQUEST_TIMEOUT' ||
            lastStepErr.code === 'NETWORK_ERROR';

          if (!isRetryable || attempt >= MAX_STEP_RETRIES) {
            break;
          }

          const waitMs = Math.round(700 * Math.pow(2, attempt) * (0.8 + Math.random() * 0.4));
          await new Promise((r) => setTimeout(r, waitMs));
        }

        if (!stepSucceeded) {
          return {
            success: false,
            code: lastStepErr?.code || 'BATCH_STEP_FAILED',
            error: lastStepErr?.error || 'Batch execution failed unexpectedly.',
            resumableJob: activeJob,
          };
        }
      }

      // 3. Authoritative post-run Firestore verification & finalize
      options?.onProgress?.({
        phase: 'verifying',
        job: activeJob,
        message: 'Running independent post-run Firestore verification & updating caseload counters...',
      });

      const finalRes = await this.callBulkAssignApi<{
        success: boolean;
        verified?: boolean;
        job: BulkAssignmentJobSummary;
        report: BulkAssignmentReport;
      }>({ action: 'finalize', jobId: activeJob.jobId }, 'post-run verification & finalize', 30000);

      if (!finalRes.ok || finalRes.payload.verified !== true || !finalRes.payload.report) {
        return {
          success: false,
          code: finalRes.ok ? 'VERIFICATION_INCOMPLETE' : finalRes.code,
          error: finalRes.ok
            ? 'Final verification response did not confirm Firestore state.'
            : finalRes.error,
          resumableJob: activeJob,
        };
      }

      // Refresh authoritative client-side directory/assignments after Firestore verification succeeds
      await Promise.allSettled([
        this.syncStaffFromFirestore(true),
        this.ensureAssignmentsLoaded(true),
      ]);
      this.invalidateClientsCache();
      this.notify();

      options?.onProgress?.({
        phase: 'completed',
        job: finalRes.payload.job,
        message: finalRes.payload.report.message,
      });

      return {
        success: true,
        report: finalRes.payload.report,
        latestJob: finalRes.payload.job,
      };
    } catch (err: any) {
      return {
        success: false,
        error: `Bulk assignment failed unexpectedly: ${err?.message || err}`,
        resumableJob: activeJob || null,
      };
    }
  }

  public async setStaffStatus(
    staffId: string,
    active: boolean
  ): Promise<{ success: boolean; error?: string }> {
    const member = this.staff.find((s) => s.id === staffId);
    if (!member) {
      return { success: false, error: 'Staff member not found' };
    }

    const currentAdmin = authService.getCurrentUser();
    const adminUid = currentAdmin?.id || 'super-admin';
    const adminName = currentAdmin?.name || 'Super Admin';
    const authUid = member.authUid || member.id;
    const statusStr = active ? 'Active' : 'Deactivated';
    const now = serverTimestamp();

    const firestoreUpdate = active
      ? {
          active: true,
          status: 'Active',
          reactivatedAt: now,
          reactivatedBy: adminUid,
        }
      : {
          active: false,
          status: 'Deactivated',
          deactivatedAt: now,
          deactivatedBy: adminUid,
        };

    // 1. Authoritative Cloud Firestore write: Await before updating UI state
    if (db && isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'staff', staffId), firestoreUpdate, { merge: true });
        if (authUid) {
          await setDoc(doc(db, 'users', authUid), firestoreUpdate, { merge: true });
        }
      } catch (e: any) {
        console.error('[dataService] Firestore staff active update error:', e);
        return { success: false, error: `Failed to update status in Firestore: ${e?.message || e}` };
      }
    }

    // 2. Disable/Enable Firebase Authentication account server-side when Admin credentials are configured
    if (member.authUid && auth.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken();
        await fetch(resolveApiUrl('/api/admin/set-auth-status'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ authUid: member.authUid, active }),
        });
      } catch (e) {
        console.warn('[dataService] Firebase Auth status update notice:', e);
      }
    }

    // 3. Sync with authService
    await authService.toggleStaffStatus(authUid, active);

    // 4. Audit Log
    this.logAudit(
      active ? 'REACTIVATE_STAFF' : 'DEACTIVATE_STAFF',
      'Staff',
      staffId,
      `Staff/Counsellor "${member.name}" (${member.role}) ${active ? 'reactivated' : 'deactivated'} by ${adminName}.`
    );

    // 5. Reconcile UI and local state only after Firestore acknowledges write
    member.active = active;
    member.status = statusStr as any;
    this.notify();

    return { success: true };
  }

  public async setCounsellorStatus(
    counsellorId: string,
    active: boolean
  ): Promise<{ success: boolean; error?: string }> {
    return this.setStaffStatus(counsellorId, active);
  }

  /**
   * Super Admin permanent deletion of a client record.
   * Requires explicit confirmation identifier matching the Client ID.
   * Preserves immutable audit log before deletion.
   * Deletes Firestore client document and attempts server-side Firebase Auth account deletion.
   */
  public async deleteClientPermanent(
    clientId: string,
    confirmationId: string
  ): Promise<{ success: boolean; error?: string; authDeleted?: boolean; message?: string }> {
    const user = authService.getCurrentUser();
    if (!user || user.role !== 'Super Admin') {
      return { success: false, error: 'Unauthorized: Only Super Admins can permanently delete client records.' };
    }

    const cleanClientId = clientId.trim().toUpperCase();
    const cleanConfirm = confirmationId.trim().toUpperCase();

    if (cleanClientId !== cleanConfirm) {
      return {
        success: false,
        error: `Confirmation mismatch: You must type the exact Client ID "${cleanClientId}" to permanently delete this record.`,
      };
    }

    const client = this.clients.find((c) => c.id.toUpperCase() === cleanClientId);
    if (!client) {
      return { success: false, error: `Client "${clientId}" not found in current records.` };
    }

    const clientName = `${client.firstName} ${client.lastName}`.trim();
    const authUid = client.authUid;

    // 1. Immutable Audit Log BEFORE deletion
    this.logAudit(
      'PERMANENT_DELETE_CLIENT',
      'Client',
      client.id,
      `Permanently deleted client record "${clientName}" (${client.id}) by Super Admin "${user.name}" (${user.email}).`
    );

    // 2. Delete Firestore client document
    if (db && isFirebaseConfigured) {
      try {
        await deleteDoc(doc(db, 'clients', client.id));
      } catch (err: any) {
        console.error('[dataService] Firestore deleteDoc error:', err);
        return { success: false, error: `Firestore deletion error: ${err?.message || err}` };
      }
    }

    // 3. Attempt server-side Firebase Authentication account deletion
    let authDeleted: boolean | undefined = undefined;
    if (authUid) {
      try {
        let idToken = '';
        if (auth.currentUser) {
          idToken = await auth.currentUser.getIdToken();
        }
        const res = await fetch(resolveApiUrl('/api/admin/delete-auth-user'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          body: JSON.stringify({ authUid, targetType: 'client', clientId: client.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success && data.authDeleted) {
          authDeleted = true;
        } else {
          authDeleted = false;
        }
      } catch {
        authDeleted = false;
      }
    }

    // 4. Clean up in-memory state
    this.clients = this.clients.filter((c) => c.id !== client.id);
    this.invalidateClientsCache();
    this.submissions = this.submissions.filter((s) => s.clientId !== client.id);
    this.caseNotes = this.caseNotes.filter((n) => n.clientId !== client.id);
    this.counsellorAssignments = this.counsellorAssignments.filter((a) => a.clientId !== client.id);
    this.notifications = this.notifications.filter((n) => n.clientId !== client.id);

    this.notify();

    let message = `Client record "${clientName}" (${client.id}) has been permanently deleted from Cloud Firestore.`;
    if (authUid) {
      if (authDeleted === true) {
        message += ' Associated Firebase Authentication account was also deleted.';
      } else {
        message += ' Note: Firebase Authentication account could not be deleted automatically and should be reviewed in the Firebase Console.';
      }
    }

    return {
      success: true,
      authDeleted,
      message,
    };
  }

  /**
   * Super Admin permanent deletion of a counsellor / staff record.
   * Requires explicit confirmation identifier matching counsellor name, email, or ID.
   * Reassigns or unassigns active clients to prevent orphaned caseloads.
   * Deletes staff record and associated users/{authUid} document.
   */
  public async deleteCounsellorPermanent(
    staffId: string,
    confirmationText: string,
    reassignToCounsellorId?: string
  ): Promise<{ success: boolean; error?: string; authDeleted?: boolean; message?: string }> {
    const user = authService.getCurrentUser();
    if (!user || user.role !== 'Super Admin') {
      return { success: false, error: 'Unauthorized: Only Super Admins can permanently delete staff accounts.' };
    }

    const member = this.staff.find((s) => s.id === staffId);
    if (!member) {
      return { success: false, error: 'Staff member not found.' };
    }

    const cleanConfirm = confirmationText.trim().toLowerCase();
    const matchesName = member.name.trim().toLowerCase() === cleanConfirm;
    const matchesEmail = member.email.trim().toLowerCase() === cleanConfirm;
    const matchesId = member.id.trim().toLowerCase() === cleanConfirm;

    if (!matchesName && !matchesEmail && !matchesId) {
      return {
        success: false,
        error: `Confirmation mismatch: You must type "${member.name}" or "${member.email}" to confirm deletion.`,
      };
    }

    // Handle assigned clients: reassign if new counsellor provided, or unassign
    const assignedClients = this.clients.filter((c) => c.assignedCounsellorId === member.id || (member.authUid && c.assignedCounsellorId === member.authUid));
    if (assignedClients.length > 0) {
      if (reassignToCounsellorId && reassignToCounsellorId !== member.id) {
        for (const cl of assignedClients) {
          await this.assignCounsellor(cl.id, reassignToCounsellorId, `Automated reassignment due to deletion of counsellor ${member.name}`);
        }
      } else {
        for (const cl of assignedClients) {
          cl.assignedCounsellorId = undefined;
          cl.assignedCounsellorName = undefined;
          if (db && isFirebaseConfigured) {
            await updateDoc(doc(db, 'clients', cl.id), {
              assignedCounsellorId: null,
              assignedCounsellorName: null,
            }).catch(() => {});
          }
        }
      }
    }

    // 1. Audit Log BEFORE deletion
    this.logAudit(
      'PERMANENT_DELETE_STAFF',
      'Staff',
      member.id,
      `Permanently deleted staff/counsellor "${member.name}" (${member.email}) by Super Admin "${user.name}". ${assignedClients.length} assigned clients handled.`
    );

    // 2. Delete Firestore staff document and users document
    if (db && isFirebaseConfigured) {
      try {
        await deleteDoc(doc(db, 'staff', member.id));
        if (member.authUid) {
          await deleteDoc(doc(db, 'users', member.authUid)).catch(() => {});
        }
      } catch (err: any) {
        return { success: false, error: `Firestore deletion error: ${err?.message || err}` };
      }
    }

    // 3. Attempt server-side auth account deletion
    let authDeleted: boolean | undefined = undefined;
    const targetUid = member.authUid;
    if (targetUid) {
      try {
        let idToken = '';
        if (auth.currentUser) {
          idToken = await auth.currentUser.getIdToken();
        }
        const res = await fetch(resolveApiUrl('/api/admin/delete-auth-user'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          body: JSON.stringify({ authUid: targetUid, targetType: 'staff', staffId: member.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success && data.authDeleted) {
          authDeleted = true;
        } else {
          authDeleted = false;
        }
      } catch {
        authDeleted = false;
      }
    }

    // 4. Remove from in-memory staff list
    this.staff = this.staff.filter((s) => s.id !== member.id);
    authService.deleteStaffAccount(member.id);

    this.saveToStorage();
    this.notify();

    let message = `Counsellor "${member.name}" was permanently deleted.`;
    if (targetUid) {
      if (authDeleted === true) {
        message += ' Firebase Authentication account was also deleted.';
      } else {
        message += ' Note: Firebase Auth account could not be deleted automatically and should be reviewed in the Firebase Console.';
      }
    }

    return {
      success: true,
      authDeleted,
      message,
    };
  }

  /**
   * Super Admin-only duplicate staff removal workflow.
   * - Validates caller is Super Admin.
   * - Strictly ensures canonical record is NOT deleted and canonical Auth UID is NEVER touched.
   * - Reconciles any assigned clients, case notes, or notifications from duplicate to canonical.
   * - Deletes duplicate staff record from Firestore and local cache.
   * - Deletes orphan user document for duplicate if present.
   * - Refreshes staff directory and recomputes live caseloads.
   * - Logs audit trail entry for accountability.
   */
  public async removeDuplicateStaffRecord(params: {
    duplicateStaffId: string;
    canonicalStaffId: string;
    confirmationText: string;
  }): Promise<{
    success: boolean;
    error?: string;
    message?: string;
    clientsReconciled?: number;
    notesReconciled?: number;
  }> {
    const user = authService.getCurrentUser();
    if (!user || user.role !== 'Super Admin') {
      return { success: false, error: 'Unauthorized: Only Super Admins can remove duplicate staff accounts.' };
    }

    const { duplicateStaffId, canonicalStaffId, confirmationText } = params;

    if (!duplicateStaffId || !canonicalStaffId) {
      return { success: false, error: 'Both duplicate and canonical staff IDs are required.' };
    }

    if (duplicateStaffId === canonicalStaffId) {
      return { success: false, error: 'Duplicate staff ID cannot be identical to the canonical ID.' };
    }

    const duplicateStaff = this.staff.find((s) => s.id === duplicateStaffId);
    const canonicalStaff = this.staff.find((s) => s.id === canonicalStaffId);

    if (!duplicateStaff) {
      return { success: false, error: `Duplicate staff record "${duplicateStaffId}" not found in directory.` };
    }
    if (!canonicalStaff) {
      return { success: false, error: `Canonical staff record "${canonicalStaffId}" not found in directory.` };
    }

    if (duplicateStaff.role === 'Super Admin') {
      return { success: false, error: 'Safety Guard: Super Admin records cannot be deleted as duplicates.' };
    }

    const cleanConfirm = confirmationText.trim().toLowerCase();
    const matchesId = duplicateStaff.id.toLowerCase() === cleanConfirm;
    const matchesName = duplicateStaff.name.toLowerCase() === cleanConfirm;
    const matchesKeyword = cleanConfirm === 'delete duplicate' || cleanConfirm === 'remove duplicate';

    if (!matchesId && !matchesName && !matchesKeyword) {
      return {
        success: false,
        error: `Confirmation mismatch. Please enter "${duplicateStaff.id}" or "DELETE DUPLICATE" to confirm.`,
      };
    }

    const canonicalAuthUid = canonicalStaff.authUid;
    const duplicateAuthUid = duplicateStaff.authUid;

    let clientsReconciled = 0;
    let notesReconciled = 0;

    // 1. Reconcile client assignments in memory and Firestore
    for (const c of this.clients) {
      if (c.assignedCounsellorId === duplicateStaffId || (duplicateAuthUid && c.assignedCounsellorId === duplicateAuthUid)) {
        c.assignedCounsellorId = canonicalStaff.id;
        c.assignedCounsellorName = canonicalStaff.name;
        c.assignedCounsellorPhone = canonicalStaff.phone;
        c.assignedCounsellorWhatsApp = canonicalStaff.whatsappNumber;
        clientsReconciled++;
        if (db && isFirebaseConfigured) {
          try {
            await updateDoc(doc(db, 'clients', c.id), {
              assignedCounsellorId: canonicalStaff.id,
              assignedCounsellorName: canonicalStaff.name,
              assignedCounsellorPhone: canonicalStaff.phone || '',
              assignedCounsellorWhatsApp: canonicalStaff.whatsappNumber || '',
            });
          } catch (e) {
            console.warn('[dataService] Notice updating client assignment during duplicate resolution:', e);
          }
        }
      }
    }

    // 2. Reconcile case notes
    for (const note of this.caseNotes) {
      if (note.authorId === duplicateStaffId) {
        note.authorId = canonicalStaff.id;
        note.authorName = canonicalStaff.name;
        notesReconciled++;
        if (db && isFirebaseConfigured) {
          try {
            await updateDoc(doc(db, 'caseNotes', note.id), {
              authorId: canonicalStaff.id,
              authorName: canonicalStaff.name,
            });
          } catch (e) {
            console.warn('[dataService] Notice updating caseNote during duplicate resolution:', e);
          }
        }
      }
    }

    // 3. Delete duplicate from Firestore
    if (db && isFirebaseConfigured) {
      try {
        await deleteDoc(doc(db, 'staff', duplicateStaffId));
        // Delete orphan user doc if it exists and DOES NOT MATCH canonical Auth UID
        if (duplicateStaffId !== canonicalAuthUid) {
          await deleteDoc(doc(db, 'users', duplicateStaffId)).catch(() => {});
        }
        if (duplicateAuthUid && duplicateAuthUid !== canonicalAuthUid && duplicateAuthUid !== duplicateStaffId) {
          await deleteDoc(doc(db, 'users', duplicateAuthUid)).catch(() => {});
        }
      } catch (err: any) {
        console.error('[dataService] Error deleting duplicate record in Firestore:', err);
        return { success: false, error: `Firestore error: ${err?.message || err}` };
      }
    }

    // 4. Call server endpoint to ensure backend state synchronization
    try {
      let idToken = '';
      if (auth.currentUser) {
        idToken = await auth.currentUser.getIdToken().catch(() => '');
      }
      await fetch(resolveApiUrl('/api/admin/remove-duplicate-staff'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          duplicateStaffId,
          canonicalStaffId,
          confirmationCode: confirmationText,
          adminEmail: user.email,
        }),
      }).catch((e) => console.warn('[dataService] Backend duplicate staff sync notice:', e));
    } catch (apiErr) {
      console.warn('[dataService] Backend duplicate removal API notice:', apiErr);
    }

    // 5. Remove duplicate from in-memory staff list and update canonical caseload
    this.staff = this.staff.filter((s) => s.id !== duplicateStaffId);
    canonicalStaff.assignedClientsCount = this.clients.filter((c) => c.assignedCounsellorId === canonicalStaff.id).length;

    // 6. Audit log
    this.logAudit(
      'RESOLVE_DUPLICATE_STAFF',
      'Staff',
      duplicateStaffId,
      `Super Admin "${user.name}" removed duplicate counsellor record "${duplicateStaffId}". Canonical record "${canonicalStaffId}" (${canonicalStaff.name}) retained. Clients reconciled: ${clientsReconciled}, Notes reconciled: ${notesReconciled}.`
    );

    this.saveToStorage();
    this.notify();

    return {
      success: true,
      message: `Accidental duplicate counsellor record "${duplicateStaffId}" was successfully removed. Canonical account "${canonicalStaff.name}" (${canonicalStaff.id}) was retained intact with all clinical assignments.`,
      clientsReconciled,
      notesReconciled,
    };
  }

  /**
   * Authoritative caseload audit for a counsellor
   * Distinguishes active/in-progress clients needing reassignment from historical completed clients.
   */
  public getCounsellorCaseloadSummary(counsellorId: string): {
    counsellor: StaffUser | null;
    activeClients: Client[];
    completedClients: Client[];
    totalClients: Client[];
    activeCaseloadCount: number;
    totalCaseloadCount: number;
  } {
    const member = this.staff.find((s) => s.id === counsellorId || s.authUid === counsellorId);
    if (!member) {
      return {
        counsellor: null,
        activeClients: [],
        completedClients: [],
        totalClients: [],
        activeCaseloadCount: 0,
        totalCaseloadCount: 0,
      };
    }

    const matchesThisCounsellor = (c: Client) => {
      const assignedUid = (c.assignedCounsellorAuthUid || '').trim();
      if (assignedUid) {
        return Boolean(
          (member.authUid && assignedUid === member.authUid) || assignedUid === member.id
        );
      }
      const assignedId = (c.assignedCounsellorId || '').trim();
      if (!assignedId) return false;
      return assignedId === member.id || Boolean(member.authUid && assignedId === member.authUid);
    };

    const assigned = this.clients.filter(matchesThisCounsellor);
    const activeClients = assigned.filter((c) => c.status !== 'Completed' && c.status !== 'Closed');
    const completedClients = assigned.filter((c) => c.status === 'Completed' || c.status === 'Closed');

    return {
      counsellor: member,
      activeClients,
      completedClients,
      totalClients: assigned,
      activeCaseloadCount: activeClients.length,
      totalCaseloadCount: assigned.length,
    };
  }

  /**
   * Batched, authoritative client reassignment from an outgoing counsellor to eligible replacement counsellors.
   * Updates Firestore clients, notifications, assignment history, and in-memory state.
   */
  public async reassignCounsellorCaseloadBatch(params: {
    outgoingCounsellorId: string;
    assignments: { clientId: string; newCounsellorId: string }[];
    reason?: string;
  }): Promise<{
    success: boolean;
    reassignedCount: number;
    remainingActiveCount: number;
    error?: string;
  }> {
    const user = authService.getCurrentUser();
    if (!user || user.role !== 'Super Admin') {
      return {
        success: false,
        reassignedCount: 0,
        remainingActiveCount: 0,
        error: 'Unauthorized: Only Super Admins can execute batch caseload reassignments.',
      };
    }

    const { outgoingCounsellorId, assignments, reason } = params;
    let reassignedCount = 0;

    for (const item of assignments) {
      const res = await this.assignCounsellor(
        item.clientId,
        item.newCounsellorId,
        reason || `Authoritative caseload transfer from inactive counsellor ${outgoingCounsellorId}`
      );
      if (res.success) {
        reassignedCount++;
      } else {
        return {
          success: false,
          reassignedCount,
          remainingActiveCount: assignments.length - reassignedCount,
          error: `Failed to reassign client ${item.clientId}: ${res.error}`,
        };
      }
    }

    const summary = this.getCounsellorCaseloadSummary(outgoingCounsellorId);

    return {
      success: true,
      reassignedCount,
      remainingActiveCount: summary.activeCaseloadCount,
    };
  }

  /**
   * Safe 4-Step Decommission & Removal Workflow
   * Verifies that remaining active caseload is 0 before permitting permanent removal.
   * Preserves historical completed client records, notes, and audit trails.
   */
  public async safeDecommissionCounsellorWorkflow(params: {
    counsellorId: string;
    confirmationText: string;
  }): Promise<{
    success: boolean;
    error?: string;
    message?: string;
    authDeleted?: boolean;
  }> {
    const summary = this.getCounsellorCaseloadSummary(params.counsellorId);
    if (summary.activeCaseloadCount > 0) {
      return {
        success: false,
        error: `Cannot decommission counsellor: ${summary.activeCaseloadCount} active client(s) remain assigned. Please reassign all active clients first.`,
      };
    }

    return this.deleteCounsellorPermanent(
      params.counsellorId,
      params.confirmationText
    );
  }

  public getCounsellorNotifications(counsellorId?: string, _counsellorName?: string): NotificationLog[] {
    const user = authService.getCurrentUser();
    const targetId = counsellorId || user?.id;
    const userEmail = (user?.email || '').toLowerCase().trim();

    const staffMember = this.staff.find(
      (s) => targetId && (s.authUid === targetId || s.id === targetId)
    );
    const staffId = staffMember?.id;

    return this.notifications.filter((n) => {
      // Match strictly by verified UID, verified staffId, or exact recipient email — never by display name
      const nAuthUid = (n.counsellorAuthUid || '').trim();
      if (nAuthUid && targetId && nAuthUid === targetId) return true;
      if (targetId && (n.counsellorId === targetId || n.recipientUserId === targetId || n.recipientTarget === targetId)) return true;
      if (staffId && (n.counsellorId === staffId || n.recipientUserId === staffId || n.recipientTarget === staffId)) return true;
      if (userEmail && n.recipient && n.recipient.toLowerCase() === userEmail) return true;
      return false;
    });
  }

  public isNotificationRead(notif: NotificationLog, userId?: string): boolean {
    if (!notif) return false;
    const currentUid = userId || authService.getCurrentUser()?.id;
    if (currentUid && Array.isArray(notif.readBy) && notif.readBy.includes(currentUid)) {
      return true;
    }
    // For recipient-targeted notifications: if targeted to this specific user
    const isTargetedToUser = Boolean(
      currentUid &&
        (notif.counsellorId === currentUid ||
          notif.recipientUserId === currentUid ||
          notif.recipientTarget === currentUid)
    );
    if (isTargetedToUser && notif.isRead) {
      return true;
    }
    // If not targeted specifically to this user (e.g. shared announcement or general),
    // require readBy to contain this user's ID so that one user reading doesn't mark it read for another
    if (!notif.counsellorId && !notif.recipientUserId) {
      return Boolean(currentUid && Array.isArray(notif.readBy) && notif.readBy.includes(currentUid));
    }
    return Boolean(notif.isRead);
  }

  public async markNotificationAsRead(id: string): Promise<void> {
    const user = authService.getCurrentUser();
    const notif = this.notifications.find((n) => n.id === id);
    if (!notif) return;

    const now = new Date().toISOString();
    notif.isRead = true;
    notif.readAt = now;
    if (user?.id) {
      notif.readBy = Array.from(new Set([...(notif.readBy || []), user.id]));
    }
    this.saveToStorage();
    this.notify();

    if (db && isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'notifications', id), cleanForFirestore(notif), { merge: true });
        console.log(`[Firestore] Persisted notification read-state for ${id}`);
      } catch (err: any) {
        console.warn(`[Firestore] Notice persisting read-state for notification ${id}:`, err?.message || err);
      }
    }
  }

  public async markAllNotificationsAsRead(recipientId?: string): Promise<void> {
    const user = authService.getCurrentUser();
    const targetUserId = recipientId || user?.id;
    const targetNotifications = this.getCounsellorNotifications(targetUserId, user?.name);

    if (targetNotifications.length === 0) return;

    const now = new Date().toISOString();
    for (const notif of targetNotifications) {
      notif.isRead = true;
      notif.readAt = now;
      if (user?.id) {
        notif.readBy = Array.from(new Set([...(notif.readBy || []), user.id]));
      }
    }
    this.saveToStorage();
    this.notify();

    if (db && isFirebaseConfigured) {
      try {
        const batch = writeBatch(db);
        for (const notif of targetNotifications) {
          batch.set(doc(db, 'notifications', notif.id), cleanForFirestore(notif), { merge: true });
        }
        await batch.commit();
        console.log(`[Firestore] Batch marked ${targetNotifications.length} notifications as read.`);
      } catch (err: any) {
        console.warn('[Firestore] Batch mark-read notice:', err?.message || err);
      }
    }
  }

  /**
   * Dispatches real email notification to assigned counsellor via authenticated backend/Vercel serverless function
   * Supports initial assignment, reassignment to new counsellor, and transfer notification to previous counsellor.
   * Does NOT block or fail client operations if email transport is unavailable or fails.
   */
  public async dispatchCounsellorAssignmentEmail(payload: {
    notificationId: string;
    clientId: string;
    counsellorId: string;
    actionType?: 'assignment' | 'reassignment' | 'reassignment_previous';
    previousCounsellorName?: string;
    newCounsellorName?: string;
    reason?: string;
  }): Promise<{ success: boolean; stage?: string; message?: string; error?: string; messageId?: string }> {
    console.log(`[Email Dispatch] Started email dispatch for client: "${payload.clientId}", counsellor: "${payload.counsellorId}", notif: "${payload.notificationId}", action: "${payload.actionType || 'assignment'}"`);

    try {
      // 1. Ensure Firebase Auth state is ready if SDK provides authStateReady
      if (auth && typeof (auth as any).authStateReady === 'function') {
        try {
          await (auth as any).authStateReady();
        } catch (e) {
          console.warn('[Email Dispatch] authStateReady resolution notice:', e);
        }
      }

      let fbUser = auth?.currentUser;

      // If auth.currentUser is not yet populated, give it a short grace period
      if (!fbUser) {
        console.warn('[Email Dispatch] auth.currentUser is null on first check. Awaiting brief tick for session restore...');
        await new Promise((resolve) => setTimeout(resolve, 300));
        fbUser = auth?.currentUser;
      }

      let idToken = '';
      if (fbUser) {
        try {
          idToken = await fbUser.getIdToken();
          console.log('[Email Dispatch] Firebase ID token successfully obtained for user UID:', fbUser.uid);
        } catch (tokenErr: any) {
          console.error('[Email Dispatch] Failed to retrieve Firebase ID token:', tokenErr?.message || tokenErr);
        }
      } else {
        console.warn('[Email Dispatch] auth.currentUser is still null. Cannot obtain ID token for serverless API.');
        return {
          success: false,
          stage: 'client_auth',
          error: 'No active Firebase Auth user session found in browser. Email API was not called.',
        };
      }

      if (!idToken) {
        console.warn('[Email Dispatch] Firebase ID token is empty. Aborting serverless email call.');
        return {
          success: false,
          stage: 'client_auth',
          error: 'Empty Firebase ID token. Aborting email dispatch.',
        };
      }

      // 2. Dispatch request to authoritative backend API
      const primaryApiUrl = resolveApiUrl('/api/notifications/send-counsellor-email');
      console.log(`[Email Dispatch] Sending POST request to primary endpoint: ${describeApiTarget('/api/notifications/send-counsellor-email')}`);

      let response: Response;
      try {
        response = await fetch(primaryApiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(payload),
        });
      } catch (fetchErr: any) {
        console.error(`[Email Dispatch] Network fetch failed to ${primaryApiUrl}:`, fetchErr?.message || fetchErr);
        return {
          success: false,
          stage: 'network_fetch',
          error: `Network error connecting to email API: ${fetchErr?.message || fetchErr}`,
        };
      }

      console.log(`[Email Dispatch] Primary endpoint response status: ${response.status} ${response.statusText}`);

      // 3. If primary route returns 404 (e.g. Vercel flat routing fallback), attempt root alias route
      if (response.status === 404) {
        const fallbackApiUrl = resolveApiUrl('/api/send-counsellor-email');
        console.warn(`[Email Dispatch] ${primaryApiUrl} returned 404. Attempting fallback route: ${fallbackApiUrl}`);
        try {
          const fallbackRes = await fetch(fallbackApiUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify(payload),
          });
          console.log(`[Email Dispatch] Fallback endpoint response status: ${fallbackRes.status} ${fallbackRes.statusText}`);
          if (fallbackRes.status !== 404) {
            response = fallbackRes;
          }
        } catch (fallbackErr: any) {
          console.warn('[Email Dispatch] Fallback route network notice:', fallbackErr?.message || fallbackErr);
        }
      }

      const result = await response.json().catch(() => ({}));
      console.log('[Email Dispatch] Serverless API response payload:', result);

      if (response.ok && result.success) {
        console.log(`[Email Dispatch] Successfully confirmed email dispatch for client ${payload.clientId} (stage: ${result.stage || 'dispatched'})`);
        // Record emailStatus in local memory and storage
        const notif = this.notifications.find((n) => n.id === payload.notificationId);
        if (notif) {
          notif.emailStatus = 'sent';
          notif.emailSentAt = new Date().toISOString();
          if (result.messageId) notif.emailMessageId = result.messageId;
          this.saveToStorage();
        }
        return {
          success: true,
          stage: result.stage || 'dispatched',
          message: result.message,
          messageId: result.messageId,
        };
      } else {
        console.warn(`[Email Dispatch] Email API returned error (HTTP ${response.status}, stage: ${result.stage || 'unknown'}):`, result.error || response.statusText);
        const notif = this.notifications.find((n) => n.id === payload.notificationId);
        if (notif) {
          notif.emailStatus = 'failed';
          notif.emailLastError = result.error || `HTTP ${response.status}: ${response.statusText}`;
          this.saveToStorage();
        }
        return {
          success: false,
          stage: result.stage || 'server_error',
          error: result.error || `HTTP ${response.status}: ${response.statusText}`,
        };
      }
    } catch (err: any) {
      console.error('[Email Dispatch] Unhandled exception during email dispatch:', err?.message || err);
      return {
        success: false,
        stage: 'client_exception',
        error: err?.message || 'Unexpected dispatch error',
      };
    }
  }

  /**
   * Dispatches client assessment availability & reminder emails via authenticated Vercel serverless function
   */
  public async dispatchAssessmentEmail(payload: {
    notificationId?: string;
    clientId: string;
    recipientEmail: string;
    clientName: string;
    assessmentName: string;
    assessmentLink: string;
    type: 'ready' | 'reminder_24h' | 'reminder_3d' | 'overdue' | 'welcome';
  }): Promise<{ success: boolean; stage?: string; message?: string; error?: string; messageId?: string }> {
    try {
      if (auth && typeof (auth as any).authStateReady === 'function') {
        try {
          await (auth as any).authStateReady();
        } catch {}
      }

      let fbUser = auth?.currentUser;
      if (!fbUser) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        fbUser = auth?.currentUser;
      }

      if (!fbUser) {
        return {
          success: false,
          stage: 'client_auth',
          error: 'No active Firebase Auth session in browser.',
        };
      }

      const idToken = await fbUser.getIdToken();
      const primaryApiUrl = resolveApiUrl('/api/notifications/send-counsellor-email');

      const requestBody = {
        actionType: 'assessment',
        notificationId: payload.notificationId,
        clientId: payload.clientId,
        recipientEmail: payload.recipientEmail,
        clientName: payload.clientName,
        assessmentName: payload.assessmentName,
        assessmentLink: payload.assessmentLink,
        type: payload.type,
      };

      let response = await fetch(primaryApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(requestBody),
      });

      if (response.status === 404) {
        const fallbackApiUrl = resolveApiUrl('/api/send-counsellor-email');
        response = await fetch(fallbackApiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(requestBody),
        });
      }

      const result = await response.json().catch(() => ({}));
      if (response.ok && result.success) {
        if (payload.notificationId) {
          const notif = this.notifications.find((n) => n.id === payload.notificationId);
          if (notif) {
            notif.emailStatus = 'sent';
            notif.emailSentAt = new Date().toISOString();
            if (result.messageId) notif.emailMessageId = result.messageId;
            this.saveToStorage();
          }
        }
        return {
          success: true,
          stage: result.stage || 'dispatched',
          message: result.message,
          messageId: result.messageId,
        };
      } else {
        return {
          success: false,
          stage: result.stage || 'server_error',
          error: result.error || `HTTP ${response.status}: ${response.statusText}`,
        };
      }
    } catch (err: any) {
      return {
        success: false,
        stage: 'client_exception',
        error: err?.message || 'Failed to dispatch assessment email',
      };
    }
  }

  /**
   * Diagnostic method for Super Admins to verify Vercel serverless email transport by executing a real SMTP send
   */
  public async testCounsellorEmailTransport(testRecipient?: string): Promise<{
    success: boolean;
    stage?: string;
    message?: string;
    error?: string;
    httpStatus?: number;
    recipient?: string;
    messageId?: string;
  }> {
    console.log('[Email Diagnostic] Starting genuine SMTP test dispatch...');

    if (auth && typeof (auth as any).authStateReady === 'function') {
      try {
        await (auth as any).authStateReady();
      } catch (e) {
        console.warn('[Email Diagnostic] authStateReady resolution notice:', e);
      }
    }

    let fbUser = auth?.currentUser;
    if (!fbUser) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      fbUser = auth?.currentUser;
    }

    if (!fbUser) {
      console.warn('[Email Diagnostic] No active Firebase Auth user found in browser.');
      return {
        success: false,
        stage: 'client_auth',
        error: 'No active Firebase Auth user session found in browser. Please sign in as Super Admin.',
      };
    }

    let idToken = '';
    try {
      idToken = await fbUser.getIdToken();
    } catch (tokenErr: any) {
      return {
        success: false,
        stage: 'client_auth',
        error: `Failed to retrieve Firebase ID token: ${tokenErr?.message || tokenErr}`,
      };
    }

    const primaryApiUrl = resolveApiUrl('/api/notifications/send-counsellor-email');
    console.log(`[Email Diagnostic] Testing primary endpoint: ${describeApiTarget('/api/notifications/send-counsellor-email')}`);

    const payload = {
      isTest: true,
      actionType: 'test',
      testRecipient: testRecipient?.trim() || undefined,
    };

    try {
      let response = await fetch(primaryApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      });

      console.log(`[Email Diagnostic] Primary endpoint status: ${response.status} ${response.statusText}`);

      if (response.status === 404) {
        const fallbackApiUrl = resolveApiUrl('/api/send-counsellor-email');
        console.warn(`[Email Diagnostic] 404 received. Testing fallback endpoint: ${fallbackApiUrl}`);
        const fallbackRes = await fetch(fallbackApiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(payload),
        });
        console.log(`[Email Diagnostic] Fallback endpoint status: ${fallbackRes.status} ${fallbackRes.statusText}`);
        if (fallbackRes.status !== 404) {
          response = fallbackRes;
        }
      }

      const result = await response.json().catch(() => ({}));
      console.log('[Email Diagnostic] Diagnostic response payload:', result);

      const isSuccess = response.ok && result.success === true;

      return {
        success: isSuccess,
        stage: result.stage || (isSuccess ? 'smtp_send_success' : 'server_error'),
        message: result.message,
        error: result.error || (!isSuccess ? `HTTP ${response.status}: ${response.statusText}` : undefined),
        httpStatus: response.status || (isSuccess ? 200 : 500),
        recipient: result.recipient,
        messageId: result.messageId,
      };
    } catch (err: any) {
      console.error('[Email Diagnostic] Network exception during transport test:', err);
      return {
        success: false,
        stage: 'network_fetch',
        error: `Network error: ${err?.message || err}`,
        httpStatus: 500,
      };
    }
  }

  // --- Forms ---
  public getForms(): FormDefinition[] {
    return [...this.forms].sort((a, b) => a.order - b.order);
  }

  public getFormById(id: string): FormDefinition | undefined {
    const directMatch = this.forms.find((f) => f.id === id || f.code === id);
    if (directMatch) return directMatch;

    // Authoritative fallback mapping between pipeline stage form IDs and clinical forms
    if (id === 'form-initial') return this.forms.find((f) => f.id === 'form-recovery-1');
    if (id === 'form-followup-1') return this.forms.find((f) => f.id === 'form-assessment-2');
    if (id === 'form-followup-2') return this.forms.find((f) => f.id === 'form-assessment-3');
    if (id === 'form-recovery-progress') return this.forms.find((f) => f.id === 'form-assessment-4' || f.id === 'form-assessment-5');
    if (id === 'form-final') return this.forms.find((f) => f.id === 'form-feedback' || f.id === 'form-assessment-5');

    return undefined;
  }

  public async saveForm(form: FormDefinition): Promise<void> {
    const index = this.forms.findIndex((f) => f.id === form.id);
    if (index >= 0) {
      this.forms[index] = form;
      this.logAudit('UPDATE_FORM', 'Form', form.id, `Updated form "${form.name}"`);
    } else {
      this.forms.push(form);
      this.logAudit('CREATE_FORM', 'Form', form.id, `Created new form "${form.name}"`);
    }

    if (db && isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'forms', form.id), cleanForFirestore(form), { merge: true });
        console.log(`[Firestore] Form ${form.id} successfully saved to Firestore.`);
      } catch (err) {
        console.error('[Firestore] Error saving form to Firestore:', err);
        throw err;
      }
    }

    this.saveToStorage();
    this.notify();
  }

  public async duplicateForm(formId: string): Promise<FormDefinition | undefined> {
    const original = this.forms.find((f) => f.id === formId);
    if (!original) return undefined;

    const copy: FormDefinition = {
      ...JSON.parse(JSON.stringify(original)),
      id: `form-${Date.now()}`,
      code: `${original.code}_copy`,
      name: `${original.name} (Copy)`,
      order: this.forms.length + 1,
    };
    this.forms.push(copy);
    this.logAudit('CREATE_FORM', 'Form', copy.id, `Duplicated form from "${original.name}"`);

    if (db && isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'forms', copy.id), cleanForFirestore(copy), { merge: true });
      } catch (err) {
        console.error('[Firestore] Error duplicating form to Firestore:', err);
      }
    }

    this.saveToStorage();
    this.notify();
    return copy;
  }

  public async toggleFormActive(formId: string): Promise<void> {
    const form = this.forms.find((f) => f.id === formId);
    if (form) {
      form.active = !form.active;
      this.logAudit('UPDATE_FORM', 'Form', form.id, `${form.active ? 'Activated' : 'Deactivated'} form "${form.name}"`);

      if (db && isFirebaseConfigured) {
        try {
          await updateDoc(doc(db, 'forms', form.id), { active: form.active });
        } catch (err) {
          console.error('[Firestore] Error updating form active state:', err);
        }
      }

      this.saveToStorage();
      this.notify();
    }
  }

  // --- Workflows ---
  public getWorkflows(includeInactive: boolean = false): WorkflowStage[] {
    return [...this.workflows]
      .filter((w) => {
        if (!includeInactive && (w.isActive === false || w.isLegacy === true)) return false;
        const name = (w.stageName || '').toLowerCase().trim();
        const id = (w.id || '').toLowerCase().trim();
        const formId = (w.formId || '').toLowerCase().trim();

        // When requesting active clinical workflow, strictly exclude legacy old stages
        if (!includeInactive && (
          id === 'stage-initial' ||
          id === 'stage-followup-1' ||
          id === 'stage-followup-2' ||
          id === 'stage-recovery' ||
          id === 'stage-final' ||
          name === 'initial assessment' ||
          name === 'follow-up assessment 1' ||
          name === 'follow-up assessment 2' ||
          name === 'recovery progress assessment' ||
          name === 'final assessment'
        )) {
          return false;
        }

        return !(
          name === 'client registration / biodata' ||
          name === 'registration & biodata' ||
          name === 'client registration' ||
          name === 'registration' ||
          name === 'biodata' ||
          id === 'stage-registration' ||
          id === 'stage-biodata' ||
          formId === 'biodata' ||
          formId === 'form-biodata' ||
          formId === 'form-registration'
        );
      })
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  public async saveWorkflows(workflows: WorkflowStage[]): Promise<void> {
    this.workflows = workflows;
    this.logAudit('UPDATE_WORKFLOW', 'Workflow', 'all', 'Updated assessment pipeline sequence and delay intervals.');

    if (db && isFirebaseConfigured) {
      try {
        await Promise.all(
          workflows.map((w) => setDoc(doc(db, 'workflows', w.id), cleanForFirestore(w), { merge: true }))
        );
        console.log('[Firestore] Workflows successfully saved to Firestore.');
      } catch (err) {
        console.error('[Firestore] Error saving workflows to Firestore:', err);
        throw err;
      }
    }

    this.saveToStorage();
    this.notify();
  }

  // --- Assessment Submissions with Role Enforcement (stable sorted cache per version/user) ---
  public getSubmissions(): AssessmentSubmission[] {
    const user = authService.getCurrentUser();
    if (!user) return [];

    const userKey = `${user.id}:${user.role}:${user.clientId || ''}`;
    if (
      this.submissionsViewCache &&
      this.submissionsViewCache.version === this.readCacheVersion &&
      this.submissionsViewCache.userKey === userKey
    ) {
      return this.submissionsViewCache.data;
    }

    let result: AssessmentSubmission[] = [];
    if (user.role === 'Super Admin' || user.role === 'Analyst' || user.role === 'Analyst / Viewer' || user.role === 'Staff') {
      result = [...this.submissions].sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    } else if (user.role === 'Counsellor') {
      const myClients = this.getClients();
      const myClientIds = new Set(myClients.map((c) => c.id));
      result = this.submissions
        .filter((s) => myClientIds.has(s.clientId))
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    } else if (user.role === 'Client' && user.clientId) {
      result = this.submissions
        .filter((s) => s.clientId === user.clientId)
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    }

    this.submissionsViewCache = {
      version: this.readCacheVersion,
      userKey,
      data: result,
    };
    return result;
  }

  public getSubmissionsByClientId(clientId: string): AssessmentSubmission[] {
    const user = authService.getCurrentUser();
    if (!user) return [];

    if (user.role === 'Client') {
      if (user.clientId !== clientId) return [];
      return this.submissions
        .filter((s) => s.clientId === clientId)
        .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
    }

    if (user.role === 'Counsellor') {
      const client = this.getClientById(clientId);
      if (!client) return []; // Not assigned to this counsellor
      return this.submissions
        .filter((s) => s.clientId === clientId)
        .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
    }

    if (user.role === 'Super Admin' || user.role === 'Staff' || user.role === 'Analyst' || user.role === 'Analyst / Viewer') {
      return this.submissions
        .filter((s) => s.clientId === clientId)
        .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
    }

    return [];
  }

  public async submitAssessment(data: {
    clientId: string;
    formId: string;
    answers: { questionId: string; answer: any; score?: number }[];
    section5Score?: number;
    gpdsScore?: number;
    totalScore?: number;
  }): Promise<{ submission: AssessmentSubmission; nextStageName?: string; delayDays?: number }> {
    const client = this.clients.find((c) => c.id === data.clientId || c.secureAccessKey === data.clientId);
    if (!client) throw new Error('Client not found');

    const form = this.forms.find((f) => f.id === data.formId || f.code === data.formId);
    if (!form) throw new Error('Form not found');

    const submissionLockKey = `${client.id}:${form.id}`;
    if (this.inFlightSubmissions.has(submissionLockKey)) {
      throw new Error(`Submission for ${form.name} is already in progress. Please wait.`);
    }

    // Duplicate submission guard (Prevent duplicate submission or link reuse)
    const existingSubmission = this.submissions.find(
      (s) => s.clientId === client.id && s.formId === form.id
    );
    if (existingSubmission && client.nextAssessmentId && client.nextAssessmentId !== form.id) {
      throw new Error(`This assessment (${form.name}) has already been completed. Your next scheduled stage is ${client.nextAssessmentName || 'in progress'}.`);
    }

    this.inFlightSubmissions.add(submissionLockKey);
    perfMonitor.start('submitAssessment');
    try {

    // Calculate score
    let calculatedScore: number | undefined = data.totalScore;
    let riskLevel: 'Low' | 'Medium' | 'High' | 'Severe' | undefined = undefined;

    if (calculatedScore === undefined && form.enableScoring) {
      calculatedScore = 0;
      data.answers.forEach((ans) => {
        if (typeof ans.score === 'number') {
          calculatedScore! += ans.score;
        } else if (ans.answer) {
          const qDef = form.questions?.find((q) => q.id === ans.questionId);
          if (qDef && qDef.options) {
            const opt = qDef.options.find((o) => o.value === ans.answer);
            if (opt && typeof opt.score === 'number') {
              calculatedScore! += opt.score;
            }
          }
        }
      });
    }

    // Match scoring range
    if (form.scoringRanges && form.scoringRanges.length > 0 && typeof calculatedScore === 'number') {
      const matched = form.scoringRanges.find(
        (r) => calculatedScore! >= r.minScore && calculatedScore! <= r.maxScore
      );
      if (matched) {
        riskLevel = matched.label;
      }
    }

    const now = new Date().toISOString();
    const submissionId = `sub-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    // Build enriched answers with question text, guaranteeing NO undefined properties
    const enrichedAnswers = data.answers.map((a) => {
      const q = form.questions?.find((item) => item.id === a.questionId);
      return {
        questionId: a.questionId,
        questionText: (a as any).questionText || (q ? q.text : a.questionId) || '',
        questionType: (q ? q.type : 'short_text') as any,
        answer: a.answer !== undefined ? a.answer : '',
        score: typeof a.score === 'number' ? a.score : null,
      };
    });

    const effectiveAuthUid = auth.currentUser?.uid || client.authUid || '';
    if (!client.authUid && effectiveAuthUid) {
      client.authUid = effectiveAuthUid;
    }

    const submission: AssessmentSubmission = {
      id: submissionId,
      clientId: client.id,
      clientName: `${client.firstName} ${client.lastName}`.trim() || client.fullName || 'Client',
      formId: form.id,
      formName: form.name,
      stageId: client.currentStageId,
      submittedAt: now,
      answers: enrichedAnswers,
      section5Score: typeof data.section5Score === 'number' ? data.section5Score : undefined,
      gpdsScore: typeof data.gpdsScore === 'number' ? data.gpdsScore : undefined,
      totalScore: calculatedScore,
      scoreRiskLevel: riskLevel,
      status: riskLevel === 'High' || riskLevel === 'Severe' ? 'Flagged' : 'Completed',
    };

    // A. Build complete assessment response document object for Firestore
    const assessmentResponseDoc = {
      id: submissionId,
      clientId: client.id,
      authUid: effectiveAuthUid || null,
      clientName: `${client.firstName} ${client.lastName}`.trim() || client.fullName || 'Client',
      clientEmail: client.email || auth.currentUser?.email || '',
      formId: form.id,
      formTitle: form.name,
      stageId: client.currentStageId || 'stage-assessment-1',
      answers: enrichedAnswers,
      section5Score: typeof data.section5Score === 'number' ? data.section5Score : null,
      gpdsScore: typeof data.gpdsScore === 'number' ? data.gpdsScore : null,
      score: typeof calculatedScore === 'number' ? calculatedScore : 0,
      totalScore: typeof calculatedScore === 'number' ? calculatedScore : 0,
      severity: riskLevel || 'Standard',
      riskLevel: riskLevel || 'Standard',
      submittedAt: now,
      isComplete: true,
      status: riskLevel === 'High' || riskLevel === 'Severe' ? 'Flagged' : 'Completed',
    };

    // B & C. Write to assessmentResponses/{submissionId} and AWAIT
    if (db && isFirebaseConfigured) {
      try {
        const cleanPayload = cleanForFirestore({
          ...assessmentResponseDoc,
          createdAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'assessmentResponses', submissionId), cleanPayload);
        console.log(`[Firestore] Assessment response ${submissionId} successfully written and verified in collection 'assessmentResponses'.`);
      } catch (err: any) {
        console.error('[Firestore] Error persisting assessment response to Firestore:', err);
        // F. If assessmentResponses write fails:
        // - DO NOT advance the client stage.
        // - DO NOT show the assessment as completed.
        // - Display the actual error.
        // - Leave the client on Initial Assessment.
        throw new Error(
          `Firestore Error: Could not save assessment response to assessmentResponses/${submissionId}: ${err?.message || err}. Workflow stage has NOT been advanced.`
        );
      }
    }

    // E. ONLY AFTER SUCCESSFUL assessmentResponses WRITE:
    // Update client trajectory:
    client.lastAssessmentName = form.name;
    client.lastAssessmentDate = now;
    if (data.section5Score !== undefined || data.gpdsScore !== undefined) {
      client.result = `Section 5 Score: ${data.section5Score ?? 'N/A'}/19, GPDS: ${data.gpdsScore ?? 'N/A'}/10. Risk: ${riskLevel || 'Standard'}`;
    }

    // Determine the next stage in active clinical workflow
    const activeStages = this.getWorkflows(false);
    const currentWorkflowIndex = activeStages.findIndex(
      (w) =>
        w.formId === form.id ||
        w.id === client.currentStageId ||
        (form.id === 'form-recovery-1' && (w.id === 'stage-assessment-1' || w.id === 'stage-initial'))
    );
    const nextStage =
      currentWorkflowIndex >= 0 && currentWorkflowIndex < activeStages.length - 1
        ? activeStages[currentWorkflowIndex + 1]
        : null;

    client.totalAssessmentsCompleted = (client.totalAssessmentsCompleted || 0) + 1;
    client.lastActivityDate = now;
    if (riskLevel) {
      client.riskLevel = riskLevel === 'Severe' ? 'High' : riskLevel;
    }

    let delayDays = 0;
    if (nextStage) {
      delayDays =
        typeof nextStage.delayDaysFromPrevious === 'number'
          ? nextStage.delayDaysFromPrevious
          : (typeof form.waitingDaysAfterCompletion === 'number' ? form.waitingDaysAfterCompletion : 7);
      const nextDueDate = new Date();
      nextDueDate.setDate(nextDueDate.getDate() + delayDays);

      client.currentStageId = nextStage.id;
      client.currentStageName = nextStage.stageName;
      client.nextAssessmentId = nextStage.formId;
      const nextForm = this.getFormById(nextStage.formId);
      client.nextAssessmentName = nextForm ? nextForm.name : nextStage.stageName;
      client.nextAssessmentDueDate = nextDueDate.toISOString();
      client.status = delayDays === 0 ? 'Assessment Due' : 'Active';

      // Queue automated reminder for the next assessment
      this.queueNotification({
        clientId: client.id,
        clientName: `${client.firstName} ${client.lastName}`,
        channel: 'Email',
        recipient: client.email,
        subject: `Your GamblePause ${client.nextAssessmentName} is Scheduled`,
        messageBody: `Hello ${client.firstName},\n\nThank you for completing your ${form.name}.\n\nYour next check-in (${client.nextAssessmentName}) will be ready in ${delayDays} days on ${nextDueDate.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.\n\nKeep holding the pause.\n\nWarmly,\nGamblePause Initiative Africa`,
        triggerType: 'Assessment Ready',
        status: 'Queued',
        scheduledFor: nextDueDate.toISOString(),
      });
    } else {
      // Completed all assessments in the workflow
      client.nextAssessmentId = undefined;
      client.nextAssessmentName = 'Programme Completed';
      client.nextAssessmentDueDate = undefined;
      client.status = 'Completed';

      this.queueNotification({
        clientId: client.id,
        clientName: `${client.firstName} ${client.lastName}`,
        channel: 'Email',
        recipient: client.email,
        subject: 'Congratulations on Completing your GamblePause Journey!',
        messageBody: `Hello ${client.firstName},\n\nCongratulations on completing your assessment pathway with GamblePause Initiative Africa. You have demonstrated incredible perseverance and strength.\n\nOur counsellors remain on standby whenever you need advice or peer connection.\n\nWarm regards,\nGamblePause Initiative Africa`,
        triggerType: 'Assessment Ready',
        status: 'Queued',
        scheduledFor: now,
      });
    }

    // Update client document in collection 'clients/{clientId}' in Firestore
    const clientUpdateData: Record<string, any> = {
      currentStageId: client.currentStageId,
      currentStageName: client.currentStageName || '',
      stage: client.currentStageName || client.currentStageId,
      lastAssessmentName: client.lastAssessmentName,
      lastAssessmentDate: client.lastAssessmentDate,
      nextAssessmentId: client.nextAssessmentId || null,
      nextAssessmentName: client.nextAssessmentName || null,
      nextAssessmentDueDate: client.nextAssessmentDueDate || null,
      status: client.status,
      totalAssessmentsCompleted: client.totalAssessmentsCompleted,
      lastActivityDate: client.lastActivityDate,
    };
    if (client.riskLevel) {
      clientUpdateData.riskLevel = client.riskLevel;
    }
    if (client.result) {
      clientUpdateData.result = client.result;
    }
    if (calculatedScore !== undefined) {
      clientUpdateData.recoveryScore = calculatedScore;
    }
    if (effectiveAuthUid) {
      clientUpdateData.authUid = effectiveAuthUid;
    }

    if (db && isFirebaseConfigured) {
      try {
        await updateDoc(doc(db, 'clients', client.id), cleanForFirestore(clientUpdateData));
        console.log(`[Firestore] Client ${client.id} successfully updated in clients collection.`);
      } catch (clientErr: any) {
        console.warn('[Firestore] updateDoc on client failed, attempting setDoc with merge:', clientErr?.message || clientErr);
        try {
          await setDoc(doc(db, 'clients', client.id), cleanForFirestore(clientUpdateData), { merge: true });
        } catch (setErr: any) {
          monitoringService.handleFirestoreError(setErr, OperationType.WRITE, `clients/${client.id}`, false);
          throw new Error(
            `Assessment response was saved, but failed to update client stage in Firestore (${setErr?.message || setErr}). Please refresh and retry.`
          );
        }
      }
    }

    // Update in-memory collections
    this.submissions.unshift(submission);

    const cIdx = this.clients.findIndex((c) => c.id === client.id);
    if (cIdx >= 0) {
      this.clients[cIdx] = { ...client };
      this.invalidateClientsCache();
    }

    this.logAudit(
      'SUBMIT_ASSESSMENT',
      'Assessment',
      submission.id,
      `Client ${client.firstName} ${client.lastName} submitted "${form.name}". Total score: ${calculatedScore ?? 'N/A'}`
    );

    this.notify();
    return { submission, nextStageName: nextStage?.stageName, delayDays };
    } finally {
      this.inFlightSubmissions.delete(submissionLockKey);
      const dur = perfMonitor.end('submitAssessment', { formId: form.id });
      monitoringService.recordSlowOperation('dataService.submitAssessment', dur);
    }
  }

  // --- Case Notes with Role Enforcement ---
  public getAllCaseNotes(): CaseNote[] {
    const user = authService.getCurrentUser();
    if (!user) return [];
    if (
      user.role === 'Super Admin' ||
      ['ayodejiharbiodun24@gmail.com', 'ladipo.abiose@gamblepause.org'].includes(user.email.toLowerCase())
    ) {
      return [...this.caseNotes].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    if (user.role === 'Counsellor') {
      const myClients = new Set(this.getClients().map((c) => c.id));
      return this.caseNotes.filter((n) => myClients.has(n.clientId) || n.authorId === user.id);
    }
    return [];
  }

  public getCaseNotes(clientId: string): CaseNote[] {
    const user = authService.getCurrentUser();
    if (!user) return [];

    // Clients NEVER have permission to read case notes
    if (user.role === 'Client') return [];

    if (user.role === 'Counsellor') {
      const client = this.getClientById(clientId);
      if (!client) return []; // Client not in their caseload
    }

    return this.caseNotes
      .filter((n) => n.clientId === clientId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public async addCaseNote(clientId: string, content: string, followUpDate?: string, tags: string[] = []): Promise<CaseNote> {
    const user = authService.getCurrentUser();
    if (!user || (user.role !== 'Counsellor' && user.role !== 'Super Admin')) {
      throw new Error('Unauthorized: Only assigned counsellors and administrators can add clinical case notes.');
    }

    const note: CaseNote = {
      id: `note-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      clientId,
      authorId: user.id,
      authorName: user.name,
      authorRole: user.role,
      createdAt: new Date().toISOString(),
      content,
      followUpDate,
      tags,
    };

    if (db && isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'caseNotes', note.id), cleanForFirestore(note));
      } catch (err: any) {
        monitoringService.handleFirestoreError(err, OperationType.WRITE, `caseNotes/${note.id}`, false);
        throw new Error(`Could not save case note to Cloud Firestore: ${err?.message || err}`);
      }
    }

    this.caseNotes.unshift(note);
    this.logAudit('ADD_CASE_NOTE', 'CaseNote', note.id, `Added case note for client ${clientId}`);
    this.saveToStorage();
    this.notify();
    return note;
  }

  // --- Staff Directory with Role Enforcement (stable cached reference per version/user) ---
  public getStaff(): StaffUser[] {
    const user = authService.getCurrentUser();
    if (!user || user.role === 'Client') {
      // Unauthenticated or Client cannot view internal staff list
      return [];
    }
    const userKey = `${user.id}:${user.role}`;
    if (
      this.staffViewCache &&
      this.staffViewCache.version === this.readCacheVersion &&
      this.staffViewCache.userKey === userKey
    ) {
      return this.staffViewCache.data;
    }
    const snapshot = [...this.staff];
    this.staffViewCache = {
      version: this.readCacheVersion,
      userKey,
      data: snapshot,
    };
    return snapshot;
  }

  /**
   * Safely returns public contact info for a client's assigned counsellor
   * Accessible by the client for their own assigned counsellor or by staff
   */
  public getAssignedCounsellorContact(client: Client): {
    name: string;
    phone?: string;
    whatsappNumber?: string;
  } | null {
    if (!client) return null;
    const counsellorId = client.assignedCounsellorId;
    const counsellorAuthUid = client.assignedCounsellorAuthUid;
    const counsellorName = client.assignedCounsellorName;

    if (!counsellorId && !counsellorAuthUid && !counsellorName) {
      return null;
    }

    const counsellorStaff = this.staff.find(
      (s) =>
        (counsellorId && (s.id === counsellorId || s.authUid === counsellorId)) ||
        (counsellorAuthUid && (s.authUid === counsellorAuthUid || s.id === counsellorAuthUid)) ||
        (counsellorName && s.name.toLowerCase() === counsellorName.toLowerCase())
    );

    const name = counsellorStaff?.name || counsellorName || 'Assigned Clinical Team';
    const phone = client.assignedCounsellorPhone || counsellorStaff?.phone;
    const whatsappNumber = client.assignedCounsellorWhatsApp || counsellorStaff?.whatsappNumber || counsellorStaff?.phone;

    return {
      name,
      phone,
      whatsappNumber,
    };
  }

  public async saveStaffUser(user: StaffUser): Promise<StaffUser> {
    const currentUser = authService.getCurrentUser();
    if (!currentUser || currentUser.role !== 'Super Admin') {
      throw new Error('Unauthorized: Only Super Admin can manage staff profiles.');
    }

    // 1. Authoritative Cloud Firestore writes: Await before updating local state
    const cleanUserCountry = String(user.country || '').replace(/\s+/g, ' ').trim();
    const validUserCountry =
      cleanUserCountry && cleanUserCountry.toLowerCase() !== 'other' ? cleanUserCountry : undefined;
    const normalizedUser: StaffUser = {
      ...user,
      ...(validUserCountry ? { country: validUserCountry } : {}),
    };

    if (db && isFirebaseConfigured) {
      const docId = normalizedUser.authUid || normalizedUser.id;
      try {
        await setDoc(
          doc(db, 'users', docId),
          {
            id: docId,
            name: normalizedUser.name,
            email: normalizedUser.email.toLowerCase(),
            phone: normalizedUser.phone || '',
            ...(validUserCountry ? { country: validUserCountry } : {}),
            role: normalizedUser.role,
            active: normalizedUser.active !== false,
            authUid: docId,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        await setDoc(
          doc(db, 'staff', normalizedUser.id),
          {
            ...normalizedUser,
            authUid: docId,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } catch (e: any) {
        console.error('[dataService] Firestore staff update error:', e);
        throw new Error(`Failed to save staff profile in Firestore: ${e?.message || e}`);
      }
    }

    const existingIdx = this.staff.findIndex((s) => s.id === normalizedUser.id);
    if (existingIdx >= 0) {
      this.staff[existingIdx] = { ...this.staff[existingIdx], ...normalizedUser };
    } else {
      this.staff.push(normalizedUser);
    }
    this.logAudit('STAFF_UPDATE', 'Staff', normalizedUser.id, `Saved staff user ${normalizedUser.name} (${normalizedUser.role})`);
    this.notify();
    return normalizedUser;
  }

  /**
   * Safely records or updates a client's country from an intake form submission
   * without overwriting an existing valid country with a blank or "Other" value.
   */
  public async syncClientCountryFromIntake(clientId: string, rawCountry: string): Promise<void> {
    const cleanCountry = String(rawCountry || '').replace(/\s+/g, ' ').trim();
    if (!cleanCountry || cleanCountry.toLowerCase() === 'other' || cleanCountry.toLowerCase() === 'not specified') {
      return;
    }
    const existing = this.clients.find((c) => c.id === clientId);
    if (existing && (existing.country || '').trim() === cleanCountry) {
      return;
    }
    if (db && isFirebaseConfigured) {
      try {
        await updateDoc(doc(db, 'clients', clientId), {
          country: cleanCountry,
          lastActivityDate: new Date().toISOString(),
        });
      } catch (e) {
        console.warn('[DataService] Could not sync client country from intake:', e);
      }
    }
    if (existing) {
      existing.country = cleanCountry;
      this.invalidateClientsCache();
      this.notify();
    }
  }

  /**
   * Safe email synchronization for Super Admin user management.
   * Updates users/{uid}.email (and linked staff/{id}.email if present)
   * NEVER changes the Firebase UID or document ID.
   * Preserves all other profile fields (active, status, role, username, etc.).
   */
  public async syncUserEmail(params: {
    uid: string;
    newEmail: string;
    staffId?: string;
  }): Promise<{ success: boolean; error?: string }> {
    const currentUser = authService.getCurrentUser();
    if (!currentUser || currentUser.role !== 'Super Admin') {
      return { success: false, error: 'Unauthorized: Only Super Admins can manage user emails.' };
    }

    const { uid, newEmail, staffId } = params;
    const cleanEmail = (newEmail || '').trim().toLowerCase();

    // Email validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      return { success: false, error: 'Please enter a valid email address (e.g. user@gamblepause.org).' };
    }

    if (!uid) {
      return { success: false, error: 'Missing required Firebase UID.' };
    }

    if (db && isFirebaseConfigured) {
      try {
        // 1. Verify target doc exists and retrieve existing email for audit
        const userDocRef = doc(db, 'users', uid);
        const userDocSnap = await getDoc(userDocRef);
        const oldEmail = userDocSnap.exists() ? (userDocSnap.data()?.email || '') : '';
        const staffRecord = this.staff.find((s) => s.authUid === uid || s.id === staffId || s.id === uid);

        const userUpdateData: Record<string, any> = {
          email: cleanEmail,
          emailUpdatedAt: serverTimestamp(),
          emailUpdatedBy: currentUser.id || currentUser.email,
        };

        if (!userDocSnap.exists()) {
          userUpdateData.id = uid;
          userUpdateData.authUid = uid;
          userUpdateData.name = staffRecord?.name || 'Staff User';
          userUpdateData.role = staffRecord?.role || 'Staff';
          userUpdateData.active = staffRecord?.active !== false;
          userUpdateData.status = staffRecord?.status || 'Active';
          userUpdateData.createdAt = serverTimestamp();
        }

        // 2. Targeted merge update on users/{uid} - NEVER replaces document or changes UID
        await setDoc(userDocRef, userUpdateData, { merge: true });

        // 3. If a linked staff/{staffId} record exists, update its email as well
        if (staffId) {
          await setDoc(
            doc(db, 'staff', staffId),
            {
              email: cleanEmail,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        } else {
          // Check if any staff doc has authUid == uid
          const staffQuery = query(collection(db, 'staff'), where('authUid', '==', uid));
          const staffSnap = await getDocs(staffQuery);
          for (const sDoc of staffSnap.docs) {
            await setDoc(
              doc(db, 'staff', sDoc.id),
              {
                email: cleanEmail,
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            );
          }
        }

        // 4. Create audit log entry per requirement 17
        try {
          const auditRef = doc(collection(db, 'auditLogs'));
          await setDoc(auditRef, {
            id: auditRef.id,
            action: 'email_changed',
            targetType: 'Staff',
            targetId: uid,
            targetUid: uid,
            oldEmail: oldEmail || null,
            newEmail: cleanEmail,
            performedByUid: currentUser.id,
            performedByEmail: currentUser.email,
            actingSuperAdminUid: currentUser.id,
            actingSuperAdminEmail: currentUser.email,
            timestamp: new Date().toISOString(),
            createdAt: serverTimestamp(),
          });
        } catch (auditErr) {
          console.warn('[DataService] Non-blocking audit log notice:', auditErr);
        }

        console.log(`[Firestore] users/${uid}.email successfully synchronized.`);
      } catch (err: any) {
        console.error('[DataService] Error synchronizing email in Firestore:', err);
        return { success: false, error: err?.message || 'Firestore write error' };
      }
    }

    // 5. Update local memory state without changing UID or active status
    const staffIdx = this.staff.findIndex((s) => s.authUid === uid || s.id === staffId || s.id === uid);
    if (staffIdx >= 0) {
      this.staff[staffIdx].email = cleanEmail;
    }
    this.saveToStorage();
    this.logAudit(
      'EMAIL_CHANGED',
      'Staff',
      uid,
      `User email synchronized to ${cleanEmail} by ${currentUser.name || currentUser.email}`
    );
    this.notify();
    return { success: true };
  }

  /**
   * Generically links and synchronizes any staff or Super Admin member's Firestore profile
   * using their authoritative Firebase Authentication UID.
   */
  public async linkStaffAuthAccount(params: {
    staffId: string;
    authUid: string;
  }): Promise<{ success: boolean; error?: string }> {
    const currentUser = authService.getCurrentUser();
    if (!currentUser || currentUser.role !== 'Super Admin') {
      return { success: false, error: 'Unauthorized: Only Super Admins can configure staff profiles.' };
    }

    const { staffId, authUid } = params;
    const cleanUid = (authUid || '').trim();
    if (!cleanUid || cleanUid.length < 5) {
      return { success: false, error: 'Please enter a valid Firebase Authentication UID.' };
    }

    const staffMember = this.staff.find((s) => s.id === staffId);
    if (!staffMember) {
      return { success: false, error: 'Staff member record not found.' };
    }

    const updatedProfile: StaffUser = {
      ...staffMember,
      authUid: cleanUid,
      active: staffMember.active !== false,
      status: staffMember.status || 'Active',
    };

    if (db && isFirebaseConfigured) {
      try {
        await setDoc(
          doc(db, 'users', cleanUid),
          {
            id: cleanUid,
            authUid: cleanUid,
            name: updatedProfile.name,
            email: updatedProfile.email.toLowerCase(),
            role: updatedProfile.role,
            active: updatedProfile.active,
            status: updatedProfile.status,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        await setDoc(
          doc(db, 'staff', staffMember.id),
          {
            ...updatedProfile,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        this.logAudit(
          'STAFF_AUTH_LINKED',
          'Staff',
          cleanUid,
          `Linked ${updatedProfile.name} (${updatedProfile.role}) to Firebase Auth UID ${cleanUid} by ${currentUser.name || currentUser.email}`
        );
      } catch (err: any) {
        console.error('[DataService] Error linking staff account in Firestore:', err);
        return { success: false, error: err?.message || 'Firestore write error' };
      }
    }

    const existingIdx = this.staff.findIndex((s) => s.id === staffMember.id);
    if (existingIdx >= 0) {
      this.staff[existingIdx] = updatedProfile;
    } else {
      this.staff.push(updatedProfile);
    }
    this.saveToStorage();
    this.notify();
    return { success: true };
  }

  /**
   * Backwards-compatible linkage method for Steven Benjamin, delegating to linkStaffAuthAccount.
   */
  public async syncStevenBenjamin(uid: string): Promise<{ success: boolean; error?: string }> {
    let steven = this.staff.find((s) => s.email?.toLowerCase() === 'stevobenjo@gmail.com');
    if (!steven) {
      steven = {
        id: 'staff-steven',
        authUid: uid,
        name: 'Steven Benjamin',
        email: 'stevobenjo@gmail.com',
        role: 'Super Admin',
        active: true,
        status: 'Active',
        phone: '+234 800 000 0000',
        assignedClientsCount: 0,
      };
      this.staff.push(steven);
    }
    return this.linkStaffAuthAccount({ staffId: steven.id, authUid: uid });
  }

  // --- Notifications ---
  public getNotifications(): NotificationLog[] {
    const user = authService.getCurrentUser();
    if (!user || (user.role !== 'Super Admin' && user.role !== 'Staff')) {
      return [];
    }
    return [...this.notifications].sort(
      (a, b) => new Date(b.scheduledFor).getTime() - new Date(a.scheduledFor).getTime()
    );
  }

  public queueNotification(notif: Omit<NotificationLog, 'id'>): NotificationLog {
    const entry: NotificationLog = {
      ...notif,
      id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      isRead: false,
      readBy: [],
    };
    this.notifications.unshift(entry);
    this.saveToStorage();
    this.notify();

    if (db && isFirebaseConfigured) {
      setDoc(doc(db, 'notifications', entry.id), cleanForFirestore(entry)).catch((err) =>
        console.warn('[Firestore] Notice persisting new notification:', err?.message || err)
      );
    }
    return entry;
  }

  public triggerSendNotification(notifId: string) {
    const notif = this.notifications.find((n) => n.id === notifId);
    if (!notif) return;
    notif.status = 'Sent';
    notif.sentAt = new Date().toISOString();
    this.logAudit(
      'SEND_NOTIFICATION',
      'Client',
      notif.clientId,
      `Sent ${notif.channel} notification to ${notif.recipient} (${notif.subject || notif.triggerType})`
    );
    this.saveToStorage();
  }

  // --- High Level Metrics Isolated By Role ---
  public getDashboardMetrics(providedClients?: Client[]) {
    const user = authService.getCurrentUser();
    if (!user || user.role === 'Client') {
      return {
        totalClients: 0,
        activeClients: 0,
        newClients: 0,
        assessmentsDueToday: 0,
        overdueAssessments: 0,
        completedClients: 0,
        completedAssessments: 0,
        clientsRequiringFollowup: 0,
      };
    }

    // If providedClients is passed (e.g. from active filters in Admin Dashboard), compute metrics on that pool.
    // Otherwise, default to role-authorized caseload.
    const clientPool = (providedClients !== undefined ? providedClients : this.getClients()).filter(isGenuineClient);
    const clientIds = new Set(clientPool.map((c) => c.id));
    const submissionPool = this.submissions.filter((s) => clientIds.has(s.clientId));

    const totalClients = clientPool.length;

    // 1. Active Clients: authoritatively clients with status 'Active' (matches click-through list exactly)
    const activeClients = clientPool.filter((c) => c.status === 'Active').length;
    const activeClientsCohort = clientPool.filter(isClientActiveInPathway);
    const activeInPathwayCount = activeClientsCohort.length;

    // 2. New (7 Days): original client registration/creation date occurred within the rolling 7 days
    const newClients = clientPool.filter(isClientNewInLast7Days).length;

    // 3. Due Today: calculated from active cohort
    const assessmentsDueToday = activeClientsCohort.filter((c) => {
      if (!c.nextAssessmentDueDate) return c.status === 'Assessment Due';
      const d = new Date(c.nextAssessmentDueDate);
      const isToday = d.toDateString() === new Date().toDateString();
      return isToday || c.status === 'Assessment Due';
    }).length;

    // 4. Overdue: calculated from active cohort authoritatively
    const overdueAssessments = activeClientsCohort.filter((c) => isClientOverdue(c)).length;

    // 5. Completed unique clients (clients who completed all 6 stages or status is Completed)
    const completedClients = clientPool.filter(
      (c) =>
        (c.status || '').toLowerCase() === 'completed' ||
        (typeof c.totalAssessmentsCompleted === 'number' && c.totalAssessmentsCompleted >= 6)
    ).length;

    // 5b. Completed assessments filed across cohort (uses exact submissions once loaded; falls back to client counters while lazy-loading)
    const completedAssessments = this.submissionsLoaded
      ? submissionPool.length
      : clientPool.reduce(
          (sum, c) => sum + (typeof c.totalAssessmentsCompleted === 'number' ? c.totalAssessmentsCompleted : 0),
          0
        );

    // 6. High Priority: calculated ONLY from the CURRENT ACTIVE CLIENT COHORT
    const clientsRequiringFollowup = activeClientsCohort.filter(
      (c) => c.riskLevel === 'High' || c.status === 'Overdue' || c.status === 'Assessment Due'
    ).length;

    return {
      totalClients,
      activeClients,
      newClients,
      assessmentsDueToday,
      overdueAssessments,
      completedClients,
      completedAssessments,
      clientsRequiringFollowup,
      activeInPathwayCount,
      submissionsLoaded: this.submissionsLoaded,
    };
  }
}

/**
 * Authoritative check if a client is an active participant in the clinical pathway.
 * Inactive / Completed clients (Completed, Archived, Deactivated, Withdrawn, Closed, or completed all 6 canonical stages)
 * are excluded from operational active metrics and high-priority follow-up queues.
 */
export function isClientActiveInPathway(client: Client): boolean {
  if (!client) return false;

  // Explicit active/deactivation flags check
  if ((client as any).active === false || (client as any).isDeactivated === true || (client as any).deactivated === true) {
    return false;
  }

  // Clients with unassigned/missing status or not enrolled in a pathway are not active
  if (!client.status) {
    return false;
  }

  const status = client.status.toLowerCase().trim();
  const inactiveStatuses = ['completed', 'archived', 'deactivated', 'withdrawn', 'closed', 'inactive', 'referred'];
  if (inactiveStatuses.includes(status)) {
    return false;
  }

  // Canonical clinical pathway completion: clients who have completed all six stages
  // (Assessment 1.0, 2.0, 3.0, 4.0, 5.0, and Client Feedback)
  if (typeof client.totalAssessmentsCompleted === 'number' && client.totalAssessmentsCompleted >= 6) {
    return false;
  }

  if (client.currentStageId === 'stage-completed' || client.currentStageName === 'Completed') {
    return false;
  }

  return true;
}

/**
 * Check if a client is a historical migrated record without an authentic source registration date.
 */
export function isHistoricalMigratedClient(client: Client): boolean {
  if (!client) return false;
  if (client.result && client.result.toLowerCase().includes('historical')) return true;
  if (client.howHeard && client.howHeard.toLowerCase().includes('historical')) return true;
  if (client.status === 'Completed' && typeof client.totalAssessmentsCompleted === 'number' && client.totalAssessmentsCompleted >= 6 && client.result?.includes('Migration')) {
    return true;
  }
  return false;
}

/**
 * Authoritative check if client's ORIGINAL registration / creation date occurred within the rolling 7-day window.
 * Strictly checks authentic registration timestamps (createdAt, registeredAt, registrationDate, created_at)
 * and does NOT substitute migration import dates, assessment dates, or update timestamps.
 */
export function isClientNewInLast7Days(client: Client): boolean {
  if (!client) return false;

  // Historical migrated clients with no original registration date in the source spreadsheet
  // must NOT be counted as newly registered.
  if (isHistoricalMigratedClient(client)) {
    return false;
  }

  // Authoritative date field lookup
  const dateStr = client.createdAt || client.registeredAt || client.registrationDate || client.created_at;
  if (!dateStr || typeof dateStr !== 'string') {
    return false;
  }

  const regTimestamp = new Date(dateStr).getTime();
  if (isNaN(regTimestamp)) {
    return false;
  }

  const now = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  return regTimestamp <= now && regTimestamp >= (now - sevenDaysMs);
}

/**
 * Authoritative check to identify genuine clients and exclude test users, probe users,
 * demo data, and permanently consumed test IDs from live clinical statistics.
 */
export function isGenuineClient(client: Client): boolean {
  if (!client || !client.id) return false;

  // 1. Explicit demo/test flags
  if (client.isDemo === true || client.isTest === true || (client as any).isProbe === true) {
    return false;
  }

  // 2. Explicit test / probe status
  const statusLower = (client.status || '').toLowerCase().trim();
  if (statusLower === 'test' || statusLower === 'probe' || statusLower === 'demo') {
    return false;
  }

  // 3. Known single-client test IDs (e.g. GP-0018 test-run record)
  const idUpper = client.id.toUpperCase().trim();
  if (idUpper === 'GP-0018') {
    return false;
  }

  // 4. Test / Probe / Synthetic email patterns (RFC 2606 example domains or synthetic test prefixes)
  const emailLower = (client.email || '').toLowerCase().trim();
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
    return false;
  }

  // 5. Test / Probe synthetic names
  const fullNameLower = `${client.firstName || ''} ${client.lastName || ''} ${client.fullName || ''}`.toLowerCase().trim();
  if (
    fullNameLower.includes('probe user') ||
    fullNameLower.includes('test user') ||
    fullNameLower.includes('test client') ||
    fullNameLower.includes('probe client') ||
    fullNameLower === 'test' ||
    fullNameLower === 'probe' ||
    fullNameLower === 'scanner' ||
    fullNameLower === 'scan' ||
    fullNameLower === 'check' ||
    fullNameLower.startsWith('scanner') ||
    fullNameLower.startsWith('scan ') ||
    fullNameLower.startsWith('check ') ||
    fullNameLower.startsWith('probe ') ||
    fullNameLower.startsWith('test ')
  ) {
    return false;
  }

  return true;
}

/**
 * Authoritative check if a client has an upcoming due assessment or scheduled check-in.
 * Requirements:
 * - Genuine registered client and active in pathway (not Completed, Closed, Archived, Inactive, Deactivated)
 * - Must have a valid, parseable nextAssessmentDueDate
 * - Due date falls within the upcoming window (>= start of today local time)
 * - Must NOT be past-due / overdue (past-due clients belong strictly in Overdue)
 * - Completed/cancelled tasks excluded
 */
export function isClientUpcomingDue(client: Client, now: Date = new Date()): boolean {
  if (!client || !isGenuineClient(client) || !isClientActiveInPathway(client)) {
    return false;
  }
  if (!client.nextAssessmentDueDate || typeof client.nextAssessmentDueDate !== 'string') {
    return false;
  }
  const dueTimestamp = new Date(client.nextAssessmentDueDate).getTime();
  if (isNaN(dueTimestamp)) {
    return false;
  }

  // Client explicitly marked 'Overdue' belongs in Overdue, not Upcoming
  if (client.status === 'Overdue') {
    return false;
  }

  // If the due date has already passed prior to now, it belongs strictly in Overdue
  if (dueTimestamp < now.getTime()) {
    return false;
  }

  return true;
}

/**
 * Authoritative check if a client has an overdue assessment, scheduled check-in, or task.
 * Requirements:
 * - Genuine registered client and active in pathway (not Completed, Closed, Archived, Inactive, Deactivated)
 * - Must have an outstanding assessment/task whose due date has passed (< now)
 *   OR status is explicitly 'Overdue' with an uncompleted assessment
 * - Completed or cancelled tasks excluded
 */
export function isClientOverdue(client: Client, now: Date = new Date()): boolean {
  if (!client || !isGenuineClient(client) || !isClientActiveInPathway(client)) {
    return false;
  }

  // If status is explicitly 'Overdue'
  if (client.status === 'Overdue') {
    return true;
  }

  if (!client.nextAssessmentDueDate || typeof client.nextAssessmentDueDate !== 'string') {
    return false;
  }

  const dueTimestamp = new Date(client.nextAssessmentDueDate).getTime();
  if (isNaN(dueTimestamp)) {
    return false;
  }

  // Strictly in the past relative to now
  return dueTimestamp < now.getTime();
}

const clientSearchIndexCache = new WeakMap<Client, { blob: string; digits: string }>();

function getClientSearchEntry(client: Client): { blob: string; digits: string } {
  const cached = clientSearchIndexCache.get(client);
  if (cached) return cached;

  const firstName = client.firstName || '';
  const lastName = client.lastName || '';
  const preferredName = client.preferredName || '';
  const fullName = client.fullName || `${firstName} ${lastName}`;
  const rawPhone = (client.phone || '').toLowerCase();
  const entry = {
    blob: `${(client.id || '').toLowerCase()}|${firstName.toLowerCase()} ${lastName.toLowerCase()} ${preferredName.toLowerCase()} ${fullName.toLowerCase()}|${(client.email || '').toLowerCase()}|${rawPhone}|${(client.location || '').toLowerCase()} ${(client.state || '').toLowerCase()} ${(client.country || '').toLowerCase()} ${(client.address || '').toLowerCase()}|${(client.assignedCounsellorName || '').toLowerCase()} ${(client.assignedCounsellorId || '').toLowerCase()}`,
    digits: rawPhone.replace(/[^0-9]/g, ''),
  };
  clientSearchIndexCache.set(client, entry);
  return entry;
}

/**
 * Safe, crash-proof search utility for matching a client by query string.
 * Supports: exact/partial Client ID, name, email, phone number, location, state, country, counsellor.
 * Uses WeakMap precomputed lowercase index for O(N) single-pass filtering at 1000+ client scale.
 */
export function matchClientSearch(client: Client, queryText: string): boolean {
  if (!client) return false;
  if (!queryText || !queryText.trim()) return true;

  const q = queryText.toLowerCase().trim();
  const entry = getClientSearchEntry(client);
  if (entry.blob.includes(q)) return true;

  if (/^[\d\s+\-().]+$/.test(q)) {
    const qDigits = q.replace(/[^0-9]/g, '');
    if (qDigits.length >= 3 && entry.digits.includes(qDigits)) {
      return true;
    }
  }
  return false;
}

export const dataService = new DataService();
