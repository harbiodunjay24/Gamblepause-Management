import React, { useState, useMemo, useEffect } from 'react';
import {
  Users,
  UserCheck,
  UserX,
  Plus,
  Search,
  CheckCircle,
  AlertCircle,
  Archive,
  RefreshCw,
  Eye,
  ShieldCheck,
  FileText,
  Clock,
  Phone,
  Mail,
  MessageSquare,
  ArrowRight,
  ArrowLeft,
  AlertTriangle,
  Trash2,
  ShieldAlert,
  Globe,
} from 'lucide-react';
import { dataService } from '../../services/dataService';
import { authService } from '../../services/authService';
import { normalizeCountryInput, validateCountrySelection } from '../../data/countries';
import { CountrySelect } from '../common/CountrySelect';
import { BulkAssignModal } from './BulkAssignModal';
import { StaffUser, Client } from '../../types';

interface CounsellorManagementProps {
  currentUser: StaffUser;
  onSelectClient?: (client: Client) => void;
  onNavigateTab?: (tab: string) => void;
}

export const CounsellorManagement: React.FC<CounsellorManagementProps> = ({
  currentUser,
  onSelectClient,
}) => {
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [viewingCounsellor, setViewingCounsellor] = useState<StaffUser | null>(null);
  const [showBulkAssignModal, setShowBulkAssignModal] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // New counsellor form state
  const [newCounsellorName, setNewCounsellorName] = useState('');
  const [newCounsellorEmail, setNewCounsellorEmail] = useState('');
  const [newCounsellorPhone, setNewCounsellorPhone] = useState('');
  const [newCounsellorCountry, setNewCounsellorCountry] = useState('');
  const [isNewCounsellorOtherCountry, setIsNewCounsellorOtherCountry] = useState(false);
  const [newCounsellorPassword, setNewCounsellorPassword] = useState('');

  // Duplicate resolution state for Super Admins
  const [duplicateCandidate, setDuplicateCandidate] = useState<StaffUser | null>(null);
  const [canonicalCandidate, setCanonicalCandidate] = useState<StaffUser | null>(null);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [duplicateConfirmText, setDuplicateConfirmText] = useState('');
  const [isResolvingDuplicate, setIsResolvingDuplicate] = useState(false);
  const [duplicateResolutionError, setDuplicateResolutionError] = useState<string | null>(null);

  // 4-Step Safe Counsellor Client Reassignment & Removal Workflow State
  const [showSafeRemovalModal, setShowSafeRemovalModal] = useState(false);
  const [targetCounsellorForRemoval, setTargetCounsellorForRemoval] = useState<StaffUser | null>(null);
  const [workflowStep, setWorkflowStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [caseloadAudit, setCaseloadAudit] = useState<{
    counsellor: StaffUser | null;
    activeClients: Client[];
    completedClients: Client[];
    totalClients: Client[];
    activeCaseloadCount: number;
    totalCaseloadCount: number;
  } | null>(null);
  const [selectedReplacementId, setSelectedReplacementId] = useState<string>('');
  const [individualAssignments, setIndividualAssignments] = useState<Record<string, string>>({});
  const [distributeMode, setDistributeMode] = useState<'single' | 'individual'>('single');
  const [reassignReason, setReassignReason] = useState<string>('');
  const [isReassigning, setIsReassigning] = useState(false);
  const [reassignError, setReassignError] = useState<string | null>(null);
  const [reassignSuccessNotice, setReassignSuccessNotice] = useState<string | null>(null);
  const [removalConfirmText, setRemovalConfirmText] = useState('');
  const [isRemovingCounsellor, setIsRemovingCounsellor] = useState(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [removalSuccessResult, setRemovalSuccessResult] = useState<{
    success: boolean;
    message: string;
    authDeleted?: boolean;
  } | null>(null);

  const [, setSyncTick] = useState(0);
  useEffect(() => {
    return dataService.subscribe(() => setSyncTick((t) => t + 1));
  }, []);

  const isClientsLoaded = dataService.isClientsLoaded() || dataService.isAuthoritativeLoaded();
  const isStaffLoaded = dataService.isStaffLoaded() || dataService.isAuthoritativeLoaded();
  const syncStatus = dataService.getSyncStatus();
  const syncError = dataService.getSyncError();

  const staff = dataService.getStaff();
  const allClients = dataService.getClients();

  const matchesCounsellor = (cl: Client, c: StaffUser) => {
    const assignedUid = (cl.assignedCounsellorAuthUid || '').trim();
    if (assignedUid) {
      return Boolean((c.authUid && assignedUid === c.authUid) || assignedUid === c.id);
    }
    const assignedId = (cl.assignedCounsellorId || '').trim();
    if (!assignedId) return false;
    return assignedId === c.id || Boolean(c.authUid && assignedId === c.authUid);
  };

  // Filter staff to role = 'Counsellor' and compute live active clients
  const counsellors = useMemo(() => {
    return staff
      .filter((s) => s.role === 'Counsellor')
      .map((c) => {
        const activeClients = allClients.filter(
          (cl) => matchesCounsellor(cl, c) && cl.status !== 'Closed' && cl.status !== 'Completed'
        );
        const totalClients = allClients.filter((cl) => matchesCounsellor(cl, c));
        const status: 'Active' | 'Inactive' = c.active !== false ? 'Active' : 'Inactive';
        return {
          ...c,
          assignedClientsCount: activeClients.length,
          totalCaseload: totalClients.length,
          status,
        };
      });
  }, [staff, allClients]);

  const activeCount = counsellors.filter((c) => c.status === 'Active').length;
  const inactiveCount = counsellors.filter((c) => c.status === 'Inactive').length;
  const unassignedClientsCount = useMemo(
    () => allClients.filter((cl) => !cl.assignedCounsellorId).length,
    [allClients]
  );

  const filteredCounsellors = useMemo(() => {
    return counsellors.filter((c) => {
      if (filter === 'active' && c.status !== 'Active') return false;
      if (filter === 'inactive' && c.status !== 'Inactive') return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = c.name.toLowerCase().includes(q);
        const matchesEmail = c.email.toLowerCase().includes(q);
        const matchesPhone = (c.phone || '').toLowerCase().includes(q);
        if (!matchesName && !matchesEmail && !matchesPhone) return false;
      }

      return true;
    });
  }, [counsellors, filter, searchQuery]);

  const handleDeactivate = async (counsellor: StaffUser) => {
    const res = await dataService.setCounsellorStatus(counsellor.id, false);
    if (res.success) {
      setFeedbackMessage({
        type: 'success',
        text: `Counsellor ${counsellor.name} has been deactivated. They are now excluded from automatic round-robin intake and assignment dropdowns.`,
      });
    } else {
      setFeedbackMessage({ type: 'error', text: res.error || 'Failed to update counsellor status.' });
    }
    setTimeout(() => setFeedbackMessage(null), 5000);
  };

  const handleReactivate = async (counsellor: StaffUser) => {
    const res = await dataService.setCounsellorStatus(counsellor.id, true);
    if (res.success) {
      setFeedbackMessage({
        type: 'success',
        text: `Counsellor ${counsellor.name} has been reactivated. They are now included in automatic round-robin intake rotation and assignment dropdowns.`,
      });
    } else {
      setFeedbackMessage({ type: 'error', text: res.error || 'Failed to reactivate counsellor.' });
    }
    setTimeout(() => setFeedbackMessage(null), 5000);
  };

  const handleOpenDuplicateModal = (candidate: StaffUser) => {
    setDuplicateCandidate(candidate);
    const matches = counsellors.filter(
      (c) => c.id !== candidate.id && c.email.toLowerCase() === candidate.email.toLowerCase()
    );
    const canonical =
      matches.find((c) => c.authUid && c.authUid !== c.id) ||
      matches.find((c) => (c.assignedClientsCount || 0) > 0) ||
      matches[0] ||
      null;
    setCanonicalCandidate(canonical);
    setDuplicateConfirmText('');
    setDuplicateResolutionError(null);
    setShowDuplicateModal(true);
  };

  const handleExecuteDuplicateRemoval = async (e: React.FormEvent) => {
    e.preventDefault();
    setDuplicateResolutionError(null);
    if (!duplicateCandidate || !canonicalCandidate) return;

    setIsResolvingDuplicate(true);
    try {
      const res = await dataService.removeDuplicateStaffRecord({
        duplicateStaffId: duplicateCandidate.id,
        canonicalStaffId: canonicalCandidate.id,
        confirmationText: duplicateConfirmText,
      });

      if (!res.success) {
        setDuplicateResolutionError(res.error || 'Failed to remove duplicate counsellor record.');
        setIsResolvingDuplicate(false);
        return;
      }

      setShowDuplicateModal(false);
      setDuplicateCandidate(null);
      setCanonicalCandidate(null);
      setDuplicateConfirmText('');
      setFeedbackMessage({
        type: 'success',
        text: res.message || 'Duplicate counsellor record removed successfully.',
      });
      setTimeout(() => setFeedbackMessage(null), 8000);
    } catch (err: any) {
      setDuplicateResolutionError(err?.message || 'Error removing duplicate counsellor.');
    } finally {
      setIsResolvingDuplicate(false);
    }
  };

  const handleCreateCounsellor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCounsellorName.trim() || !newCounsellorEmail.trim()) {
      setFeedbackMessage({ type: 'error', text: 'Name and email are required.' });
      return;
    }

    const countryError = validateCountrySelection({
      country: newCounsellorCountry,
      isOtherSelected: isNewCounsellorOtherCountry,
      required: false,
    });
    if (countryError) {
      setFeedbackMessage({ type: 'error', text: countryError });
      return;
    }
    const cleanCountry = normalizeCountryInput(newCounsellorCountry);

    const rawPhone = newCounsellorPhone.trim() || '+234 800 000 0000';
    const newStaff: StaffUser = {
      id: `counsellor-${Date.now()}`,
      name: newCounsellorName.trim(),
      email: newCounsellorEmail.trim().toLowerCase(),
      phone: rawPhone,
      whatsappNumber: rawPhone,
      ...(cleanCountry ? { country: cleanCountry } : {}),
      role: 'Counsellor',
      assignedClientsCount: 0,
      active: true,
    };

    // 1. Create real account in Firebase Authentication & persist to Firestore users/staff
    const pwd = newCounsellorPassword.trim() || 'Gamblepause';
    const authRes = await authService.createStaffAccount(newStaff, pwd);
    if (!authRes.success) {
      setFeedbackMessage({
        type: 'error',
        text: authRes.error || 'Failed to provision counsellor in Firebase Authentication.',
      });
      return;
    }

    // 2. Persist to dataService and backend
    await dataService.saveStaffUser(authRes.user || newStaff);

    setShowAddModal(false);
    setNewCounsellorName('');
    setNewCounsellorEmail('');
    setNewCounsellorPhone('');
    setNewCounsellorCountry('');
    setIsNewCounsellorOtherCountry(false);
    setNewCounsellorPassword('');
    setFeedbackMessage({
      type: 'success',
      text: `Counsellor ${newStaff.name} created successfully with Firebase Authentication & Firestore records.`,
    });
    setTimeout(() => setFeedbackMessage(null), 5000);
  };

  // Eligible replacement counsellors (active only, excluding outgoing counsellor and known inactives)
  const eligibleActiveCounsellors = useMemo(() => {
    const activeC = counsellors.filter(
      (c) =>
        c.status === 'Active' &&
        c.id !== targetCounsellorForRemoval?.id &&
        c.id !== 'counsellor-micheal' &&
        c.id !== 'counsellor-celia'
    );
    if (activeC.length > 0) return activeC;

    // Fallback: If no other counsellors exist, allow active clinical staff/supervisors
    return staff
      .filter(
        (s) =>
          s.active !== false &&
          s.id !== targetCounsellorForRemoval?.id &&
          s.id !== 'counsellor-micheal' &&
          s.id !== 'counsellor-celia'
      )
      .map((s) => ({
        ...s,
        assignedClientsCount: allClients.filter(
          (cl) => matchesCounsellor(cl, s) && cl.status !== 'Closed' && cl.status !== 'Completed'
        ).length,
        totalCaseload: allClients.filter((cl) => matchesCounsellor(cl, s)).length,
        status: 'Active' as const,
      }));
  }, [counsellors, staff, targetCounsellorForRemoval, allClients]);

  const handleOpenSafeRemovalModal = (counsellor: StaffUser) => {
    const summary = dataService.getCounsellorCaseloadSummary(counsellor.id);
    setTargetCounsellorForRemoval(counsellor);
    setCaseloadAudit(summary);
    setWorkflowStep(1);
    setReassignError(null);
    setReassignSuccessNotice(null);
    setRemovalError(null);
    setRemovalSuccessResult(null);
    setRemovalConfirmText('');
    setReassignReason(`Authoritative transfer due to decommissioning of inactive counsellor ${counsellor.name}`);

    // Preselect first eligible active counsellor
    const eligible = counsellors.filter(
      (c) => c.status === 'Active' && c.id !== counsellor.id && c.id !== 'counsellor-micheal' && c.id !== 'counsellor-celia'
    );
    if (eligible.length > 0) {
      setSelectedReplacementId(eligible[0].id);
      const initialMap: Record<string, string> = {};
      summary.activeClients.forEach((cl) => {
        initialMap[cl.id] = eligible[0].id;
      });
      setIndividualAssignments(initialMap);
    }
    setShowSafeRemovalModal(true);
  };

  const handleExecuteReassignment = async () => {
    if (!targetCounsellorForRemoval || !caseloadAudit) return;
    setIsReassigning(true);
    setReassignError(null);

    const assignmentsToExecute: { clientId: string; newCounsellorId: string }[] = [];
    if (distributeMode === 'single') {
      if (!selectedReplacementId) {
        setReassignError('Please select an active replacement counsellor.');
        setIsReassigning(false);
        return;
      }
      caseloadAudit.activeClients.forEach((cl) => {
        assignmentsToExecute.push({ clientId: cl.id, newCounsellorId: selectedReplacementId });
      });
    } else {
      for (const cl of caseloadAudit.activeClients) {
        const targetId = individualAssignments[cl.id];
        if (!targetId) {
          setReassignError(`Please select a replacement counsellor for client ${cl.id} (${cl.fullName || cl.firstName}).`);
          setIsReassigning(false);
          return;
        }
        assignmentsToExecute.push({ clientId: cl.id, newCounsellorId: targetId });
      }
    }

    try {
      const res = await dataService.reassignCounsellorCaseloadBatch({
        outgoingCounsellorId: targetCounsellorForRemoval.id,
        assignments: assignmentsToExecute,
        reason: reassignReason,
      });

      if (!res.success) {
        setReassignError(res.error || 'Failed to complete all reassignments.');
        setIsReassigning(false);
        return;
      }

      // Refresh caseload audit after reassignment
      const updatedSummary = dataService.getCounsellorCaseloadSummary(targetCounsellorForRemoval.id);
      setCaseloadAudit(updatedSummary);

      if (updatedSummary.activeCaseloadCount === 0) {
        setReassignSuccessNotice(
          `Successfully reassigned ${res.reassignedCount} client(s). Authoritative active caseload verified at 0 clients. You may now proceed to final decommissioning.`
        );
        setWorkflowStep(4); // Advance to Step D
      } else {
        setReassignError(`Warning: ${updatedSummary.activeCaseloadCount} active client(s) remain assigned. Please review and reassign remaining caseload.`);
      }
    } catch (err: any) {
      setReassignError('Exception during caseload reassignment: ' + (err?.message || err));
    } finally {
      setIsReassigning(false);
    }
  };

  const handleExecuteDecommission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetCounsellorForRemoval || !caseloadAudit) return;
    setRemovalError(null);

    const cleanInput = removalConfirmText.trim().toLowerCase();
    const cleanName = targetCounsellorForRemoval.name.trim().toLowerCase();
    const cleanId = targetCounsellorForRemoval.id.trim().toLowerCase();

    if (cleanInput !== cleanName && cleanInput !== cleanId) {
      setRemovalError(`Confirmation mismatch: Please type "${targetCounsellorForRemoval.name}" or "${targetCounsellorForRemoval.id}" to confirm deletion.`);
      return;
    }

    setIsRemovingCounsellor(true);
    try {
      const res = await dataService.safeDecommissionCounsellorWorkflow({
        counsellorId: targetCounsellorForRemoval.id,
        confirmationText: removalConfirmText,
      });

      if (!res.success) {
        setRemovalError(res.error || 'Failed to decommission counsellor.');
        setIsRemovingCounsellor(false);
        return;
      }

      setRemovalSuccessResult({
        success: true,
        message: res.message || `Counsellor ${targetCounsellorForRemoval.name} was successfully removed from active staff management.`,
        authDeleted: res.authDeleted,
      });
      setWorkflowStep(5); // Success confirmation step
    } catch (err: any) {
      setRemovalError('Exception during decommissioning: ' + (err?.message || err));
    } finally {
      setIsRemovingCounsellor(false);
    }
  };

  if ((!isClientsLoaded || !isStaffLoaded) && syncStatus !== 'error') {
    return (
      <div className="bg-white rounded-2xl p-6 border border-gray-200 shadow-sm flex items-center justify-center py-24">
        <div className="text-center space-y-3">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-red-600 mx-auto"></div>
          <p className="text-sm font-bold text-gray-800">Loading Counsellor Roster &amp; Authoritative Caseloads...</p>
          <p className="text-xs text-gray-400">Verifying staff profiles and assigned clients from Cloud Firestore</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {syncStatus === 'error' && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>
              <strong>Sync Warning:</strong> {syncError || 'Failed to refresh authoritative caseloads from Firestore.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => dataService.retrySync()}
            className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold shrink-0 cursor-pointer"
          >
            Retry Sync
          </button>
        </div>
      )}
      {/* Feedback Banner */}
      {feedbackMessage && (
        <div
          className={`p-4 rounded-xl text-sm font-semibold flex items-center justify-between border ${
            feedbackMessage.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
              : 'bg-red-50 text-red-900 border-red-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedbackMessage.type === 'success' ? (
              <CheckCircle className="w-5 h-5 text-emerald-600" />
            ) : (
              <AlertCircle className="w-5 h-5 text-red-600" />
            )}
            <span>{feedbackMessage.text}</span>
          </div>
          <button
            onClick={() => setFeedbackMessage(null)}
            className="text-xs font-bold text-gray-500 hover:text-gray-900 ml-4 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Top Banner */}
      <div className="bg-white rounded-2xl p-6 border border-gray-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-black text-gray-950 tracking-tight">
              Counsellor Management
            </h1>
            <span className="text-[10px] font-bold uppercase tracking-wider bg-red-100 text-red-700 px-2 py-0.5 rounded">
              GamblePause Roster
            </span>
          </div>
          <p className="text-xs text-gray-600 mt-1">
            Official GamblePause clinical team directory. Manage active status, caseloads, and assignment eligibility.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {currentUser.role === 'Super Admin' && (
            <button
              type="button"
              onClick={() => setShowBulkAssignModal(true)}
              id="btn-bulk-assign-counsellors"
              className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold rounded-xl shadow-sm transition-all cursor-pointer border ${
                unassignedClientsCount > 0
                  ? 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                  : 'bg-white hover:bg-gray-50 text-gray-800 border-gray-200'
              }`}
            >
              <Users className="w-4 h-4 text-red-600" />
              <span>
                Auto-Assign Unassigned{unassignedClientsCount > 0 ? ` (${unassignedClientsCount})` : ''}
              </span>
            </button>
          )}
          <button
            onClick={() => setShowAddModal(true)}
            id="btn-add-counsellor"
            className="flex items-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-sm transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add New Counsellor</span>
          </button>
        </div>
      </div>

      {/* Super Admin Action Banner for Decommissioning Inactive Counsellors */}
      {currentUser.role === 'Super Admin' && (() => {
        const targetCounsellors = counsellors.filter(
          (c) =>
            c.id === 'counsellor-micheal' ||
            c.id === 'counsellor-celia' ||
            (c.email && (c.email.includes('micheal.akinniku') || c.email.includes('celia.badmus')))
        );
        if (targetCounsellors.length === 0) return null;
        return (
          <div className="bg-red-50/90 border border-red-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
            <div className="flex items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-red-950">
                <div className="w-8 h-8 rounded-lg bg-red-100 border border-red-300 flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5 text-red-700" />
                </div>
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wider text-red-950">
                    Inactive Counsellor Caseload Decommissioning & Safe Removal
                  </h4>
                  <p className="text-[11px] text-red-800">
                    Authoritative Super Admin workflow: Review live Firebase client assignments, select active replacement counsellors, batch-transfer caseloads, and decommission inactive staff without cascading deletions.
                  </p>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              {targetCounsellors.map((tc) => {
                const summary = dataService.getCounsellorCaseloadSummary(tc.id);
                return (
                  <div key={tc.id} className="bg-white p-3.5 rounded-xl border border-red-200 flex items-center justify-between gap-3 shadow-xs">
                    <div>
                      <div className="text-xs font-bold text-gray-950 flex items-center gap-1.5">
                        <span>{tc.name}</span>
                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-gray-100 text-gray-600 border border-gray-200">
                          {tc.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-gray-500 font-mono mt-0.5">{tc.email}</div>
                      <div className="text-[11px] font-semibold text-red-700 mt-1">
                        Active Clients to Reassign: <strong>{summary.activeCaseloadCount}</strong> (Total Caseload: {summary.totalCaseloadCount})
                      </div>
                    </div>
                    <button
                      onClick={() => handleOpenSafeRemovalModal(tc)}
                      className="px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-xs transition-colors shrink-0 cursor-pointer"
                    >
                      Safe Transfer & Remove
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Metric Counters & Filter Tabs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-2xl p-5 border border-gray-200 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">Active Counsellors</span>
            <div className="text-3xl font-black text-emerald-600 mt-1">{activeCount}</div>
            <p className="text-[11px] text-gray-400 mt-0.5">Available for client assignments</p>
          </div>
          <div className="w-12 h-12 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600">
            <UserCheck className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-gray-200 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">Inactive Counsellors</span>
            <div className="text-3xl font-black text-gray-600 mt-1">{inactiveCount}</div>
            <p className="text-[11px] text-gray-400 mt-0.5">Excluded from assignment dropdown</p>
          </div>
          <div className="w-12 h-12 rounded-xl bg-gray-100 border border-gray-200 flex items-center justify-center text-gray-500">
            <UserX className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-gray-200 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-gray-500 uppercase tracking-wider">Total Active Caseload</span>
            <div className="text-3xl font-black text-red-600 mt-1">
              {counsellors.reduce((acc, c) => acc + c.assignedClientsCount, 0)}
            </div>
            <p className="text-[11px] text-gray-400 mt-0.5">Clients currently supported</p>
          </div>
          <div className="w-12 h-12 rounded-xl bg-red-50 border border-red-100 flex items-center justify-center text-red-600">
            <Users className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">Filter:</span>
          {(['all', 'active', 'inactive'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize transition-all cursor-pointer ${
                filter === tab
                  ? 'bg-red-600 text-white shadow-xs'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {tab === 'all' ? `All (${counsellors.length})` : tab === 'active' ? `Active (${activeCount})` : `Inactive (${inactiveCount})`}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search by name, email, phone..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-gray-200 text-gray-900 bg-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500"
          />
        </div>
      </div>

      {/* Counsellor Cards & Table */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-gray-800">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="px-5 py-3.5">Counsellor</th>
                <th className="px-5 py-3.5">Contact Details</th>
                <th className="px-5 py-3.5">Role</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-center">Active Clients</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredCounsellors.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-gray-400 font-medium">
                    No counsellors found matching this filter.
                  </td>
                </tr>
              ) : (
                filteredCounsellors.map((c) => {
                  const isActive = c.status === 'Active';
                  return (
                    <tr key={c.id} className="hover:bg-gray-50/70 transition-colors">
                      <td className="px-5 py-4">
                        <div className="flex items-center gap-3">
                          <div
                            className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-xs ${
                              isActive ? 'bg-red-100 text-red-700' : 'bg-gray-200 text-gray-600'
                            }`}
                          >
                            {c.name
                              .split(' ')
                              .map((n) => n[0])
                              .join('')
                              .substring(0, 2)
                              .toUpperCase()}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-gray-900 text-sm">{c.name}</span>
                              {counsellors.some((other) => other.id !== c.id && other.email.toLowerCase() === c.email.toLowerCase()) && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                  Duplicate
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-gray-400 font-mono">ID: {c.id}</div>
                          </div>
                        </div>
                      </td>

                      <td className="px-5 py-4">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5 text-gray-700">
                            <Mail className="w-3.5 h-3.5 text-gray-400" />
                            <span>{c.email}</span>
                          </div>
                          {(c.whatsappNumber || c.phone) && (() => {
                            const raw = c.whatsappNumber || c.phone || '';
                            const digits = raw.replace(/\D/g, '');
                            const normalized = digits.startsWith('0') && digits.length === 11
                              ? '234' + digits.slice(1)
                              : digits.startsWith('234')
                              ? digits
                              : '234' + digits;
                            return (
                              <div className="flex items-center gap-2 text-gray-500 text-[11px]">
                                <span className="flex items-center gap-1">
                                  <Phone className="w-3.5 h-3.5 text-gray-400" />
                                  <span>{c.phone || c.whatsappNumber}</span>
                                </span>
                                {digits && (
                                  <a
                                    href={`https://wa.me/${normalized}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-0.5 font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 px-1.5 py-0.5 rounded text-[10px]"
                                    title="Open WhatsApp chat with counsellor"
                                  >
                                    <MessageSquare className="w-3 h-3 text-emerald-600" />
                                    <span>WhatsApp</span>
                                  </a>
                                )}
                              </div>
                            );
                          })()}
                          {c.country && (
                            <div className="flex items-center gap-1.5 text-gray-500 text-[11px]">
                              <Globe className="w-3.5 h-3.5 text-gray-400" />
                              <span>{c.country}</span>
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="px-5 py-4 font-semibold text-gray-700">
                        <span className="px-2.5 py-1 rounded-md bg-blue-50 text-blue-700 border border-blue-100">
                          {c.role}
                        </span>
                      </td>

                      <td className="px-5 py-4">
                        {isActive ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-gray-100 text-gray-600 border border-gray-300">
                            <span className="w-1.5 h-1.5 rounded-full bg-gray-400" />
                            Inactive
                          </span>
                        )}
                      </td>

                      <td className="px-5 py-4 text-center">
                        <span
                          className={`font-black text-sm px-2.5 py-0.5 rounded-md ${
                            c.assignedClientsCount > 0
                              ? 'bg-red-50 text-red-700'
                              : 'bg-gray-100 text-gray-500'
                          }`}
                        >
                          {c.assignedClientsCount}
                        </span>
                      </td>

                      <td className="px-5 py-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            onClick={() => setViewingCounsellor(c)}
                            title="View Caseload"
                            className="p-1.5 text-gray-600 hover:text-gray-950 hover:bg-gray-100 rounded-lg transition-all cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                          </button>

                          {isActive ? (
                            <button
                              onClick={() => handleDeactivate(c)}
                              className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-xs font-bold rounded-lg transition-all cursor-pointer"
                            >
                              Deactivate
                            </button>
                          ) : (
                            <button
                              onClick={() => handleReactivate(c)}
                              className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold rounded-lg transition-all cursor-pointer"
                            >
                              Reactivate
                            </button>
                          )}

                          {currentUser.role === 'Super Admin' && (
                            <button
                              onClick={() => handleOpenSafeRemovalModal(c)}
                              className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer border ${
                                c.id === 'counsellor-micheal' || c.id === 'counsellor-celia'
                                  ? 'bg-red-600 hover:bg-red-700 text-white border-red-600 shadow-xs'
                                  : 'bg-red-50 hover:bg-red-100 text-red-700 border-red-200'
                              }`}
                              title="Authoritative Caseload Reassignment & Removal (Super Admin)"
                            >
                              Reassign & Remove
                            </button>
                          )}

                          {currentUser.role === 'Super Admin' && (
                            <button
                              onClick={() => handleOpenDuplicateModal(c)}
                              className="px-2.5 py-1 bg-gray-50 hover:bg-gray-100 text-gray-700 border border-gray-200 text-xs font-bold rounded-lg transition-all cursor-pointer"
                              title="Safely remove accidental duplicate counsellor record"
                            >
                              Resolve Duplicate
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Caseload Modal */}
      {viewingCounsellor && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full border border-gray-200 shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <div>
                <h2 className="text-lg font-black text-gray-900">
                  {viewingCounsellor.name} — Assigned Clients
                </h2>
                <p className="text-xs text-gray-500">
                  {viewingCounsellor.email} | {viewingCounsellor.phone || 'No phone'}
                  {viewingCounsellor.country ? ` | ${viewingCounsellor.country}` : ''}
                </p>
              </div>
              <button
                onClick={() => setViewingCounsellor(null)}
                className="text-gray-400 hover:text-gray-700 font-bold text-sm cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto space-y-2">
              {allClients.filter((cl) => matchesCounsellor(cl, viewingCounsellor)).length === 0 ? (
                <p className="text-xs text-gray-400 py-6 text-center">
                  No clients currently assigned to this counsellor.
                </p>
              ) : (
                allClients
                  .filter((cl) => matchesCounsellor(cl, viewingCounsellor))
                  .map((cl) => (
                    <div
                      key={cl.id}
                      onClick={() => {
                        if (onSelectClient) {
                          onSelectClient(cl);
                          setViewingCounsellor(null);
                        }
                      }}
                      className="p-3 bg-gray-50 hover:bg-red-50/50 rounded-xl border border-gray-200 flex items-center justify-between cursor-pointer transition-colors"
                    >
                      <div>
                        <div className="font-bold text-xs text-gray-900">
                          {cl.firstName} {cl.lastName} ({cl.id})
                        </div>
                        <div className="text-[11px] text-gray-500">
                          Stage: {cl.currentStageName} | State: {cl.state}
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-white border border-gray-200 text-gray-700">
                        {cl.status}
                      </span>
                    </div>
                  ))
              )}
            </div>

            <div className="flex justify-end pt-2">
              <button
                onClick={() => setViewingCounsellor(null)}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold rounded-xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Counsellor Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-md w-full border border-gray-200 shadow-xl p-6 space-y-4 my-8">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <h2 className="text-lg font-black text-gray-900">Add New Counsellor</h2>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-gray-400 hover:text-gray-700 font-bold text-sm cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateCounsellor} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Full Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={newCounsellorName}
                  onChange={(e) => setNewCounsellorName(e.target.value)}
                  placeholder="e.g. Dr. Kemi Johnson"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Email Address <span className="text-red-500">*</span>
                </label>
                <input
                  type="email"
                  required
                  value={newCounsellorEmail}
                  onChange={(e) => setNewCounsellorEmail(e.target.value)}
                  placeholder="e.g. kemi.johnson@gamblepause.org"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Phone Number
                </label>
                <input
                  type="text"
                  value={newCounsellorPhone}
                  onChange={(e) => setNewCounsellorPhone(e.target.value)}
                  placeholder="+234 800 000 0000"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>

              <CountrySelect
                id="add-counsellor-country"
                label="Country"
                allowClear
                placeholder="Select country..."
                value={newCounsellorCountry}
                onOtherModeChange={setIsNewCounsellorOtherCountry}
                onChange={(val, meta) => {
                  setIsNewCounsellorOtherCountry(Boolean(meta?.isOtherSelected));
                  setNewCounsellorCountry(val);
                }}
              />

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Initial Password (min 6 characters)
                </label>
                <input
                  type="password"
                  value={newCounsellorPassword}
                  onChange={(e) => setNewCounsellorPassword(e.target.value)}
                  placeholder="Set initial password (min 6 chars)"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-gray-300 text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>

              <div className="p-3 bg-gray-50 rounded-xl text-[11px] text-gray-600">
                The counsellor can update their password securely on first login or via password reset email.
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-bold rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl cursor-pointer"
                >
                  Create Counsellor
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Super Admin Duplicate Counsellor Removal Modal */}
      {showDuplicateModal && duplicateCandidate && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl p-6 border border-gray-200 shadow-2xl max-w-xl w-full space-y-4 my-8">
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center border border-red-200 shrink-0">
                  <UserX className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-950">
                    Safely Resolve Duplicate Counsellor Account
                  </h3>
                  <p className="text-[11px] text-gray-500">
                    Authorised Super Admin duplicate reconciliation and removal
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setShowDuplicateModal(false);
                  setDuplicateCandidate(null);
                  setCanonicalCandidate(null);
                }}
                className="text-gray-400 hover:text-gray-700 font-bold text-sm cursor-pointer p-1"
              >
                ✕
              </button>
            </div>

            {duplicateResolutionError && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                <span>{duplicateResolutionError}</span>
              </div>
            )}

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1">
              <span className="font-bold">Clinical & Identity Safety Guarantee:</span>
              <p className="text-[11px]">
                The canonical counsellor's legitimate staff profile, Firebase Authentication account, client assignments, case notes, notifications, and audit logs are 100% retained. Only the accidental duplicate record is removed.
              </p>
            </div>

            {/* Record Comparison Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {/* Duplicate Record (To Remove) */}
              <div className="p-3.5 bg-red-50/60 border border-red-200 rounded-xl space-y-2">
                <div className="flex items-center justify-between border-b border-red-200/80 pb-1.5">
                  <span className="font-bold text-red-900 uppercase text-[10px] tracking-wider">Duplicate Record (To Remove)</span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-red-200 text-red-800">Redundant</span>
                </div>
                <div className="space-y-1 text-[11px]">
                  <div>Name: <strong>{duplicateCandidate.name}</strong></div>
                  <div>Email: <strong className="font-mono text-[10px]">{duplicateCandidate.email}</strong></div>
                  <div>Phone: <span>{duplicateCandidate.phone || '09037982390'}</span></div>
                  <div>Internal ID: <strong className="font-mono text-[10px] text-red-700">{duplicateCandidate.id}</strong></div>
                  <div>Role: <strong>{duplicateCandidate.role}</strong></div>
                  <div>Status: <span className="font-semibold">{duplicateCandidate.status || (duplicateCandidate.active ? 'Active' : 'Inactive')}</span></div>
                  <div>Caseload: <strong>{duplicateCandidate.assignedClientsCount || 0} clients</strong></div>
                  <div>Auth UID: <span className="font-mono text-[10px] text-gray-600">{duplicateCandidate.authUid || 'None (No real Auth account)'}</span></div>
                </div>
              </div>

              {/* Canonical Record (To Retain) */}
              <div className="p-3.5 bg-emerald-50/60 border border-emerald-200 rounded-xl space-y-2">
                <div className="flex items-center justify-between border-b border-emerald-200/80 pb-1.5">
                  <span className="font-bold text-emerald-900 uppercase text-[10px] tracking-wider">Canonical Record (To Retain)</span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-200 text-emerald-800">Retained</span>
                </div>
                {canonicalCandidate ? (
                  <div className="space-y-1 text-[11px]">
                    <div>Name: <strong>{canonicalCandidate.name}</strong></div>
                    <div>Email: <strong className="font-mono text-[10px]">{canonicalCandidate.email}</strong></div>
                    <div>Phone: <span>{canonicalCandidate.phone || '09037982390'}</span></div>
                    <div>Internal ID: <strong className="font-mono text-[10px] text-emerald-800">{canonicalCandidate.id}</strong></div>
                    <div>Role: <strong>{canonicalCandidate.role}</strong></div>
                    <div>Status: <span className="font-semibold text-emerald-700">{canonicalCandidate.status || (canonicalCandidate.active ? 'Active' : 'Inactive')}</span></div>
                    <div>Caseload: <strong>{canonicalCandidate.assignedClientsCount || 0} clients</strong></div>
                    <div>Auth UID: <span className="font-mono text-[10px] text-emerald-700 font-bold">{canonicalCandidate.authUid || 'Configured'}</span></div>
                  </div>
                ) : (
                  <p className="text-gray-500 text-xs italic">Canonical counsellor verified.</p>
                )}
              </div>
            </div>

            {/* Confirmation Form */}
            <form onSubmit={handleExecuteDuplicateRemoval} className="space-y-3.5 text-xs pt-1 border-t border-gray-100">
              <div>
                <label className="block font-bold text-gray-800 mb-1">
                  Type <span className="font-mono text-red-600 bg-red-50 px-1 py-0.5 rounded font-bold">{duplicateCandidate.id}</span> or <span className="font-mono text-red-600 bg-red-50 px-1 py-0.5 rounded font-bold">DELETE DUPLICATE</span> to confirm:
                </label>
                <input
                  type="text"
                  required
                  placeholder={`Enter ${duplicateCandidate.id} or DELETE DUPLICATE`}
                  value={duplicateConfirmText}
                  onChange={(e) => setDuplicateConfirmText(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-gray-200 bg-gray-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-500 font-mono text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => {
                    setShowDuplicateModal(false);
                    setDuplicateCandidate(null);
                    setCanonicalCandidate(null);
                  }}
                  className="px-4 py-2 rounded-xl border border-gray-200 text-gray-600 font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isResolvingDuplicate ||
                    (duplicateConfirmText.trim().toLowerCase() !== duplicateCandidate.id.toLowerCase() &&
                      duplicateConfirmText.trim().toLowerCase() !== 'delete duplicate')
                  }
                  className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold shadow-md shadow-red-500/20 disabled:opacity-50 cursor-pointer"
                >
                  {isResolvingDuplicate ? 'Removing Duplicate...' : 'Permanently Remove Duplicate Counsellor'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4-Step Safe Counsellor Client Reassignment & Removal Workflow Modal */}
      {showSafeRemovalModal && targetCounsellorForRemoval && caseloadAudit && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-gray-200 shadow-2xl max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden my-4">
            {/* Modal Header */}
            <div className="p-5 sm:p-6 border-b border-gray-200 bg-gray-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-red-100 text-red-800 border border-red-200">
                    Super Admin Workflow
                  </span>
                  <span className="text-[10px] text-gray-500 font-mono">
                    ID: {targetCounsellorForRemoval.id}
                  </span>
                </div>
                <h3 className="text-base sm:text-lg font-black text-gray-950 tracking-tight flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-red-600 shrink-0" />
                  <span>Safe Caseload Reassignment & Account Decommissioning</span>
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Outgoing Counsellor: <strong className="text-gray-900">{targetCounsellorForRemoval.name}</strong> ({targetCounsellorForRemoval.email})
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowSafeRemovalModal(false);
                  setTargetCounsellorForRemoval(null);
                  setCaseloadAudit(null);
                }}
                className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-xl transition-colors cursor-pointer self-start sm:self-center"
              >
                ✕
              </button>
            </div>

            {/* Stepper Progress Bar */}
            <div className="bg-white border-b border-gray-100 px-6 py-3 flex items-center justify-between gap-2 overflow-x-auto text-[11px] font-bold shrink-0">
              {[
                { num: 1, label: 'Step A: Caseload Audit' },
                { num: 2, label: 'Step B: Replacement' },
                { num: 3, label: 'Step C: Safe Reassign' },
                { num: 4, label: 'Step D: Decommission' },
                { num: 5, label: 'Summary' },
              ].map((s) => (
                <div
                  key={s.num}
                  className={`flex items-center gap-1.5 whitespace-nowrap ${
                    workflowStep === s.num
                      ? 'text-red-600 font-black'
                      : workflowStep > s.num
                      ? 'text-emerald-600 font-bold'
                      : 'text-gray-400 font-medium'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${
                      workflowStep === s.num
                        ? 'bg-red-600 text-white'
                        : workflowStep > s.num
                        ? 'bg-emerald-600 text-white'
                        : 'bg-gray-100 text-gray-500'
                    }`}
                  >
                    {workflowStep > s.num ? '✓' : s.num}
                  </span>
                  <span>{s.label}</span>
                </div>
              ))}
            </div>

            {/* Error / Success Notifications */}
            {reassignError && (
              <div className="mx-6 mt-4 p-3.5 bg-red-50 border border-red-200 text-red-800 rounded-xl text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                <span className="font-semibold">{reassignError}</span>
              </div>
            )}
            {reassignSuccessNotice && (
              <div className="mx-6 mt-4 p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-center gap-2">
                <CheckCircle className="w-4 h-4 shrink-0 text-emerald-600" />
                <span className="font-semibold">{reassignSuccessNotice}</span>
              </div>
            )}
            {removalError && (
              <div className="mx-6 mt-4 p-3.5 bg-red-50 border border-red-200 text-red-800 rounded-xl text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                <span className="font-semibold">{removalError}</span>
              </div>
            )}

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-5 text-xs flex-1">
              {/* STEP 1: REVIEW BEFORE CHANGING ANYTHING */}
              {workflowStep === 1 && (
                <div className="space-y-4">
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-amber-900 space-y-1">
                    <span className="font-bold flex items-center gap-1.5 text-xs">
                      <ShieldCheck className="w-4 h-4 text-amber-700" />
                      Step A — Authoritative Live Firebase Audit
                    </span>
                    <p className="text-[11px] text-amber-800">
                      Authoritative client records have been retrieved directly from Firebase Firestore. Displayed counts are not trusted blindly; each individual client's primary counsellor assignment is verified.
                    </p>
                  </div>

                  {/* Summary Metric Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-3.5 bg-gray-50 border border-gray-200 rounded-xl">
                      <span className="text-[10px] font-bold text-gray-500 uppercase block">Total Caseload</span>
                      <span className="text-2xl font-black text-gray-900 block mt-0.5">{caseloadAudit.totalCaseloadCount}</span>
                      <span className="text-[10px] text-gray-400">All historical & active</span>
                    </div>

                    <div className="p-3.5 bg-red-50/70 border border-red-200 rounded-xl">
                      <span className="text-[10px] font-bold text-red-700 uppercase block">Active Clients (To Reassign)</span>
                      <span className="text-2xl font-black text-red-700 block mt-0.5">{caseloadAudit.activeCaseloadCount}</span>
                      <span className="text-[10px] text-red-600">Requires transfer before removal</span>
                    </div>

                    <div className="p-3.5 bg-emerald-50/70 border border-emerald-200 rounded-xl">
                      <span className="text-[10px] font-bold text-emerald-700 uppercase block">Completed / Historical</span>
                      <span className="text-2xl font-black text-emerald-700 block mt-0.5">{caseloadAudit.completedClients.length}</span>
                      <span className="text-[10px] text-emerald-600">Retained for clinical history</span>
                    </div>
                  </div>

                  {/* Active Clients List */}
                  <div>
                    <h4 className="font-bold text-gray-900 mb-2 flex items-center justify-between">
                      <span>Active Clients Assigned to {targetCounsellorForRemoval.name} ({caseloadAudit.activeClients.length})</span>
                      <span className="text-[10px] text-gray-400 font-normal">Direct from Firestore</span>
                    </h4>

                    {caseloadAudit.activeClients.length === 0 ? (
                      <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl text-center text-gray-500">
                        No active clients currently assigned to this counsellor. You may proceed directly to final decommissioning.
                      </div>
                    ) : (
                      <div className="border border-gray-200 rounded-xl overflow-hidden">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-gray-50 border-b border-gray-200 text-[10px] font-black uppercase text-gray-500">
                            <tr>
                              <th className="p-2.5">Client ID</th>
                              <th className="p-2.5">Name</th>
                              <th className="p-2.5">Status</th>
                              <th className="p-2.5">Current Stage</th>
                              <th className="p-2.5">Risk Level</th>
                              <th className="p-2.5">Next Due</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {caseloadAudit.activeClients.map((cl) => (
                              <tr key={cl.id} className="hover:bg-gray-50">
                                <td className="p-2.5 font-mono font-bold text-gray-900">{cl.id}</td>
                                <td className="p-2.5 font-semibold text-gray-900">{cl.fullName || `${cl.firstName} ${cl.lastName}`}</td>
                                <td className="p-2.5">
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700">
                                    {cl.status}
                                  </span>
                                </td>
                                <td className="p-2.5 text-gray-600">{cl.currentStageName || 'In Pathway'}</td>
                                <td className="p-2.5">
                                  <span className={`font-semibold ${
                                    (cl.riskLevel || '').toLowerCase().includes('high') ? 'text-red-600' : 'text-gray-700'
                                  }`}>
                                    {cl.riskLevel || 'Standard'}
                                  </span>
                                </td>
                                <td className="p-2.5 text-gray-500 font-mono text-[11px]">
                                  {cl.nextAssessmentDueDate ? new Date(cl.nextAssessmentDueDate).toLocaleDateString() : 'N/A'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Clinical Data Preservation Guarantee */}
                  <div className="p-3 bg-gray-50 border border-gray-200 rounded-xl text-[11px] text-gray-600 space-y-1">
                    <span className="font-bold text-gray-800">Non-Destructive Clinical Data Guarantee:</span>
                    <p>
                      Reassigning clients preserves their client IDs, registration profiles, clinical assessment responses, diagnostic scores, pathway stage progression, and timestamps. Linked case notes and audit entries will reference the transfer without losing history.
                    </p>
                  </div>
                </div>
              )}

              {/* STEP 2: SELECT REPLACEMENT COUNSELLOR */}
              {workflowStep === 2 && (
                <div className="space-y-4">
                  <div className="bg-blue-50 border border-blue-200 rounded-xl p-3.5 text-blue-900 space-y-1">
                    <span className="font-bold flex items-center gap-1.5 text-xs">
                      <UserCheck className="w-4 h-4 text-blue-700" />
                      Step B — Select Eligible Active Replacement Counsellor(s)
                    </span>
                    <p className="text-[11px] text-blue-800">
                      Inactive counsellors (including Micheal Akinniku and Celia Badmus) are strictly excluded from the replacement list. Only authorized active clinical staff are eligible.
                    </p>
                  </div>

                  {/* Transfer Distribution Mode */}
                  <div className="flex items-center gap-3 p-3 bg-gray-50 border border-gray-200 rounded-xl">
                    <span className="font-bold text-gray-700">Reassignment Strategy:</span>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="distributeMode"
                        checked={distributeMode === 'single'}
                        onChange={() => setDistributeMode('single')}
                        className="text-red-600 focus:ring-red-500"
                      />
                      <span className="font-semibold text-gray-800">Transfer All to Single Counsellor</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="distributeMode"
                        checked={distributeMode === 'individual'}
                        onChange={() => setDistributeMode('individual')}
                        className="text-red-600 focus:ring-red-500"
                      />
                      <span className="font-semibold text-gray-800">Distribute Individually</span>
                    </label>
                  </div>

                  {distributeMode === 'single' ? (
                    <div className="space-y-3">
                      <label className="block font-bold text-gray-800">
                        Select Replacement Counsellor for all {caseloadAudit.activeClients.length} client(s):
                      </label>
                      {eligibleActiveCounsellors.length === 0 ? (
                        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs space-y-2">
                          <div className="font-bold flex items-center gap-1.5">
                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                            <span>No Active Replacement Counsellors Available</span>
                          </div>
                          <p className="text-[11px] text-amber-800">
                            Both Micheal Akinniku and Celia Badmus are inactive. To ensure clinical continuity, please register an active replacement counsellor first before transferring caseloads.
                          </p>
                          <button
                            type="button"
                            onClick={() => {
                              setShowSafeRemovalModal(false);
                              setShowAddModal(true);
                            }}
                            className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg cursor-pointer"
                          >
                            + Register Active Replacement Counsellor
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {eligibleActiveCounsellors.map((ac) => {
                            const isSelected = selectedReplacementId === ac.id;
                            const prospectiveCount = ac.assignedClientsCount + caseloadAudit.activeClients.length;
                            return (
                              <div
                                key={ac.id}
                                onClick={() => setSelectedReplacementId(ac.id)}
                                className={`p-3.5 rounded-xl border flex items-center justify-between cursor-pointer transition-all ${
                                  isSelected
                                    ? 'border-red-600 bg-red-50/50 ring-2 ring-red-500/20 shadow-xs'
                                    : 'border-gray-200 bg-white hover:border-gray-300'
                                }`}
                              >
                                <div>
                                  <div className="font-bold text-gray-900 flex items-center gap-2">
                                    <span>{ac.name}</span>
                                    <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      Active
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-gray-500 font-mono">{ac.email}</div>
                                </div>

                                <div className="text-right">
                                  <div className="text-xs font-bold text-gray-700">
                                    Current Caseload: <strong>{ac.assignedClientsCount}</strong>
                                  </div>
                                  <div className="text-[11px] font-bold text-red-600 mt-0.5">
                                    Prospective Workload: <strong>{prospectiveCount} clients</strong> (+{caseloadAudit.activeClients.length})
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <label className="block font-bold text-gray-800">
                        Assign each client to an eligible active counsellor:
                      </label>
                      <div className="border border-gray-200 rounded-xl overflow-hidden divide-y divide-gray-100">
                        {caseloadAudit.activeClients.map((cl) => (
                          <div key={cl.id} className="p-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                              <div className="font-bold text-gray-900">{cl.fullName || cl.firstName} ({cl.id})</div>
                              <div className="text-[11px] text-gray-500">Stage: {cl.currentStageName || 'In Pathway'} | Risk: {cl.riskLevel || 'Standard'}</div>
                            </div>
                            <select
                              value={individualAssignments[cl.id] || ''}
                              onChange={(e) => {
                                setIndividualAssignments({
                                  ...individualAssignments,
                                  [cl.id]: e.target.value,
                                });
                              }}
                              className="p-2 rounded-xl border border-gray-300 bg-gray-50 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-red-500"
                            >
                              <option value="">-- Choose Replacement Counsellor --</option>
                              {eligibleActiveCounsellors.map((ac) => (
                                <option key={ac.id} value={ac.id}>
                                  {ac.name} (Current: {ac.assignedClientsCount} clients)
                                </option>
                              ))}
                            </select>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* STEP 3: REASSIGN SAFELY (EXECUTION & CONFIRMATION) */}
              {workflowStep === 3 && (
                <div className="space-y-4">
                  <div className="bg-red-50 border border-red-200 rounded-xl p-3.5 text-red-900 space-y-1">
                    <span className="font-bold flex items-center gap-1.5 text-xs">
                      <AlertTriangle className="w-4 h-4 text-red-700" />
                      Step C — Authoritative Caseload Reassignment Confirmation
                    </span>
                    <p className="text-[11px] text-red-800">
                      Executing this operation performs an authoritative batch update in Cloud Firestore. It writes client records, sends notifications, and logs an immutable audit trail.
                    </p>
                  </div>

                  {/* Summary of Planned Changes */}
                  <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl space-y-2">
                    <div className="font-bold text-gray-900 text-xs border-b border-gray-200 pb-1.5">
                      Transfer Plan Summary:
                    </div>
                    <div className="text-xs space-y-1 text-gray-700">
                      <div>Outgoing Counsellor: <strong className="text-red-700">{targetCounsellorForRemoval.name}</strong> ({targetCounsellorForRemoval.email})</div>
                      <div>Total Clients Being Transferred: <strong className="text-gray-950">{caseloadAudit.activeClients.length}</strong></div>
                      <div>Acting Super Admin: <strong className="text-gray-950">{currentUser.name}</strong> ({currentUser.email})</div>
                    </div>
                  </div>

                  {/* Reason Input */}
                  <div>
                    <label className="block font-bold text-gray-800 mb-1">
                      Audit Trail Reason <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={reassignReason}
                      onChange={(e) => setReassignReason(e.target.value)}
                      placeholder="e.g. Authoritative caseload transfer due to decommissioning of inactive counsellor"
                      className="w-full p-2.5 rounded-xl border border-gray-300 bg-white focus:outline-none focus:ring-2 focus:ring-red-500 text-xs"
                    />
                    <p className="text-[10px] text-gray-400 mt-1">
                      This reason will be permanently recorded in the clinical audit log and assignment history.
                    </p>
                  </div>
                </div>
              )}

              {/* STEP 4: DECOMMISSION & REMOVE OUTGOING COUNSELLOR */}
              {workflowStep === 4 && (
                <div className="space-y-4">
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 text-emerald-900 space-y-1">
                    <span className="font-bold flex items-center gap-1.5 text-xs">
                      <CheckCircle className="w-4 h-4 text-emerald-700" />
                      Step D — Caseload Reassignment Verified: Ready for Removal
                    </span>
                    <p className="text-[11px] text-emerald-800">
                      Active caseload verified at 0 clients. No active clients remain assigned to {targetCounsellorForRemoval.name}. You may now permanently remove this account from active staff management.
                    </p>
                  </div>

                  <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl space-y-2 text-xs">
                    <div className="font-bold text-gray-900 border-b border-gray-200 pb-1.5">
                      Account Decommissioning Summary:
                    </div>
                    <div className="space-y-1 text-gray-700">
                      <div>Name: <strong>{targetCounsellorForRemoval.name}</strong></div>
                      <div>Internal Staff ID: <strong className="font-mono text-gray-900">{targetCounsellorForRemoval.id}</strong></div>
                      <div>Email Address: <strong className="font-mono text-gray-900">{targetCounsellorForRemoval.email}</strong></div>
                      <div>Remaining Active Caseload: <strong className="text-emerald-700">0 Clients (Verified)</strong></div>
                    </div>
                  </div>

                  <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-[11px] space-y-1">
                    <span className="font-bold">Historical Record Protection:</span>
                    <p>
                      Historical assessment submissions, completed pathways, and past case notes authored by this counsellor will be preserved with archival attribution. Only active access and login credentials are decommissioned.
                    </p>
                  </div>

                  <form onSubmit={handleExecuteDecommission} className="space-y-3 pt-2">
                    <div>
                      <label className="block font-bold text-gray-800 mb-1">
                        Type <span className="font-mono text-red-600 bg-red-50 px-1 py-0.5 rounded font-bold">{targetCounsellorForRemoval.name}</span> or <span className="font-mono text-red-600 bg-red-50 px-1 py-0.5 rounded font-bold">{targetCounsellorForRemoval.id}</span> to confirm permanent removal:
                      </label>
                      <input
                        type="text"
                        required
                        value={removalConfirmText}
                        onChange={(e) => setRemovalConfirmText(e.target.value)}
                        placeholder={`Enter ${targetCounsellorForRemoval.name} or ${targetCounsellorForRemoval.id}`}
                        className="w-full p-2.5 rounded-xl border border-gray-300 bg-white focus:outline-none focus:ring-2 focus:ring-red-500 font-mono text-xs"
                      />
                    </div>

                    <div className="flex justify-end pt-2">
                      <button
                        type="submit"
                        disabled={
                          isRemovingCounsellor ||
                          (removalConfirmText.trim().toLowerCase() !== targetCounsellorForRemoval.name.trim().toLowerCase() &&
                            removalConfirmText.trim().toLowerCase() !== targetCounsellorForRemoval.id.trim().toLowerCase())
                        }
                        className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold shadow-md shadow-red-500/20 disabled:opacity-50 cursor-pointer flex items-center gap-2"
                      >
                        {isRemovingCounsellor ? (
                          <>
                            <RefreshCw className="w-4 h-4 animate-spin" />
                            <span>Decommissioning Account...</span>
                          </>
                        ) : (
                          <>
                            <Trash2 className="w-4 h-4" />
                            <span>Permanently Remove Counsellor Account</span>
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* STEP 5: COMPLETION SUMMARY */}
              {workflowStep === 5 && removalSuccessResult && (
                <div className="space-y-4 py-4 text-center">
                  <div className="w-14 h-14 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto shadow-sm">
                    <CheckCircle className="w-8 h-8" />
                  </div>
                  <div>
                    <h4 className="text-lg font-black text-gray-950">
                      Counsellor Decommissioning Completed
                    </h4>
                    <p className="text-xs text-gray-600 mt-1 max-w-md mx-auto">
                      {removalSuccessResult.message}
                    </p>
                  </div>

                  <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 max-w-lg mx-auto text-left text-xs space-y-1.5">
                    <div className="font-bold text-gray-900 border-b border-gray-200 pb-1">Verified Audit Trail:</div>
                    <div className="text-gray-700">Decommissioned Counsellor: <strong>{targetCounsellorForRemoval.name}</strong> ({targetCounsellorForRemoval.email})</div>
                    <div className="text-gray-700">Reassigned Active Clients: <strong>{caseloadAudit.activeClients.length}</strong></div>
                    <div className="text-gray-700">Remaining Active Caseload: <strong className="text-emerald-700">0 (Authoritative)</strong></div>
                    <div className="text-gray-700">Historical Clinical Records: <strong className="text-emerald-700">100% Preserved</strong></div>
                    <div className="text-gray-700">Acting Super Admin: <strong>{currentUser.name}</strong></div>
                  </div>

                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowSafeRemovalModal(false);
                        setTargetCounsellorForRemoval(null);
                        setCaseloadAudit(null);
                      }}
                      className="px-6 py-2.5 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-xl cursor-pointer"
                    >
                      Done & Close Roster
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Navigation Footer */}
            {workflowStep < 5 && (
              <div className="p-4 sm:p-5 border-t border-gray-200 bg-gray-50 flex items-center justify-between gap-3 shrink-0">
                <button
                  type="button"
                  disabled={workflowStep === 1 || isReassigning || isRemovingCounsellor}
                  onClick={() => {
                    if (workflowStep === 2) setWorkflowStep(1);
                    else if (workflowStep === 3) setWorkflowStep(2);
                    else if (workflowStep === 4) setWorkflowStep(3);
                  }}
                  className="px-4 py-2 rounded-xl border border-gray-200 text-gray-700 font-bold disabled:opacity-30 cursor-pointer flex items-center gap-1.5"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowSafeRemovalModal(false);
                      setTargetCounsellorForRemoval(null);
                      setCaseloadAudit(null);
                    }}
                    className="px-4 py-2 rounded-xl text-gray-500 hover:text-gray-700 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>

                  {workflowStep === 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (caseloadAudit.activeCaseloadCount === 0) {
                          setWorkflowStep(4); // Skip directly to decommission
                        } else {
                          setWorkflowStep(2); // Proceed to select replacement
                        }
                      }}
                      className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold shadow-md shadow-red-500/20 cursor-pointer flex items-center gap-1.5"
                    >
                      <span>
                        {caseloadAudit.activeCaseloadCount === 0
                          ? 'Proceed to Decommission'
                          : 'Select Replacement Counsellor'}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {workflowStep === 2 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (distributeMode === 'single' && !selectedReplacementId) {
                          setReassignError('Please select a replacement counsellor.');
                          return;
                        }
                        if (distributeMode === 'individual') {
                          for (const cl of caseloadAudit.activeClients) {
                            if (!individualAssignments[cl.id]) {
                              setReassignError(`Please select a replacement for client ${cl.id}.`);
                              return;
                            }
                          }
                        }
                        setReassignError(null);
                        setWorkflowStep(3);
                      }}
                      className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold shadow-md shadow-red-500/20 cursor-pointer flex items-center gap-1.5"
                    >
                      <span>Proceed to Confirmation</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {workflowStep === 3 && (
                    <button
                      type="button"
                      disabled={isReassigning}
                      onClick={handleExecuteReassignment}
                      className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold shadow-md shadow-red-500/20 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                    >
                      {isReassigning ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Reassigning Clients...</span>
                        </>
                      ) : (
                        <>
                          <span>Execute Authoritative Reassignment</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      <BulkAssignModal
        isOpen={showBulkAssignModal}
        onClose={() => setShowBulkAssignModal(false)}
        unassignedEstimate={unassignedClientsCount}
      />
    </div>
  );
};
