import { getAdminAuthInstance, getAdminFirestoreInstance } from '../_utils/firebaseAdmin';
import { verifyCallerAccess } from '../_utils/verifyAuth';
import { applyApiHeaders } from '../_utils/cors';
import {
  BulkAssignmentConflictError,
  BulkAssignmentNotFoundError,
  executeBulkAssignUnassignedClients,
  finalizeBulkAssignmentJob,
  getLatestBulkAssignmentJob,
  previewBulkAssignmentPlan,
  startBulkAssignmentJob,
  stepBulkAssignmentJob,
} from '../_utils/bulkAssignment';

function hasAdminCredentials(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT ||
      (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  );
}

export default async function handler(req: any, res: any) {
  if (applyApiHeaders(req, res, 'GET, POST, OPTIONS')) {
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ success: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed. Use GET or POST.' });
  }

  const authHeader = req.headers?.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      code: 'MISSING_BEARER_TOKEN',
      error: 'Unauthorized: Missing Firebase Bearer token.',
    });
  }

  if (!hasAdminCredentials()) {
    return res.status(503).json({
      success: false,
      code: 'ADMIN_CREDENTIALS_UNAVAILABLE',
      error:
        'Firebase Admin SDK credentials (FIREBASE_SERVICE_ACCOUNT or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY) are not configured on this server. Bulk assignment cannot proceed safely without authoritative Admin access.',
    });
  }

  const adminAuth = getAdminAuthInstance();
  const adminDb = getAdminFirestoreInstance();
  if (!adminDb) {
    return res.status(503).json({
      success: false,
      code: 'ADMIN_FIRESTORE_UNAVAILABLE',
      error: 'Firebase Admin Firestore instance could not be initialized on this server.',
    });
  }

  const idToken = authHeader.replace('Bearer ', '').trim();
  let callerUid = '';
  let callerEmail = '';
  let callerName = '';
  let isSuperAdmin = false;

  try {
    const caller = await verifyCallerAccess(idToken, adminAuth, adminDb);
    callerUid = caller.uid;
    callerEmail = caller.email;
    callerName = caller.name;
    isSuperAdmin = caller.isSuperAdmin;
  } catch (err: any) {
    return res.status(401).json({
      success: false,
      code: 'INVALID_TOKEN',
      error: `Unauthorized: Invalid or expired Firebase authentication token (${err?.message || err}).`,
    });
  }

  if (!isSuperAdmin) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN_SUPER_ADMIN_ONLY',
      error: 'Forbidden: Bulk client assignment is strictly restricted to active authorized Super Admins.',
    });
  }

  const initiatedBy = {
    uid: callerUid,
    name: callerName,
    email: callerEmail,
  };

  try {
    if (req.method === 'GET') {
      const queryJobId = typeof req.query?.jobId === 'string' ? req.query.jobId.trim() : undefined;
      const statusResult = await getLatestBulkAssignmentJob(adminDb, queryJobId);
      return res.status(200).json({
        success: true,
        action: 'status',
        latestJob: statusResult.latestJob,
        resumableJob: statusResult.resumableJob,
        report: statusResult.job?.finalReport || null,
      });
    }

    const body = req.body || {};
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const dryRun = Boolean(body.dryRun);

    if (action === 'status') {
      const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : undefined;
      const statusResult = await getLatestBulkAssignmentJob(adminDb, jobId);
      return res.status(200).json({
        success: true,
        action: 'status',
        latestJob: statusResult.latestJob,
        resumableJob: statusResult.resumableJob,
        report: statusResult.job?.finalReport || null,
      });
    }

    if (action === 'preview' || (!action && dryRun)) {
      const preview = await previewBulkAssignmentPlan({
        db: adminDb,
        adminAuth,
        initiatedBy,
      });
      return res.status(200).json({
        success: true,
        action: 'preview',
        verified: true,
        report: preview.report,
        resumableJob: preview.resumableJob,
        latestJob: preview.latestJob,
      });
    }

    if (action === 'start') {
      const batchSize = typeof body.batchSize === 'number' ? body.batchSize : undefined;
      const started = await startBulkAssignmentJob({
        db: adminDb,
        adminAuth,
        initiatedBy,
        batchSize,
      });
      return res.status(200).json({
        success: true,
        action: 'start',
        verified: Boolean(started.completedImmediately && started.report?.verified),
        job: started.job,
        completedImmediately: Boolean(started.completedImmediately),
        report: started.report || null,
      });
    }

    if (action === 'step') {
      const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
      if (!jobId) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_JOB_ID',
          error: 'Missing required jobId for action="step".',
        });
      }
      const stepRes = await stepBulkAssignmentJob({
        db: adminDb,
        initiatedBy,
        jobId,
      });
      return res.status(200).json({
        success: true,
        action: 'step',
        job: stepRes.job,
        hasMore: stepRes.hasMore,
        batchAssignedCount: stepRes.batchAssignedCount,
        batchSkippedCount: stepRes.batchSkippedCount,
        report: stepRes.report || null,
      });
    }

    if (action === 'finalize') {
      const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
      if (!jobId) {
        return res.status(400).json({
          success: false,
          code: 'MISSING_JOB_ID',
          error: 'Missing required jobId for action="finalize".',
        });
      }
      const finalized = await finalizeBulkAssignmentJob({
        db: adminDb,
        initiatedBy,
        jobId,
      });
      return res.status(200).json({
        success: true,
        action: 'finalize',
        verified: true,
        job: finalized.job,
        report: finalized.report,
      });
    }

    // Default single-call execution (runs start -> step batches -> finalize + verify)
    const report = await executeBulkAssignUnassignedClients({
      db: adminDb,
      adminAuth,
      initiatedBy,
      dryRun: false,
    });

    return res.status(200).json({
      success: true,
      action: 'execute',
      verified: Boolean(report.verified !== false),
      report,
    });
  } catch (err: any) {
    if (err instanceof BulkAssignmentConflictError) {
      return res.status(409).json({
        success: false,
        code: 'BULK_ASSIGNMENT_IN_PROGRESS',
        error: err.message,
      });
    }
    if (err instanceof BulkAssignmentNotFoundError) {
      return res.status(404).json({
        success: false,
        code: 'BULK_JOB_NOT_FOUND',
        error: err.message,
      });
    }
    console.error('[api/admin/bulk-assign-clients] Bulk assignment failed:', err?.message || err);
    return res.status(500).json({
      success: false,
      code: 'BULK_ASSIGNMENT_ERROR',
      error: err?.message || 'Bulk client assignment failed unexpectedly.',
    });
  }
}
