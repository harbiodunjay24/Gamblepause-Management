import React, { useState, useEffect, useMemo, useRef, Suspense, lazy } from 'react';
import { Header } from './components/common/Header';
import { PublicHome } from './components/public/PublicHome';
import { dataService } from './services/dataService';
import { authService, AuthUser, ProfileResolutionStatus } from './services/authService';
import { ErrorBoundary } from './components/common/ErrorBoundary';

const AdminLogin = lazy(() => import('./components/auth/AdminLogin').then((m) => ({ default: m.AdminLogin })));
const ClientLogin = lazy(() => import('./components/auth/ClientLogin').then((m) => ({ default: m.ClientLogin })));
const ClientPortal = lazy(() => import('./components/client/ClientPortal').then((m) => ({ default: m.ClientPortal })));
const CounsellorPortal = lazy(() => import('./components/counsellor/CounsellorPortal').then((m) => ({ default: m.CounsellorPortal })));
const TokenAssessmentRunner = lazy(() => import('./components/public/TokenAssessmentRunner').then((m) => ({ default: m.TokenAssessmentRunner })));
const ClientRegistration = lazy(() => import('./components/client/ClientRegistration').then((m) => ({ default: m.ClientRegistration })));
const ClientAssessment = lazy(() => import('./components/client/ClientAssessment').then((m) => ({ default: m.ClientAssessment })));
const AdminDashboard = lazy(() => import('./components/admin/AdminDashboard').then((m) => ({ default: m.AdminDashboard })));
const ClientList = lazy(() => import('./components/admin/ClientList').then((m) => ({ default: m.ClientList })));
const ClientProfile = lazy(() => import('./components/admin/ClientProfile').then((m) => ({ default: m.ClientProfile })));
const FormManagement = lazy(() => import('./components/admin/FormManagement').then((m) => ({ default: m.FormManagement })));
const WorkflowConfig = lazy(() => import('./components/admin/WorkflowConfig').then((m) => ({ default: m.WorkflowConfig })));
const NotificationCenter = lazy(() => import('./components/admin/NotificationCenter').then((m) => ({ default: m.NotificationCenter })));
const StaffAndRoles = lazy(() => import('./components/admin/StaffAndRoles').then((m) => ({ default: m.StaffAndRoles })));
const CounsellorManagement = lazy(() => import('./components/admin/CounsellorManagement').then((m) => ({ default: m.CounsellorManagement })));
const AnalyticsExport = lazy(() => import('./components/admin/AnalyticsExport').then((m) => ({ default: m.AnalyticsExport })));
const HistoricalClientMigration = lazy(() => import('./components/admin/HistoricalClientMigration').then((m) => ({ default: m.HistoricalClientMigration })));
const AnalystDashboard = lazy(() => import('./components/analyst/AnalystDashboard').then((m) => ({ default: m.AnalystDashboard })));
import { auth } from './lib/firebase';
import { Client, StaffUser, FormDefinition } from './types';
import { OfflineIndicator } from './components/pwa/OfflineIndicator';
import {
  Users,
  UserCheck,
  LayoutDashboard,
  FileSpreadsheet,
  GitBranch,
  Bell,
  ShieldCheck,
  Download,
  X,
  AlertCircle,
  ShieldAlert,
  ArrowLeft,
  Lock,
  Database,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';

type AppRoute =
  | 'home'
  | 'intake'
  | 'client-login'
  | 'client-portal'
  | 'token-assessment'
  | 'admin-login'
  | 'admin-portal'
  | 'counsellor-portal';

export default function App() {
  const [currentRoute, setCurrentRoute] = useState<AppRoute>('home');
  const [assessmentToken, setAssessmentToken] = useState<string | null>(null);

  // Authenticated user state
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => authService.getCurrentUser());
  const [authReady, setAuthReady] = useState<boolean>(() => authService.isAuthReady());
  const [profileStatus, setProfileStatus] = useState<ProfileResolutionStatus>(() => authService.getProfileStatus());
  const [isRetryingProfile, setIsRetryingProfile] = useState(false);
  const [, setRenderTrigger] = useState(0);

  // Admin section sub-tab
  const [adminTab, setAdminTab] = useState<string>('dashboard');
  const [clientListFilter, setClientListFilter] = useState<string>('all');
  const [selectedClientForProfile, setSelectedClientForProfile] = useState<Client | null>(null);
  const [previewForm, setPreviewForm] = useState<FormDefinition | null>(null);

  // Client assessment flow inside Client Portal
  const [activeClientAssessmentFormId, setActiveClientAssessmentFormId] = useState<string | null>(null);

  // Track App-owned overlays so background Firestore syncs do not re-render the entire App tree unnecessarily
  const needsAppRenderRef = useRef(false);
  needsAppRenderRef.current = Boolean(activeClientAssessmentFormId || previewForm);

  // Intake success result state
  const [intakeSuccessResult, setIntakeSuccessResult] = useState<{
    client: Client;
    startImmediate: boolean;
  } | null>(null);

  // Parse location and sync URL route
  const parseCurrentUrl = () => {
    const pathname = window.location.pathname;
    const search = window.location.search;
    const params = new URLSearchParams(search);

    const token = params.get('token') || params.get('clientKey');
    const routeParam = params.get('route') || params.get('view');

    // Token assessment link: /a/:token or ?token=... or ?clientKey=...
    if (pathname.startsWith('/a/')) {
      const extractedToken = pathname.replace('/a/', '').trim();
      if (extractedToken) {
        setAssessmentToken(extractedToken);
        setCurrentRoute('token-assessment');
        return;
      }
    }
    if (token) {
      setAssessmentToken(token);
      setCurrentRoute('token-assessment');
      return;
    }

    // Explicit path or query route matching
    if (pathname === '/intake' || routeParam === 'intake' || routeParam === 'client-register') {
      setCurrentRoute('intake');
      return;
    }
    if (pathname === '/client/login' || routeParam === 'client-login') {
      setCurrentRoute('client-login');
      return;
    }
    if (pathname === '/client' || routeParam === 'client') {
      const pStatus = authService.getProfileStatus();
      if (!authService.isAuthReady() || pStatus === 'loading' || pStatus === 'error') {
        setCurrentRoute('client-portal');
        return;
      }
      // Require client authentication
      if (authService.isClient()) {
        setCurrentRoute('client-portal');
      } else {
        setCurrentRoute('client-login');
      }
      return;
    }
    if (pathname === '/admin/login' || routeParam === 'admin-login') {
      setCurrentRoute('admin-login');
      return;
    }
    if (pathname === '/counsellor' || routeParam === 'counsellor') {
      const pStatus = authService.getProfileStatus();
      if (!authService.isAuthReady() || pStatus === 'loading' || pStatus === 'error') {
        setCurrentRoute('counsellor-portal');
        return;
      }
      const latestUser = authService.getCurrentUser();
      if (authService.isCounsellor() || authService.isSuperAdmin() || latestUser?.role === 'Super Admin' || latestUser?.role === 'Counsellor') {
        setCurrentRoute('counsellor-portal');
      } else {
        setCurrentRoute('admin-login');
      }
      return;
    }
    if (pathname.startsWith('/admin') || routeParam === 'admin') {
      const pStatus = authService.getProfileStatus();
      if (!authService.isAuthReady() || pStatus === 'loading' || pStatus === 'error') {
        setCurrentRoute('admin-portal');
        return;
      }
      const latestUser = authService.getCurrentUser();
      if (authService.isAuthenticated() && !authService.isClient()) {
        if (authService.isSuperAdmin() || latestUser?.role === 'Super Admin') {
          setCurrentRoute('admin-portal');
        } else if (authService.isCounsellor() || latestUser?.role === 'Counsellor') {
          setCurrentRoute('counsellor-portal');
        } else {
          setCurrentRoute('admin-portal');
        }
        const clientIdParam = params.get('client') || params.get('clientId');
        if (clientIdParam) {
          const cl = dataService.getClientById(clientIdParam);
          if (cl) {
            setSelectedClientForProfile(cl);
          }
        }
      } else {
        setCurrentRoute('admin-login');
      }
      return;
    }

    // Default: Public Home
    setCurrentRoute('home');
  };

  useEffect(() => {
    parseCurrentUrl();

    // Listen for browser forward/backward
    const handlePopState = () => {
      parseCurrentUrl();
    };
    window.addEventListener('popstate', handlePopState);

    // Subscribe to auth state updates
    const unsubAuth = authService.subscribe((user) => {
      setCurrentUser(user);
      setAuthReady(authService.isAuthReady());
      setProfileStatus(authService.getProfileStatus());
    });

    // Subscribe to dataService updates (scoped so background syncs do not trigger unnecessary full-App re-renders)
    const unsubData = dataService.subscribe(() => {
      if (needsAppRenderRef.current) {
        setRenderTrigger((v) => v + 1);
      }
      // Synchronize currently open client profile only when the client record actually changed
      setSelectedClientForProfile((prev) => {
        if (!prev) return null;
        const updated = dataService.getClientById(prev.id);
        return updated && updated !== prev ? updated : prev;
      });
    });

    return () => {
      window.removeEventListener('popstate', handlePopState);
      unsubAuth();
      unsubData();
    };
  }, []);

  // Re-evaluate protected routes once Firebase Auth initialization or profile resolution settles
  useEffect(() => {
    if (authReady) {
      parseCurrentUrl();
    }
  }, [authReady, profileStatus]);

  // Detect if an existing authenticated client visits /intake and route them to Client Portal
  useEffect(() => {
    if (currentRoute === 'intake') {
      const authUid = auth.currentUser?.uid || currentUser?.id;
      if (authUid) {
        dataService.getClientByAuthUid(authUid).then((existingClient) => {
          if (existingClient) {
            navigateTo('client-portal');
          }
        });
      }
    }
  }, [currentRoute, currentUser]);

  const navigateTo = (route: AppRoute, token?: string) => {
    let url = '/';
    if (route === 'home') url = '/';
    else if (route === 'intake') url = '/intake';
    else if (route === 'client-login') url = '/client/login';
    else if (route === 'client-portal') url = '/client';
    else if (route === 'admin-login') url = '/admin/login';
    else if (route === 'counsellor-portal') url = '/counsellor';
    else if (route === 'admin-portal') url = '/admin';
    else if (route === 'token-assessment' && token) url = `/a/${token}`;

    try {
      window.history.pushState({}, '', url);
    } catch {
      // In constrained iframes, ignore pushState errors
    }

    if (token) setAssessmentToken(token);
    setCurrentRoute(route);
  };

  const handleSelectClientForProfile = (client: Client | null) => {
    setSelectedClientForProfile(client);
    try {
      const url = new URL(window.location.href);
      if (client) {
        url.searchParams.set('client', client.id);
      } else {
        url.searchParams.delete('client');
      }
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore in constrained iframe environments
    }
  };

  const handleLogout = () => {
    dataService.clearFirestoreListeners();
    authService.logout();
    setCurrentUser(null);
    handleSelectClientForProfile(null);
    setActiveClientAssessmentFormId(null);
    navigateTo('home');
  };

  const handleIntakeComplete = (newClient: Client, startImmediate: boolean) => {
    setIntakeSuccessResult({ client: newClient, startImmediate });
    if (currentUser) {
      setCurrentUser({
        ...currentUser,
        clientId: newClient.id,
      });
    }
    if (startImmediate) {
      // Synchronize clientId onto authenticated Client session seamlessly
      authService.registerClientCredentials(newClient.id);
      navigateTo('client-portal');
      setActiveClientAssessmentFormId(newClient.nextAssessmentId || 'form-recovery-1');
    }
  };

  // Convert AuthUser to stable memoized StaffUser so child useMemo hooks do not invalidate on every render
  const staffUser: StaffUser = useMemo(
    () => ({
      id: currentUser?.id || '',
      name: currentUser?.name || '',
      email: currentUser?.email || '',
      role: (currentUser?.role as any) || 'Staff',
      assignedClientsCount: 0,
      active: true,
    }),
    [currentUser?.id, currentUser?.name, currentUser?.email, currentUser?.role]
  );

  const RouteLoadingFallback = () => (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
      <div className="bg-white rounded-2xl p-8 border border-gray-200 shadow-sm text-center space-y-3 max-w-sm w-full">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-red-600 mx-auto"></div>
        <p className="text-sm font-bold text-gray-800">Loading GamblePause Workspace...</p>
        <p className="text-xs text-gray-400">Preparing clinical portal modules</p>
      </div>
    </div>
  );

  // =========================================================================
  // RENDER ROUTE VIEWS
  // =========================================================================

  const handleRetryProfile = async () => {
    setIsRetryingProfile(true);
    try {
      await authService.retryProfileResolution();
    } finally {
      setIsRetryingProfile(false);
    }
  };

  const ProfileRecoveryFallback = () => (
    <div className="min-h-screen bg-gray-950 text-gray-100 flex flex-col items-center justify-center p-4">
      <div className="bg-gray-900 border border-gray-800 p-8 rounded-3xl max-w-md w-full text-center space-y-4 shadow-2xl">
        <div className="w-14 h-14 rounded-2xl bg-amber-950 text-amber-400 flex items-center justify-center mx-auto border border-amber-500/30">
          <AlertCircle className="w-7 h-7" />
        </div>
        <h1 className="text-xl font-bold text-white">Profile Verification Paused</h1>
        <p className="text-xs text-gray-300 leading-relaxed">
          {authService.getProfileError() || 'We could not temporarily verify your clinical role with Cloud Firestore. Your session and permissions have not been changed.'}
        </p>
        <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
          <button
            type="button"
            disabled={isRetryingProfile}
            onClick={handleRetryProfile}
            className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRetryingProfile ? 'animate-spin' : ''}`} />
            <span>{isRetryingProfile ? 'Verifying...' : 'Retry Verification'}</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="py-2.5 px-4 rounded-xl bg-gray-800 hover:bg-gray-700 text-gray-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );

  const renderCurrentView = () => {
    const isProtectedPortal = currentRoute === 'client-portal' || currentRoute === 'counsellor-portal' || currentRoute === 'admin-portal';
    if (isProtectedPortal && (!authReady || profileStatus === 'loading')) {
      return <RouteLoadingFallback />;
    }
    if (isProtectedPortal && profileStatus === 'error' && !currentUser) {
      return <ProfileRecoveryFallback />;
    }
    // 1. TOKEN ASSESSMENT RUNNER
    if (currentRoute === 'token-assessment' && assessmentToken) {
      return (
        <TokenAssessmentRunner
          token={assessmentToken}
          onExit={() => navigateTo('home')}
        />
      );
    }

  // 2. CLIENT LOGIN
  if (currentRoute === 'client-login') {
    return (
      <ClientLogin
        onLoginSuccess={(user) => {
          setCurrentUser(user);
          navigateTo('client-portal');
        }}
        onBackToHome={() => navigateTo('home')}
        onGoToIntake={() => navigateTo('intake')}
      />
    );
  }

  // 3. STAFF & ADMIN LOGIN
  if (currentRoute === 'admin-login') {
    return (
      <AdminLogin
        onLoginSuccess={(user) => {
          setCurrentUser(user);
          if (user.role === 'Counsellor') {
            navigateTo('counsellor-portal');
          } else {
            navigateTo('admin-portal');
          }
        }}
        onBackToHome={() => navigateTo('home')}
      />
    );
  }

  // 4. CLIENT PORTAL (Protected)
  if (currentRoute === 'client-portal') {
    // Route guard: Must be authenticated client
    if (!currentUser || currentUser.role !== 'Client') {
      return (
        <ClientLogin
          onLoginSuccess={(user) => {
            setCurrentUser(user);
            navigateTo('client-portal');
          }}
          onBackToHome={() => navigateTo('home')}
          onGoToIntake={() => navigateTo('intake')}
        />
      );
    }

    // If client clicked "Continue Assessment"
    if (activeClientAssessmentFormId) {
      const activeClient =
        (currentUser.clientId ? dataService.getClientById(currentUser.clientId) : undefined) ||
        dataService.getClients().find((c) => c.authUid === currentUser.id || (auth.currentUser?.uid && c.authUid === auth.currentUser.uid));
      if (activeClient) {
        return (
          <div className="min-h-screen bg-gray-950 text-gray-100">
            <ClientAssessment
              client={activeClient}
              formId={activeClientAssessmentFormId === 'form-initial' ? 'form-recovery-1' : activeClientAssessmentFormId}
              onCompleted={() => {
                setActiveClientAssessmentFormId(null);
              }}
              onExit={() => {
                setActiveClientAssessmentFormId(null);
              }}
            />
          </div>
        );
      }
    }

    return (
      <ErrorBoundary compact fallbackTitle="Client Portal Recovery">
        <ClientPortal
          user={currentUser}
          onStartAssessment={(formId) => setActiveClientAssessmentFormId(formId)}
          onLogout={handleLogout}
        />
      </ErrorBoundary>
    );
  }

  // 5. COUNSELLOR PORTAL (Protected)
  if (currentRoute === 'counsellor-portal') {
    // Route guard: Must be counsellor or super admin
    if (!currentUser || (currentUser.role !== 'Counsellor' && currentUser.role !== 'Super Admin')) {
      return (
        <div className="min-h-screen bg-gray-950 text-gray-100 flex flex-col items-center justify-center p-4">
          <div className="bg-gray-900 border border-gray-800 p-8 rounded-3xl max-w-md w-full text-center space-y-4 shadow-2xl">
            <div className="w-14 h-14 rounded-2xl bg-red-950 text-red-400 flex items-center justify-center mx-auto border border-red-500/30">
              <ShieldAlert className="w-7 h-7" />
            </div>
            <h1 className="text-xl font-bold text-white">ACCESS DENIED</h1>
            <p className="text-xs text-gray-400">
              Counsellor authentication required. You must sign in with an authorized GamblePause counsellor account.
            </p>
            <button
              onClick={() => navigateTo('admin-login')}
              className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold transition-colors"
            >
              Go to Staff Login
            </button>
          </div>
        </div>
      );
    }

    return (
      <ErrorBoundary compact fallbackTitle="Counsellor Portal Recovery">
        <CounsellorPortal
          user={currentUser}
          onLogout={handleLogout}
        />
      </ErrorBoundary>
    );
  }

  // 6. ADMIN PORTAL (Protected: Super Admin & Staff)
  if (currentRoute === 'admin-portal') {
    // Route guard: Must be authenticated and not a client
    if (!currentUser || currentUser.role === 'Client') {
      return (
        <div className="min-h-screen bg-gray-950 text-gray-100 flex flex-col items-center justify-center p-4">
          <div className="bg-gray-900 border border-gray-800 p-8 rounded-3xl max-w-md w-full text-center space-y-4 shadow-2xl">
            <div className="w-14 h-14 rounded-2xl bg-red-950 text-red-400 flex items-center justify-center mx-auto border border-red-500/30">
              <ShieldAlert className="w-7 h-7" />
            </div>
            <h1 className="text-xl font-bold text-white">ACCESS DENIED</h1>
            <p className="text-xs text-gray-400">
              Unauthenticated users are strictly forbidden from accessing the Admin Management Console.
            </p>
            <button
              onClick={() => navigateTo('admin-login')}
              className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold transition-colors"
            >
              Sign In to Admin Portal
            </button>
          </div>
        </div>
      );
    }

    // Counsellors who try to access /admin should be routed to their dedicated portal
    if (currentUser.role === 'Counsellor') {
      return (
        <ErrorBoundary compact fallbackTitle="Counsellor Portal Recovery">
          <CounsellorPortal user={currentUser} onLogout={handleLogout} />
        </ErrorBoundary>
      );
    }

    // Render Authorized Admin Console
    const isMigrationAuthorized =
      (currentUser?.email || '').toLowerCase().trim() === 'ayodejiharbiodun24@gmail.com' &&
      currentUser?.role === 'Super Admin';

    const isAnalyst = currentUser?.role === 'Analyst' || currentUser?.role === 'Analyst / Viewer';

    // Tabs authorized for the current user's role: Analysts have dedicated analytics workspace, reports, and read-only client directory
    const authorizedTabs = isAnalyst
      ? [
          { id: 'dashboard', label: 'Analyst Dashboard & Analytics', icon: LayoutDashboard },
          { id: 'reports', label: 'Advanced Reports & Export', icon: Download },
          { id: 'clients', label: 'Client Directory (Read-Only)', icon: Users },
        ]
      : [
          { id: 'dashboard', label: 'Dashboard & Metrics', icon: LayoutDashboard },
          { id: 'clients', label: 'Client Registry', icon: Users },
          { id: 'counsellors', label: 'Counsellors', icon: UserCheck },
          { id: 'forms', label: 'Form Builder & Questions', icon: FileSpreadsheet },
          { id: 'workflows', label: 'Assessment Sequences', icon: GitBranch },
          { id: 'notifications', label: 'Reminder Engine', icon: Bell },
          { id: 'roles', label: 'Staff & Security Roles', icon: ShieldCheck },
          { id: 'reports', label: 'Reports & CSV Export', icon: Download },
          ...(isMigrationAuthorized
            ? [{ id: 'migration', label: 'Historical Migration', icon: Database }]
            : []),
        ];

    // Ensure Analyst is constrained to authorized tabs
    const effectiveAdminTab = isAnalyst && !['dashboard', 'reports', 'clients'].includes(adminTab)
      ? 'dashboard'
      : adminTab;

    return (
      <div className="min-h-screen bg-gray-50/80 text-gray-900 font-sans flex flex-col selection:bg-red-600 selection:text-white">
        <Header
          isAuthenticated={true}
          currentUser={currentUser}
          isAdminView={true}
          onLogout={handleLogout}
          onNavigateHome={() => navigateTo('home')}
        />

        {/* Admin Main Container */}
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8">
          {/* If Client Profile is selected, display it exclusively */}
          {selectedClientForProfile ? (
            <ErrorBoundary compact fallbackTitle="Client Profile Recovery" onReset={() => handleSelectClientForProfile(null)}>
              <ClientProfile
                client={selectedClientForProfile}
                currentUser={staffUser}
                onBack={() => handleSelectClientForProfile(null)}
                onOpenAssessmentAsClient={(c) => {
                  if (isAnalyst) return;
                  const token = dataService.getAssessmentToken(c.id, c.nextAssessmentId || 'form-recovery-1');
                  if (token) {
                    navigateTo('token-assessment', token);
                  }
                }}
              />
            </ErrorBoundary>
          ) : (
            <div className="space-y-6">
              {/* Admin Navigation Tabs */}
              <div className="bg-white rounded-2xl p-2 border border-gray-200 shadow-sm flex flex-wrap items-center gap-1.5 overflow-x-auto text-xs font-bold">
                {authorizedTabs.map((tab) => {
                  const Icon = tab.icon;
                  const isActive = effectiveAdminTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setAdminTab(tab.id)}
                      className={`flex items-center gap-2 px-3.5 py-2.5 rounded-xl transition-all whitespace-nowrap cursor-pointer ${
                        isActive
                          ? 'bg-red-600 text-white shadow-sm'
                          : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Sub-Views */}
              {effectiveAdminTab === 'dashboard' && (
                isAnalyst ? (
                  <ErrorBoundary compact fallbackTitle="Analyst Dashboard Recovery">
                    <AnalystDashboard
                      currentUser={staffUser}
                      onSelectClient={(c) => handleSelectClientForProfile(c)}
                      onNavigateTab={(tab, filter) => {
                        if (['reports', 'dashboard', 'clients'].includes(tab)) {
                          setAdminTab(tab);
                          if (filter) setClientListFilter(filter);
                        }
                      }}
                    />
                  </ErrorBoundary>
                ) : (
                  <ErrorBoundary compact fallbackTitle="Admin Dashboard Recovery">
                    <AdminDashboard
                      currentUser={staffUser}
                      onSelectClient={(c) => handleSelectClientForProfile(c)}
                      onNavigateTab={(tab, filter) => {
                        setAdminTab(tab);
                        if (filter) setClientListFilter(filter);
                      }}
                    />
                  </ErrorBoundary>
                )
              )}

              {effectiveAdminTab === 'clients' && (
                <ErrorBoundary compact fallbackTitle="Client Registry Recovery">
                  <ClientList
                    currentUser={staffUser}
                    initialFilter={clientListFilter}
                    isReadOnly={isAnalyst}
                    onSelectClient={(c) => handleSelectClientForProfile(c)}
                    onNewClientClick={() => {
                      if (!isAnalyst) navigateTo('intake');
                    }}
                  />
                </ErrorBoundary>
              )}

              {!isAnalyst && effectiveAdminTab === 'counsellors' && (
                <ErrorBoundary compact fallbackTitle="Counsellor Management Recovery">
                  <CounsellorManagement
                    currentUser={staffUser}
                    onSelectClient={(c) => handleSelectClientForProfile(c)}
                    onNavigateTab={(tab) => setAdminTab(tab)}
                  />
                </ErrorBoundary>
              )}

              {!isAnalyst && effectiveAdminTab === 'forms' && (
                <ErrorBoundary compact fallbackTitle="Form Builder Recovery">
                  <FormManagement onPreviewForm={(form) => setPreviewForm(form)} />
                </ErrorBoundary>
              )}

              {!isAnalyst && effectiveAdminTab === 'workflows' && (
                <ErrorBoundary compact fallbackTitle="Workflow Config Recovery">
                  <WorkflowConfig />
                </ErrorBoundary>
              )}

              {!isAnalyst && effectiveAdminTab === 'notifications' && (
                <ErrorBoundary compact fallbackTitle="Reminder Engine Recovery">
                  <NotificationCenter />
                </ErrorBoundary>
              )}

              {!isAnalyst && effectiveAdminTab === 'roles' && (
                <ErrorBoundary compact fallbackTitle="Staff & Roles Recovery">
                  <StaffAndRoles currentUser={staffUser} />
                </ErrorBoundary>
              )}

              {effectiveAdminTab === 'reports' && (
                <ErrorBoundary compact fallbackTitle="Analytics Export Recovery">
                  <AnalyticsExport currentUser={staffUser} />
                </ErrorBoundary>
              )}

              {!isAnalyst && effectiveAdminTab === 'migration' && (
                isMigrationAuthorized ? (
                  <ErrorBoundary compact fallbackTitle="Migration Recovery">
                    <HistoricalClientMigration
                      currentUser={staffUser}
                      onNavigateTab={(tab) => setAdminTab(tab)}
                      onSelectClient={(c) => handleSelectClientForProfile(c)}
                    />
                  </ErrorBoundary>
                ) : (
                  <div className="bg-white rounded-3xl p-8 sm:p-12 border border-red-200 shadow-sm text-center max-w-xl mx-auto my-12 space-y-4">
                    <div className="w-16 h-16 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center mx-auto shadow-sm">
                      <AlertTriangle className="w-8 h-8" />
                    </div>
                    <h2 className="text-xl font-black text-gray-950 tracking-tight">Access Denied</h2>
                    <p className="text-sm text-gray-600 font-medium leading-relaxed">
                      Access Denied — Historical Client Migration is restricted to the authorized migration administrator.
                    </p>
                  </div>
                )
              )}
            </div>
          )}
        </main>

        {/* Preview Modal */}
        {previewForm && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-gray-50 rounded-3xl max-w-xl w-full max-h-[90vh] overflow-y-auto border border-gray-200 shadow-2xl relative p-4 sm:p-6">
              <button
                onClick={() => setPreviewForm(null)}
                className="absolute top-4 right-4 p-2 rounded-full bg-gray-200 hover:bg-gray-300 text-gray-700 transition-all cursor-pointer z-10"
                title="Close Preview"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="mb-4 text-center">
                <span className="text-[10px] font-bold uppercase tracking-wider bg-purple-100 text-purple-700 px-2.5 py-0.5 rounded-full">
                  Form Question Preview
                </span>
              </div>
              <ClientAssessment
                client={dataService.getClients()[0]}
                formId={previewForm.id}
                onCompleted={() => setPreviewForm(null)}
                onExit={() => setPreviewForm(null)}
              />
            </div>
          </div>
        )}

        {/* Footer */}
        <footer className="bg-white border-t border-gray-200 py-4 px-4 mt-auto">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-gray-500">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-red-600" />
              <span className="font-bold text-gray-900">GamblePause Client Management & Assessment System</span>
            </div>
            <div className="flex items-center gap-4 text-xs font-semibold">
              <span>Maintained by <strong className="text-red-600">GamblePause Digital Team</strong></span>
              <span>&bull;</span>
              <span>NDPR Protected</span>
            </div>
          </div>
        </footer>
      </div>
    );
  }

  // 7. INTAKE REGISTRATION VIEW
  if (currentRoute === 'intake') {
    return (
      <div className="min-h-screen bg-gray-50 text-gray-900 flex flex-col justify-between">
        <Header
          onNavigateHome={() => navigateTo('home')}
          onClientLogin={() => navigateTo('client-login')}
        />

        <main className="flex-1 max-w-3xl w-full mx-auto p-4 sm:p-6 lg:p-8">
          <div className="mb-4">
            <button
              onClick={() => navigateTo('home')}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 hover:text-gray-800 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to GamblePause Home</span>
            </button>
          </div>

          <ClientRegistration
            onRegistrationComplete={handleIntakeComplete}
            onClientLogin={() => {
              if (authService.isAuthenticated() || auth.currentUser) {
                navigateTo('client-portal');
              } else {
                navigateTo('client-login');
              }
            }}
          />
        </main>

        <footer className="border-t border-gray-200 bg-white py-4 px-4 text-center text-xs text-gray-500">
          GamblePause Initiative Africa &bull; Confidential Intake &bull; Developed by <strong className="text-red-600">GamblePause Digital Team</strong>
        </footer>
      </div>
    );
  }

  // 8. DEFAULT: PUBLIC HOME EXPERIENCE
  return (
    <PublicHome
      onStartIntake={() => navigateTo('intake')}
      onClientLogin={() => navigateTo('client-login')}
      onStaffLogin={() => navigateTo('admin-login')}
    />
  );
};

  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      {renderCurrentView()}
      <OfflineIndicator />
    </Suspense>
  );
}
