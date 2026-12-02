import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  BulkAssignmentJobSummary,
  BulkAssignmentReport,
  dataService,
} from '../../services/dataService';

interface BulkAssignModalProps {
  isOpen: boolean;
  onClose: () => void;
  unassignedEstimate: number;
}

const REASON_LABELS: Record<string, string> = {
  test_or_probe: 'Test / Probe Record',
  scanner: 'Scanner Record',
  demo: 'Demo Record',
  deleted: 'Deleted Record',
  invalid: 'Invalid Record',
  duplicate_client_record: 'Duplicate Client Record',
  historical_completed_preserved: 'Historical Completed Preserved',
  already_assigned_concurrently: 'Assigned Concurrently',
};

export const BulkAssignModal: React.FC<BulkAssignModalProps> = ({
  isOpen,
  onClose,
  unassignedEstimate,
}) => {
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<BulkAssignmentReport | null>(null);
  const [resumableJob, setResumableJob] = useState<BulkAssignmentJobSummary | null>(null);
  const [progressInfo, setProgressInfo] = useState<{
    phase: 'starting' | 'processing' | 'verifying' | 'completed';
    job?: BulkAssignmentJobSummary;
    message: string;
  } | null>(null);
  const [showSkippedDetails, setShowSkippedDetails] = useState(false);

  const loadPreview = async () => {
    setIsLoadingPreview(true);
    setError(null);
    const res = await dataService.previewBulkAssignment();
    if (!res.success || !res.report) {
      setError(res.error || 'Unable to generate bulk assignment preview.');
      setReport(null);
      setResumableJob(res.resumableJob || null);
    } else {
      setReport(res.report);
      setResumableJob(res.resumableJob || null);
    }
    setIsLoadingPreview(false);
  };

  useEffect(() => {
    if (isOpen) {
      setShowSkippedDetails(false);
      setProgressInfo(null);
      loadPreview();
    } else {
      setReport(null);
      setResumableJob(null);
      setProgressInfo(null);
      setError(null);
      setIsExecuting(false);
      setIsLoadingPreview(false);
    }
  }, [isOpen]);

  const handleExecute = async (resumeJobId?: string) => {
    setIsExecuting(true);
    setError(null);
    setProgressInfo({
      phase: 'starting',
      message: resumeJobId
        ? `Resuming checkpointed job ${resumeJobId}...`
        : 'Starting persistent server-side bulk assignment job...',
    });

    const res = await dataService.bulkAssignUnassignedClients({
      dryRun: false,
      resumeJobId,
      batchSize: 50,
      onProgress: (info) => {
        setProgressInfo(info);
        if (info.job) {
          setResumableJob(info.job);
        }
      },
    });

    if (!res.success || !res.report || res.report.verified === false) {
      setError(res.error || 'Bulk client assignment failed before Firestore verification.');
      if (res.resumableJob) {
        setResumableJob(res.resumableJob);
      }
    } else {
      setReport(res.report);
      setResumableJob(null);
    }
    setIsExecuting(false);
  };

  if (!isOpen) return null;

  const isCompletedRun = Boolean(report && !report.dryRun && report.verified !== false);
  const liveJob = progressInfo?.job;
  const pct =
    liveJob && liveJob.previouslyUnassignedCount > 0
      ? Math.min(100, Math.round((liveJob.processedCount / liveJob.previouslyUnassignedCount) * 100))
      : 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl border border-gray-200 shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between bg-gray-50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-100 border border-red-200 flex items-center justify-center text-red-700">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black text-gray-950">
                {isCompletedRun
                  ? 'Verified Bulk Assignment Summary Report'
                  : 'Automatic Workload-Balanced Bulk Assignment'}
              </h2>
              <p className="text-xs text-gray-500">
                Fairly distributes unassigned genuine clients across active eligible counsellors with persistent batch checkpoints and independent Firestore verification.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isExecuting}
            className="p-2 rounded-lg text-gray-500 hover:text-gray-900 hover:bg-gray-200/70 transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {error && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 text-xs flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div className="space-y-1 flex-1">
                <div className="font-bold text-sm">Server-Side Bulk Assignment Blocked / Failed</div>
                <p className="leading-relaxed">{error}</p>
              </div>
              <button
                type="button"
                onClick={resumableJob && !resumableJob.verified ? () => handleExecute(resumableJob.jobId) : loadPreview}
                disabled={isLoadingPreview || isExecuting}
                className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold shrink-0 cursor-pointer disabled:opacity-50"
              >
                {resumableJob && !resumableJob.verified ? 'Resume Job' : 'Retry Audit'}
              </button>
            </div>
          )}

          {/* Live Batch Execution Progress */}
          {isExecuting && progressInfo && (
            <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 text-blue-950 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold">
                  <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
                  <span>{progressInfo.message}</span>
                </div>
                {liveJob && (
                  <span className="font-mono font-bold text-blue-800">
                    {pct}% ({liveJob.processedCount}/{liveJob.previouslyUnassignedCount})
                  </span>
                )}
              </div>
              {liveJob && liveJob.previouslyUnassignedCount > 0 && (
                <div className="w-full h-2.5 bg-blue-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              )}
              {liveJob && (
                <div className="flex flex-wrap items-center gap-4 text-[11px] text-blue-800">
                  <span>Job ID: <span className="font-mono">{liveJob.jobId}</span></span>
                  <span>Batches: <strong>{liveJob.completedBatches}</strong> / {liveJob.totalBatches}</span>
                  <span>Committed: <strong>{liveJob.successCount}</strong></span>
                  {liveJob.skippedCount > 0 && <span>Skipped Concurrently: <strong>{liveJob.skippedCount}</strong></span>}
                </div>
              )}
            </div>
          )}

          {/* Resumable Interrupted Job Banner */}
          {!isExecuting && !isCompletedRun && resumableJob && !resumableJob.verified && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="font-bold text-sm flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700" />
                  <span>Incomplete Bulk Assignment Job Detected</span>
                </div>
                <p className="text-amber-900">
                  Job <span className="font-mono font-semibold">{resumableJob.jobId}</span> paused at{' '}
                  <strong>{resumableJob.processedCount}</strong> of{' '}
                  <strong>{resumableJob.previouslyUnassignedCount}</strong> clients (Batch{' '}
                  {resumableJob.completedBatches} of {resumableJob.totalBatches}). Resuming continues safely from this Firestore checkpoint with zero duplicate assignments.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleExecute(resumableJob.jobId)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-700 hover:bg-amber-800 text-white font-bold shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Resume Checkpoint</span>
              </button>
            </div>
          )}

          {isLoadingPreview && (
            <div className="py-16 flex flex-col items-center justify-center text-center space-y-3">
              <Loader2 className="w-8 h-8 text-red-600 animate-spin" />
              <div className="text-sm font-bold text-gray-900">
                Auditing Firebase Counsellors, Auth Status &amp; {unassignedEstimate} Unassigned Clients...
              </div>
              <p className="text-xs text-gray-500 max-w-md">
                Verifying active Counsellor accounts, counting existing caseloads, filtering test/probe/duplicate records, and calculating a balanced workload plan.
              </p>
            </div>
          )}

          {!isLoadingPreview && report && (
            <>
              {/* Status banner */}
              {isCompletedRun ? (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 flex items-start gap-3 text-xs">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-sm">{report.message}</div>
                    <div className="text-emerald-800 mt-1">
                      Executed by <strong>{report.initiatedBy.name}</strong> ({report.initiatedBy.email}) on{' '}
                      {new Date(report.executedAt).toLocaleString('en-GB')} · Job ID:{' '}
                      <span className="font-mono">{report.jobId || report.runId}</span>
                      {typeof report.totalBatches === 'number' && report.totalBatches > 0 && (
                        <> · Batches Verified: {report.completedBatches ?? report.totalBatches}/{report.totalBatches}</>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 flex items-start gap-3 text-xs">
                  <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-sm">Authoritative Dry-Run Preview</div>
                    <p className="mt-0.5 text-amber-900">{report.message}</p>
                    <p className="mt-1 text-[11px] text-amber-800">
                      Existing valid active counsellor assignments ({report.alreadyAssignedProtectedCount}) will remain untouched. Assessment responses, case notes, and clinical history are never modified.
                    </p>
                  </div>
                </div>
              )}

              {/* Summary KPIs */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="p-3.5 rounded-xl bg-gray-50 border border-gray-200">
                  <div className="text-[11px] font-bold text-gray-500 uppercase">Genuine Clients</div>
                  <div className="text-xl font-black text-gray-950 mt-1">{report.totalGenuineClients}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                  <div className="text-[11px] font-bold text-amber-800 uppercase">Previously Unassigned</div>
                  <div className="text-xl font-black text-amber-900 mt-1">{report.previouslyUnassignedCount}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                  <div className="text-[11px] font-bold text-emerald-800 uppercase">
                    {isCompletedRun ? 'Verified Assigned' : 'Planned to Assign'}
                  </div>
                  <div className="text-xl font-black text-emerald-700 mt-1">{report.newlyAssignedCount}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-gray-50 border border-gray-200">
                  <div className="text-[11px] font-bold text-gray-500 uppercase">Remaining Unassigned</div>
                  <div className="text-xl font-black text-gray-950 mt-1">{report.remainingUnassignedCount}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200">
                  <div className="text-[11px] font-bold text-blue-800 uppercase">Active Counsellors</div>
                  <div className="text-xl font-black text-blue-800 mt-1">{report.activeCounsellorsCount}</div>
                </div>
              </div>

              {/* Per-counsellor breakdown */}
              <div className="border border-gray-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
                  <h3 className="text-xs font-black uppercase tracking-wider text-gray-700">
                    Per-Counsellor Workload Distribution
                  </h3>
                  <span className="text-[11px] text-gray-500">
                    Least-loaded-first balanced across active eligible counsellors
                  </span>
                </div>
                {report.perCounsellorBreakdown.length === 0 ? (
                  <div className="p-6 text-center text-xs text-red-700 font-semibold">
                    Zero eligible active counsellors found in Firebase. No clients can be assigned until at least one Counsellor account is Active.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-gray-50/60 text-gray-500 font-bold border-b border-gray-200">
                        <tr>
                          <th className="px-4 py-2.5">Counsellor</th>
                          <th className="px-4 py-2.5 text-center">Before (Active / Total)</th>
                          <th className="px-4 py-2.5 text-center">
                            {isCompletedRun ? 'Newly Assigned' : 'To Assign'}
                          </th>
                          <th className="px-4 py-2.5 text-center">After Active</th>
                          <th className="px-4 py-2.5 text-center">After Total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {report.perCounsellorBreakdown.map((b) => (
                          <tr key={b.counsellorId} className="hover:bg-gray-50/70">
                            <td className="px-4 py-2.5">
                              <div className="font-bold text-gray-900">{b.name}</div>
                              <div className="text-[11px] text-gray-500 font-mono">{b.email || b.counsellorId}</div>
                            </td>
                            <td className="px-4 py-2.5 text-center text-gray-700 font-medium">
                              {b.beforeActiveCount} / {b.beforeTotalCount}
                            </td>
                            <td className="px-4 py-2.5 text-center">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                +{b.newlyAssignedCount}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-center font-black text-gray-950">
                              {b.afterActiveCount}
                            </td>
                            <td className="px-4 py-2.5 text-center font-semibold text-gray-700">
                              {b.afterTotalCount}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Skipped records summary */}
              <div className="border border-gray-200 rounded-xl p-4 bg-gray-50/60 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-black uppercase tracking-wider text-gray-700">
                    Protected &amp; Skipped Records Summary
                  </h3>
                  {report.skippedRecords.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowSkippedDetails((v) => !v)}
                      className="text-xs font-bold text-red-700 hover:text-red-800 cursor-pointer"
                    >
                      {showSkippedDetails
                        ? 'Hide Excluded Records'
                        : `Inspect ${report.skippedRecords.length} Excluded Record(s)`}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 text-xs">
                  <div className="bg-white p-2.5 rounded-lg border border-gray-200">
                    <div className="text-[10px] font-bold text-gray-500">Protected Active</div>
                    <div className="font-black text-gray-900">{report.skippedSummary.alreadyAssignedActive}</div>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-gray-200">
                    <div className="text-[10px] font-bold text-gray-500">Test / Probe / Scan</div>
                    <div className="font-black text-gray-900">{report.skippedSummary.testOrProbeOrScanner}</div>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-gray-200">
                    <div className="text-[10px] font-bold text-gray-500">Demo</div>
                    <div className="font-black text-gray-900">{report.skippedSummary.demo}</div>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-gray-200">
                    <div className="text-[10px] font-bold text-gray-500">Duplicates</div>
                    <div className="font-black text-gray-900">{report.skippedSummary.duplicate}</div>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-gray-200">
                    <div className="text-[10px] font-bold text-gray-500">Invalid / Deleted</div>
                    <div className="font-black text-gray-900">
                      {report.skippedSummary.invalid + report.skippedSummary.deleted}
                    </div>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-gray-200">
                    <div className="text-[10px] font-bold text-gray-500">Historical Preserved</div>
                    <div className="font-black text-gray-900">
                      {report.skippedSummary.historicalCompletedPreserved}
                    </div>
                  </div>
                </div>

                {showSkippedDetails && report.skippedRecords.length > 0 && (
                  <div className="max-h-48 overflow-y-auto border border-gray-200 rounded-lg bg-white divide-y divide-gray-100 text-xs">
                    {report.skippedRecords.map((sk, idx) => (
                      <div key={`${sk.clientId}-${idx}`} className="px-3 py-2 flex items-start justify-between gap-3">
                        <div>
                          <span className="font-bold text-gray-900">{sk.clientName}</span>{' '}
                          <span className="font-mono text-[11px] text-gray-500">({sk.clientId})</span>
                          <div className="text-[11px] text-gray-500">{sk.detail}</div>
                        </div>
                        <span className="px-2 py-0.5 rounded bg-gray-100 text-gray-700 font-semibold text-[10px] shrink-0">
                          {REASON_LABELS[sk.reason] || sk.reason}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-200 bg-gray-50 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={loadPreview}
            disabled={isLoadingPreview || isExecuting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-gray-300 bg-white hover:bg-gray-100 text-gray-700 text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingPreview ? 'animate-spin' : ''}`} />
            <span>Refresh Audit</span>
          </button>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isExecuting}
              className="px-4 py-2 rounded-xl border border-gray-300 bg-white hover:bg-gray-100 text-gray-800 text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {isCompletedRun ? 'Done' : 'Cancel'}
            </button>

            {!isCompletedRun && (
              <button
                type="button"
                onClick={() => handleExecute()}
                disabled={
                  isLoadingPreview ||
                  isExecuting ||
                  !report ||
                  report.newlyAssignedCount === 0 ||
                  report.activeCounsellorsCount === 0
                }
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isExecuting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>
                      {liveJob
                        ? `Processing ${liveJob.processedCount}/${liveJob.previouslyUnassignedCount}...`
                        : 'Assigning Clients...'}
                    </span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    <span>
                      Assign {report?.newlyAssignedCount ?? 0} Unassigned Client
                      {report?.newlyAssignedCount === 1 ? '' : 's'} Fairly
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
