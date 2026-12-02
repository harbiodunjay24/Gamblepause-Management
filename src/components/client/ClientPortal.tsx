import React, { useState, useEffect } from 'react';
import {
  CheckCircle2,
  Lock,
  Clock,
  ArrowRight,
  LogOut,
  ShieldCheck,
  PhoneCall,
  Sparkles,
  User,
  Shield,
  AlertTriangle,
  FlaskConical,
} from 'lucide-react';
import { Client, WorkflowStage, FormDefinition } from '../../types';
import { dataService } from '../../services/dataService';
import { AuthUser } from '../../services/authService';
import { auth } from '../../lib/firebase';

interface ClientPortalProps {
  user: AuthUser;
  onStartAssessment: (formId: string) => void;
  onLogout: () => void;
}

export const ClientPortal: React.FC<ClientPortalProps> = ({
  user,
  onStartAssessment,
  onLogout,
}) => {
  const [client, setClient] = useState<Client | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowStage[]>([]);
  const [forms, setForms] = useState<FormDefinition[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let isMounted = true;

    async function loadClientRecord(showLoadingSpinner: boolean = false) {
      if (showLoadingSpinner) {
        setIsLoading(true);
        setLookupError(null);
      }
      const authUid = auth.currentUser?.uid || user.id;

      let foundClient: Client | undefined = undefined;

      // 1. Authoritative lookup: query Firestore for where client.authUid == auth.currentUser.uid
      if (authUid) {
        try {
          foundClient = await dataService.getClientByAuthUid(authUid);
        } catch (err: any) {
          console.warn('[ClientPortal] Authoritative client lookup notice:', err);
          if (isMounted) {
            setLookupError(err?.message || 'Unable to verify your client profile from Cloud Firestore.');
          }
        }
      }

      // 2. Fallback by user.clientId if not resolved by authUid
      if (!foundClient && user.clientId) {
        foundClient = dataService.getClientById(user.clientId);
      }

      if (isMounted) {
        if (foundClient) {
          if (showLoadingSpinner) {
            dataService.fetchClientDetailBundle(foundClient.id).catch(() => {});
          }
          setClient((prev) => {
            if (prev && prev.id === foundClient.id && prev.lastActivityDate === foundClient.lastActivityDate && prev.status === foundClient.status && prev.currentStageId === foundClient.currentStageId && prev.nextAssessmentId === foundClient.nextAssessmentId) {
              return prev;
            }
            return foundClient;
          });
        } else if (showLoadingSpinner) {
          // Only nullify client if initial load truly yielded no record
          setClient(null);
        }
        setWorkflows(dataService.getWorkflows(false));
        setForms(dataService.getForms());
        setIsLoading(false);
      }
    }

    // Initial load displays loading spinner
    loadClientRecord(true);

    // Real-time background sync updates silently without unmounting the view
    const unsub = dataService.subscribe(() => {
      loadClientRecord(false);
    });

    return () => {
      isMounted = false;
      unsub();
    };
  }, [user.clientId, user.id, retryToken]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center text-gray-900">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-red-600"></div>
      </div>
    );
  }

  if (!client) {
    const syncError = lookupError || dataService.getSyncError();
    return (
      <div className="min-h-screen bg-gray-50 text-gray-900 flex flex-col items-center justify-center p-4">
        <div className="bg-white border border-gray-200 p-8 rounded-3xl max-w-md w-full text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 border border-red-200 flex items-center justify-center mx-auto">
            {syncError ? <AlertTriangle className="w-6 h-6" /> : <Lock className="w-6 h-6" />}
          </div>
          <h2 className="text-xl font-black text-gray-950">
            {syncError ? 'Unable to Connect to Client Record' : 'Client Record Not Found'}
          </h2>
          <p className="text-sm text-gray-500">
            {syncError
              ? syncError
              : 'We could not find an active client profile associated with your login credentials.'}
          </p>
          <div className="pt-2 space-y-2">
            {syncError && (
              <button
                type="button"
                onClick={() => {
                  setIsLoading(true);
                  dataService.retrySync().finally(() => setRetryToken((t) => t + 1));
                }}
                className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold transition-colors cursor-pointer shadow-xs"
              >
                Retry Connection
              </button>
            )}
            <a
              href="/intake"
              onClick={(e) => {
                e.preventDefault();
                window.location.href = '/intake';
              }}
              className={`w-full py-2.5 rounded-xl text-sm font-bold transition-colors cursor-pointer shadow-xs block text-center ${
                syncError
                  ? 'border border-gray-200 hover:bg-gray-50 text-gray-700'
                  : 'bg-red-600 hover:bg-red-700 text-white'
              }`}
            >
              Complete Client Registration
            </a>
            <button
              onClick={onLogout}
              className="w-full py-2.5 rounded-xl border border-gray-200 hover:bg-gray-50 text-gray-700 text-sm font-bold transition-colors cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const submissions = dataService.getSubmissionsByClientId(client.id);
  const completedFormIds = new Set(
    submissions.map((s) => s.formId).concat(submissions.map((s) => s.stageId))
  );

  const accessMode = dataService.getAssessmentAccessMode();
  const isTestingMode = accessMode === 'testing';

  // Determine current active/ready assessment form
  const activeFormId = client.nextAssessmentId === 'form-initial' ? 'form-recovery-1' : (client.nextAssessmentId || 'form-recovery-1');
  const activeForm = forms.find((f) => f.id === activeFormId) || forms.find((f) => f.id === 'form-recovery-1') || forms[0];

  // Clinical assessment stages only (Registration/Biodata is already displayed above as completed)
  const assessmentStages = workflows.filter((stage) => {
    if (stage.isActive === false || stage.isLegacy === true) return false;
    const sName = (stage.stageName || '').toLowerCase().trim();
    const sId = (stage.id || '').toLowerCase().trim();
    const fId = (stage.formId || '').toLowerCase().trim();
    if (
      sId === 'stage-initial' ||
      sId === 'stage-followup-1' ||
      sId === 'stage-followup-2' ||
      sId === 'stage-recovery' ||
      sId === 'stage-final' ||
      sName === 'initial assessment' ||
      sName === 'follow-up assessment 1' ||
      sName === 'follow-up assessment 2' ||
      sName === 'recovery progress assessment' ||
      sName === 'final assessment' ||
      sName === 'client registration / biodata' ||
      sName === 'registration & biodata' ||
      sName === 'client registration' ||
      sName === 'registration' ||
      sName === 'biodata' ||
      sId === 'stage-registration' ||
      sId === 'stage-biodata' ||
      fId === 'biodata' ||
      fId === 'form-biodata' ||
      fId === 'form-registration'
    ) {
      return false;
    }
    return true;
  });

  // Check whether next assessment is currently due
  // In Testing Mode: waiting intervals are temporarily bypassed!
  const isAssessmentDue =
    client.status !== 'Completed' &&
    client.status !== 'Closed' &&
    activeFormId &&
    (isTestingMode || !client.nextAssessmentDueDate || new Date(client.nextAssessmentDueDate).getTime() <= Date.now());

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 flex flex-col justify-between font-sans">
      {/* Client Header */}
      <header className="border-b border-gray-200 bg-white sticky top-0 z-20 px-4 py-3 shadow-xs">
        <div className="max-w-4xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-600 text-white flex items-center justify-center font-black text-lg shadow-sm">
              GP
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-black text-gray-950 tracking-tight">
                  GAMBLE<span className="text-red-600">PAUSE</span>
                </span>
                <span className="text-[10px] font-bold uppercase tracking-wider bg-red-50 text-red-700 px-2 py-0.5 rounded border border-red-200">
                  Client Portal
                </span>
              </div>
              <div className="text-[11px] text-gray-500 font-mono">Client ID: {client.id}</div>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="hidden sm:block text-right">
              <div className="text-xs font-bold text-gray-900">
                {client.preferredName || client.firstName} {client.lastName}
              </div>
              <div className="text-[10px] text-red-600 font-bold">Active Participant</div>
            </div>

            <button
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 text-xs font-bold transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Client Content */}
      <main className="flex-1 max-w-4xl mx-auto w-full px-4 py-8 space-y-8">
        {/* Testing Mode Persistent Alert Banner */}
        {isTestingMode && (
          <div className="bg-amber-100 border border-amber-300 p-4 rounded-2xl flex items-start gap-3 text-amber-950 text-xs shadow-xs animate-fade-in">
            <FlaskConical className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-extrabold uppercase text-[11px] tracking-wide text-amber-900">
                TESTING MODE ACTIVE — Assessment waiting periods are temporarily bypassed.
              </p>
              <p className="mt-0.5 text-amber-900/90 leading-relaxed">
                Super Admin has enabled temporary open access for application testing. You may open and submit all active assessments in your journey without waiting for future unlock dates. All submitted responses and evaluations are recorded in the live database.
              </p>
            </div>
          </div>
        )}

        {/* Welcome Greeting Banner */}
        <div className="p-6 sm:p-8 rounded-3xl bg-white border border-gray-200 shadow-sm relative overflow-hidden">
          <div className="relative z-10 space-y-3">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-50 border border-red-200 text-red-700 text-[11px] font-bold">
              <Sparkles className="w-3.5 h-3.5 text-red-600" />
              <span>Personalized Recovery Space</span>
            </div>
            <h1 className="text-2xl sm:text-4xl font-black text-gray-950 tracking-tight">
              Hello, {client.preferredName || client.firstName} 👋
            </h1>
            <p className="text-sm sm:text-base text-gray-600 max-w-xl font-normal leading-relaxed">
              Welcome to your GamblePause Journey. Track your step-by-step progress, access your scheduled clinical assessments, and stay connected with your counsellor.
            </p>

            {/* Next Assessment Action Callout */}
            {client.status === 'Completed' ? (
              <div className="pt-4 flex items-center gap-2 text-emerald-700 font-bold text-sm bg-emerald-50 border border-emerald-200 p-3.5 rounded-xl">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>You have successfully completed all stages in your GamblePause recovery pipeline!</span>
              </div>
            ) : isAssessmentDue ? (
              <div className="pt-4 flex flex-col sm:flex-row items-start sm:items-center gap-4 bg-red-50/70 p-4 rounded-2xl border border-red-200">
                <button
                  onClick={() => onStartAssessment(activeFormId)}
                  className="px-6 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm shadow-md shadow-red-600/20 flex items-center gap-2 transition-transform hover:scale-[1.01] active:scale-[0.99] cursor-pointer"
                >
                  <span>Continue Assessment</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <div className="text-xs text-red-900 font-medium">
                  Current check-in: <strong className="text-gray-950 font-bold">{activeForm?.name || client.nextAssessmentName}</strong> is ready.
                </div>
              </div>
            ) : (
              <div className="pt-4 flex items-center gap-2 text-xs text-gray-600 bg-gray-50 p-3.5 rounded-xl border border-gray-200">
                <Clock className="w-4 h-4 text-red-600 shrink-0" />
                <span>
                  Next check-in (<strong>{client.nextAssessmentName}</strong>) is scheduled for{' '}
                  <strong className="text-gray-950">
                    {client.nextAssessmentDueDate
                      ? new Date(client.nextAssessmentDueDate).toLocaleDateString('en-GB', {
                          day: 'numeric',
                          month: 'long',
                          year: 'numeric',
                        })
                      : 'Upcoming'}
                  </strong>
                  . We will notify you when it opens.
                </span>
              </div>
            )}
          </div>
        </div>

        {/* The Recovery Roadmap / Journey Sequence */}
        <section className="space-y-4">
          <div>
            <h2 className="text-xl font-black text-gray-950 tracking-tight">Your GamblePause Journey</h2>
            <p className="text-xs text-gray-500 font-medium">
              Each stage provides structured self-reflection and therapeutic milestones.
            </p>
          </div>

          <div className="space-y-3">
            {/* 1. Registration */}
            <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-xs flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-sm font-bold text-gray-950">Registration & Biodata</div>
                  <div className="text-xs text-gray-500">
                    Completed on{' '}
                    {new Date(client.registrationDate).toLocaleDateString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </div>
                </div>
              </div>
              <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
                Completed
              </span>
            </div>

            {/* Assessment Stages */}
            {assessmentStages.map((stage, idx) => {
              const formDef =
                forms.find((f) => f.id === stage.formId) ||
                (stage.id === 'stage-assessment-1' || stage.id === 'stage-initial' || stage.formId === 'form-recovery-1'
                  ? forms.find((f) => f.id === 'form-recovery-1')
                  : undefined);
              const isCompleted =
                (formDef ? completedFormIds.has(formDef.id) : false) ||
                completedFormIds.has(stage.id) ||
                (stage.formId === 'form-recovery-1' && (completedFormIds.has('form-initial') || completedFormIds.has('stage-initial'))) ||
                ((client.totalAssessmentsCompleted || 0) > idx);
              const isCurrent =
                !isCompleted && (
                  client.nextAssessmentId === stage.formId ||
                  client.currentStageId === stage.id ||
                  ((stage.id === 'stage-assessment-1' || stage.id === 'stage-initial') &&
                    !client.lastAssessmentDate &&
                    (!client.nextAssessmentId || client.nextAssessmentId === 'form-initial' || client.nextAssessmentId === 'form-recovery-1'))
                );
              const isAccessible = !isCompleted && (isTestingMode || (isCurrent && isAssessmentDue));
              const isLocked = !isCompleted && !isAccessible;

              return (
                <div
                  key={stage.id}
                  className={`p-4 rounded-2xl border transition-all ${
                    isCurrent
                      ? 'bg-red-50/40 border-red-300 shadow-xs'
                      : isCompleted
                      ? 'bg-white border-gray-200'
                      : isAccessible
                      ? 'bg-amber-50/30 border-amber-200'
                      : 'bg-gray-50/70 border-gray-200 opacity-70'
                  } flex items-center justify-between`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-xs font-bold ${
                        isCompleted
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : isAccessible
                          ? 'bg-red-600 text-white'
                          : 'bg-gray-200 text-gray-500'
                      }`}
                    >
                      {isCompleted ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <span>{idx + 1}</span>
                      )}
                    </div>
                    <div>
                      <div className={`text-sm font-bold ${isAccessible ? 'text-gray-950' : 'text-gray-800'}`}>
                        {stage.stageName}
                      </div>
                      <div className="text-xs text-gray-500">
                        {isCompleted
                          ? 'Responses securely recorded'
                          : isTestingMode
                          ? 'Available for immediate testing'
                          : isCurrent
                          ? isAssessmentDue
                            ? 'Ready for completion'
                            : `Scheduled for ${
                                client.nextAssessmentDueDate
                                  ? new Date(client.nextAssessmentDueDate).toLocaleDateString('en-GB', {
                                      day: 'numeric',
                                      month: 'short',
                                    })
                                  : 'Upcoming'
                              }`
                          : stage.delayDaysFromPrevious === 0
                          ? 'Ready immediately upon reaching stage'
                          : `Unlocks after ${stage.delayDaysFromPrevious} days interval`}
                      </div>
                    </div>
                  </div>

                  <div>
                    {isCompleted ? (
                      <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
                        ✓ Completed
                      </span>
                    ) : isAccessible ? (
                      <button
                        onClick={() =>
                          onStartAssessment(
                            stage.formId === 'form-initial' ? 'form-recovery-1' : (stage.formId || activeFormId || 'form-recovery-1')
                          )
                        }
                        className="px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs transition-colors cursor-pointer shadow-xs flex items-center gap-1.5"
                      >
                        <span>Start Assessment</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    ) : isCurrent ? (
                      <span className="text-[11px] font-bold text-amber-800 bg-amber-50 px-2.5 py-1 rounded-full border border-amber-200 flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        <span>Scheduled</span>
                      </span>
                    ) : (
                      <span className="text-[11px] font-medium text-gray-400 flex items-center gap-1">
                        <Lock className="w-3 h-3" />
                        <span>Locked</span>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Assigned Counsellor Support Card */}
        {(() => {
          const contact = dataService.getAssignedCounsellorContact(client);
          const hasAssignedCounsellor = Boolean(client.assignedCounsellorId && (contact?.name || client.assignedCounsellorName));
          const counsellorDisplayName = hasAssignedCounsellor
            ? (contact?.name || client.assignedCounsellorName || 'Assigned Clinical Counsellor')
            : 'Awaiting Counsellor Assignment';
          const counsellorPhone = hasAssignedCounsellor ? (contact?.phone || client.assignedCounsellorPhone) : undefined;
          const counsellorWhatsApp = hasAssignedCounsellor
            ? (contact?.whatsappNumber || client.assignedCounsellorWhatsApp || counsellorPhone)
            : undefined;

          const cleanPhoneForTel = counsellorPhone ? counsellorPhone.replace(/[^0-9+]/g, '') : '';
          const cleanWhatsAppDigits = counsellorWhatsApp ? counsellorWhatsApp.replace(/[^0-9]/g, '') : '';
          const whatsappUrl = cleanWhatsAppDigits
            ? `https://wa.me/${cleanWhatsAppDigits}?text=${encodeURIComponent(`Hello ${counsellorDisplayName}, I am registered client ${client.id} (${client.firstName} ${client.lastName}) reaching out from the GamblePause Client Portal regarding my recovery program.`)}`
            : null;

          return (
            <section className="p-5 rounded-2xl bg-white border border-gray-200 shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 rounded-xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center shrink-0">
                  <User className="w-6 h-6" />
                </div>
                <div>
                  <div className="text-xs text-gray-500 font-semibold uppercase tracking-wider">
                    Assigned Clinical Counsellor
                  </div>
                  <div className="text-base font-black text-gray-950 mt-0.5">
                    {counsellorDisplayName}
                  </div>
                  <div className="text-xs text-gray-600 mt-0.5 flex flex-wrap items-center gap-2">
                    {!hasAssignedCounsellor ? (
                      <span>
                        A Super Admin has been notified to assign an active counsellor to your profile. You can continue your assessments safely.
                      </span>
                    ) : counsellorPhone ? (
                      <span className="font-bold text-gray-900 flex items-center gap-1">
                        <PhoneCall className="w-3.5 h-3.5 text-red-600" />
                        <span>Direct line: <strong className="font-mono text-gray-950">{counsellorPhone}</strong></span>
                      </span>
                    ) : (
                      <span>Your counsellor reviews your assessment reflections confidentially.</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
                {counsellorPhone && (
                  <a
                    href={`tel:${cleanPhoneForTel}`}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-all shadow-xs shrink-0 cursor-pointer"
                    title={`Call counsellor ${counsellorDisplayName} directly`}
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>Call Counsellor</span>
                  </a>
                )}

                {whatsappUrl && (
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold border border-emerald-200 transition-colors shrink-0 cursor-pointer"
                    title={`Chat on WhatsApp with counsellor ${counsellorDisplayName}`}
                  >
                    <span>WhatsApp</span>
                  </a>
                )}

                <a
                  href="tel:0800426253"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 text-gray-700 text-xs font-bold border border-gray-200 transition-colors shrink-0 cursor-pointer"
                  title="24/7 GamblePause Toll-free Crisis Helpline"
                >
                  <PhoneCall className="w-3.5 h-3.5 text-red-600" />
                  <span>Helpline: 0800-426-253</span>
                </a>
              </div>
            </section>
          );
        })()}
      </main>

      {/* Official Footer with GamblePause Digital Team signature */}
      <footer className="border-t border-gray-200 bg-white px-4 py-4 text-xs text-gray-500 text-center shadow-xs">
        <div className="max-w-4xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-gray-600">
            <Shield className="w-4 h-4 text-red-600" />
            <span>Confidential clinical record for {client.firstName} {client.lastName}. NDPR Protected.</span>
          </div>
          <div className="text-gray-500 font-semibold">
            Developed & Maintained by <span className="text-red-600 font-bold">GamblePause Digital Team</span>
          </div>
        </div>
      </footer>
    </div>
  );
};
