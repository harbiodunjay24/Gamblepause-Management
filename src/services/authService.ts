import { StaffUser, UserRole } from '../types';
import { SUPER_ADMIN_NAME, SUPER_ADMIN_EMAIL } from '../data/gamblepauseMaterials';
import { auth, db, firebaseConfig, isFirebaseConfigured } from '../lib/firebase';
import { resolveApiUrl } from '../lib/apiClient';
import { initializeApp, getApps } from 'firebase/app';
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updateProfile,
  getAuth,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
  sendPasswordResetEmail,
  verifyBeforeUpdateEmail,
  updateEmail,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
  collection,
  query,
  where,
  getDocs,
  onSnapshot as onFirestoreSnapshot,
} from 'firebase/firestore';
import { perfMonitor } from '../utils/perfMonitor';
import { monitoringService } from './monitoringService';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'Super Admin' | 'Counsellor' | 'Staff' | 'Analyst / Viewer' | 'Analyst' | 'Client';
  phone?: string;
  clientId?: string; // Set when role === 'Client'
  username?: string;
}

export type ProfileResolutionStatus = 'idle' | 'loading' | 'resolved' | 'error';

const STORAGE_KEYS = {
  AUTH_SESSION: 'gamblepause_auth_session',
  PASSWORDS: 'gamblepause_credential_hashes',
  CLIENT_ACCOUNTS: 'gamblepause_client_accounts',
};

const SUPER_ADMIN_BOOTSTRAP_EMAILS = [
  'ayodejiharbiodun24@gmail.com',
  'ladipo.abiose@gamblepause.org',
  'stevobenjo@gmail.com',
];

function withAuthTimeout<T>(promise: Promise<T>, ms: number = 6000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('Auth lookup timeout')), ms)),
  ]);
}

class AuthService {
  private currentUser: AuthUser | null = null;
  private listeners: Set<(user: AuthUser | null) => void> = new Set();
  private initialized: boolean = false;
  private authReady: boolean = false;
  private profileStatus: ProfileResolutionStatus = 'idle';
  private profileError: string | null = null;
  private authResolutionSeq: number = 0;
  private sessionUnsubscribe: (() => void) | null = null;
  private watchdogUid: string | null = null;
  private inFlightResolveByUid: Map<
    string,
    Promise<{ user: AuthUser | null; isDeactivated: boolean; profileError?: string }>
  > = new Map();

  private saveSession(user: AuthUser | null) {
    if (typeof window !== 'undefined' && typeof sessionStorage !== 'undefined') {
      try {
        if (user) {
          sessionStorage.setItem(STORAGE_KEYS.AUTH_SESSION, JSON.stringify(user));
        } else {
          sessionStorage.removeItem(STORAGE_KEYS.AUTH_SESSION);
        }
      } catch {
        // Ignore storage exceptions
      }
    }
  }

  private clearSession() {
    this.saveSession(null);
  }

  constructor() {
    this.init();
  }

  public isAuthReady(): boolean {
    return this.authReady;
  }

  public getProfileStatus(): ProfileResolutionStatus {
    return this.profileStatus;
  }

  public getProfileError(): string | null {
    return this.profileError;
  }

  public async retryProfileResolution(): Promise<{ success: boolean; error?: string }> {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      this.profileStatus = 'idle';
      this.profileError = null;
      this.notify();
      return { success: false, error: 'No active Firebase Authentication session.' };
    }

    this.profileStatus = 'loading';
    this.profileError = null;
    this.notify();

    const seq = ++this.authResolutionSeq;
    const result = await this.resolveUserFromFirestore(fbUser);
    if (seq !== this.authResolutionSeq) {
      return { success: false, error: 'Profile verification superseded.' };
    }

    if (result.isDeactivated) {
      await signOut(auth).catch(() => {});
      this.clearWatchdog();
      this.currentUser = null;
      this.profileStatus = 'idle';
      this.profileError = null;
      this.clearSession();
      this.notify();
      return { success: false, error: 'Account deactivated.' };
    }

    if (result.profileError || !result.user) {
      this.profileStatus = 'error';
      this.profileError = result.profileError || 'Unable to verify profile from Cloud Firestore.';
      this.notify();
      return { success: false, error: this.profileError };
    }

    this.currentUser = result.user;
    this.profileStatus = 'resolved';
    this.profileError = null;
    this.saveSession(result.user);
    this.attachSessionWatchdog(fbUser.uid);
    this.notify();
    return { success: true };
  }

  public async waitForAuthReady(timeoutMs: number = 5000): Promise<void> {
    if (this.authReady) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        unsub();
        resolve();
      }, timeoutMs);
      const unsub = this.subscribe(() => {
        if (this.authReady) {
          clearTimeout(timer);
          unsub();
          resolve();
        }
      });
    });
  }

  private clearWatchdog() {
    if (this.sessionUnsubscribe) {
      this.sessionUnsubscribe();
      this.sessionUnsubscribe = null;
    }
    this.watchdogUid = null;
  }

  private attachSessionWatchdog(uid: string) {
    if (!db || !uid) return;
    if (this.watchdogUid === uid && this.sessionUnsubscribe) return;
    this.clearWatchdog();
    this.watchdogUid = uid;
    this.sessionUnsubscribe = onFirestoreSnapshot(
      doc(db, 'users', uid),
      async (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          if (data.active === false || data.status === 'Deactivated' || data.status === 'Removed') {
            console.warn('[authService] Account deactivated in real-time. Immediately terminating session.');
            this.authResolutionSeq++;
            await signOut(auth).catch(() => {});
            this.clearWatchdog();
            this.currentUser = null;
            this.clearSession();
            this.notify();
            if (typeof window !== 'undefined' && !window.location.pathname.includes('/login')) {
              window.location.href = '/admin/login?deactivated=1';
            }
          }
        }
      },
      (err) => {
        console.warn('[authService] Session watchdog snapshot notice:', err?.message || err);
      }
    );
  }

  private async resolveUserFromFirestore(fbUser: {
    uid: string;
    email?: string | null;
    displayName?: string | null;
  }): Promise<{ user: AuthUser | null; isDeactivated: boolean; profileError?: string }> {
    const existingPromise = this.inFlightResolveByUid.get(fbUser.uid);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async (): Promise<{ user: AuthUser | null; isDeactivated: boolean; profileError?: string }> => {
      perfMonitor.start('profileResolution');
      const cleanEmail = (fbUser.email || '').toLowerCase().trim();
      const isBootstrapSuperAdmin = SUPER_ADMIN_BOOTSTRAP_EMAILS.includes(cleanEmail);

      // Retain currently authenticated role while resolving Firestore to prevent premature demotion
      let role: AuthUser['role'] | undefined =
        this.currentUser?.id === fbUser.uid ? this.currentUser.role : undefined;
      let isConfirmedSuperAdmin = isBootstrapSuperAdmin || role === 'Super Admin';
      if (isBootstrapSuperAdmin) {
        role = 'Super Admin';
      }

      let clientId: string | undefined =
        this.currentUser?.id === fbUser.uid ? this.currentUser.clientId : undefined;
      let displayName =
        (this.currentUser?.id === fbUser.uid ? this.currentUser?.name : undefined) ||
        fbUser.displayName ||
        cleanEmail.split('@')[0] ||
        'User';
      let isDeactivated = false;
      let lookupSucceeded = false;

      if (db && isFirebaseConfigured) {
        const executeProfileLookup = async () => {
          const userDocPromise = getDoc(doc(db, 'users', fbUser.uid));
          const staffQueryPromise = cleanEmail
            ? getDocs(query(collection(db, 'staff'), where('email', '==', cleanEmail)))
            : Promise.resolve(null);

          return withAuthTimeout(Promise.allSettled([userDocPromise, staffQueryPromise]), 6000);
        };

        let uResult: PromiseSettledResult<any> | null = null;
        let sResult: PromiseSettledResult<any> | null = null;

        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const results = await executeProfileLookup();
            uResult = results[0];
            sResult = results[1];
            const uOk = uResult.status === 'fulfilled';
            const sOk = !cleanEmail || sResult.status === 'fulfilled';
            if (uOk || sOk) {
              lookupSucceeded = true;
              break;
            }
          } catch (attemptErr: any) {
            monitoringService.recordEvent(
              'auth',
              'warn',
              'PROFILE_LOOKUP_RETRY',
              attemptErr?.message || 'Profile lookup timed out',
              { path: `users/${fbUser.uid}` }
            );
          }

          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
        }

        try {
          let uData: Record<string, any> | null = null;
          if (uResult && uResult.status === 'fulfilled' && uResult.value.exists()) {
            const docData = uResult.value.data() as Record<string, any> | undefined;
            if (docData) {
              uData = docData;
              if (docData.name) displayName = docData.name;
              if (docData.role) {
                if (docData.role === 'Super Admin' || isBootstrapSuperAdmin) {
                  isConfirmedSuperAdmin = true;
                  role = 'Super Admin';
                } else {
                  role = docData.role;
                }
              }
              if (docData.active === false || docData.status === 'Deactivated' || docData.status === 'Removed') {
                isDeactivated = true;
              }
            }
          } else if (uResult && uResult.status === 'fulfilled' && isBootstrapSuperAdmin) {
            displayName =
              cleanEmail === 'ayodejiharbiodun24@gmail.com'
                ? 'Abiodun Ayodeji'
                : cleanEmail === 'stevobenjo@gmail.com'
                ? 'Steven Benjamin'
                : 'Ladipo Abiose';
            setDoc(
              doc(db, 'users', fbUser.uid),
              {
                id: fbUser.uid,
                name: displayName,
                email: cleanEmail,
                role: 'Super Admin',
                active: true,
                status: 'Active',
                authUid: fbUser.uid,
                createdAt: serverTimestamp(),
              },
              { merge: true }
            ).catch(() => {});
          }

          if (!isDeactivated && sResult && sResult.status === 'fulfilled' && sResult.value && !sResult.value.empty) {
            const sData = sResult.value.docs[0].data();
            if (sData.name && (!uData || !uData.name)) {
              displayName = sData.name;
            }
            if (sData.active === false || sData.status === 'Deactivated' || sData.status === 'Removed') {
              isDeactivated = true;
            }
            // Never allow a stale staff record to downgrade a verified Super Admin
            if (sData.role && !isConfirmedSuperAdmin) {
              role = sData.role;
            }
          }

          // CRITICAL SAFEGUARD: If Firestore lookup failed transiently AND no role was cached for this UID,
          // NEVER silently demote a staff member / counsellor / analyst to 'Client'. Surface a recoverable error.
          if (!lookupSucceeded && !isConfirmedSuperAdmin && !role) {
            const dur = perfMonitor.end('profileResolution', { status: 'error' });
            monitoringService.recordSlowOperation('auth.profileResolution', dur);
            monitoringService.recordEvent(
              'auth',
              'error',
              'PROFILE_RESOLUTION_FAILED',
              'Transient Cloud Firestore profile lookup failed; preserved non-Client safety guard.',
              { path: `users/${fbUser.uid}`, durationMs: dur }
            );
            return {
              user: null,
              isDeactivated: false,
              profileError:
                'Unable to verify your user profile and permissions from Cloud Firestore right now. Please check your connection and retry.',
            };
          }

          if (isConfirmedSuperAdmin) {
            role = 'Super Admin';
          } else if (!role && lookupSucceeded) {
            role = 'Client';
          }

          // Only query clients collection when the resolved role is confirmed Client
          if (role === 'Client' && !isDeactivated) {
            try {
              const cSnap = await withAuthTimeout(
                getDocs(query(collection(db, 'clients'), where('authUid', '==', fbUser.uid))),
                5000
              );
              if (!cSnap.empty) {
                const cDoc = cSnap.docs[0];
                clientId = cDoc.id;
                const cData = cDoc.data();
                if (cData.firstName) {
                  displayName = `${cData.firstName} ${cData.lastName || ''}`.trim();
                }
              }
            } catch (clientErr) {
              console.warn('[authService] Client profile lookup notice:', clientErr);
            }
          }
        } catch (e: any) {
          console.warn('[authService] Authoritative user/role lookup notice:', e);
          if (!isConfirmedSuperAdmin && !role) {
            perfMonitor.end('profileResolution', { status: 'error' });
            return {
              user: null,
              isDeactivated: false,
              profileError: e?.message || 'Unable to verify user profile.',
            };
          }
        }
      } else {
        if (isConfirmedSuperAdmin) {
          role = 'Super Admin';
        } else if (!role) {
          role = 'Client';
        }
      }

      if (isConfirmedSuperAdmin) {
        role = 'Super Admin';
      } else if (!role) {
        perfMonitor.end('profileResolution', { status: 'error' });
        return {
          user: null,
          isDeactivated: false,
          profileError: 'Role resolution incomplete. Please retry profile verification.',
        };
      }

      const authUser: AuthUser = {
        id: fbUser.uid,
        name: displayName,
        email: fbUser.email || cleanEmail,
        role,
        clientId,
        username: (fbUser.email || cleanEmail).split('@')[0],
      };

      const dur = perfMonitor.end('profileResolution', { role });
      monitoringService.recordSlowOperation('auth.profileResolution', dur);

      return { user: authUser, isDeactivated };
    })();

    this.inFlightResolveByUid.set(fbUser.uid, promise);
    try {
      return await promise;
    } finally {
      this.inFlightResolveByUid.delete(fbUser.uid);
    }
  }

  private async init() {
    if (this.initialized) return;

    // Purge any legacy client/staff passwords from localStorage to ensure Firebase Auth is sole source of truth
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(STORAGE_KEYS.PASSWORDS);
        localStorage.removeItem(STORAGE_KEYS.CLIENT_ACCOUNTS);
      } catch {
        // Ignore
      }
    }

    // Load active session from sessionStorage (destroyed on tab close)
    if (typeof window !== 'undefined' && typeof sessionStorage !== 'undefined') {
      const storedSession = sessionStorage.getItem(STORAGE_KEYS.AUTH_SESSION);
      if (storedSession) {
        try {
          this.currentUser = JSON.parse(storedSession);
        } catch {
          this.currentUser = null;
        }
      }
    }

    // Listen for Firebase Auth changes to keep state in sync across tabs and refreshes
    try {
      onAuthStateChanged(auth, async (fbUser) => {
        const seq = ++this.authResolutionSeq;
        if (fbUser) {
          this.profileStatus = 'loading';
          this.profileError = null;
          this.notify();

          const { user: authUser, isDeactivated, profileError } = await this.resolveUserFromFirestore(fbUser);
          if (seq !== this.authResolutionSeq) {
            return;
          }

          if (isDeactivated) {
            console.warn('[authService] Deactivated account attempted session restore. Signing out immediately.');
            await signOut(auth).catch(() => {});
            this.clearWatchdog();
            this.currentUser = null;
            this.profileStatus = 'idle';
            this.profileError = null;
            this.clearSession();
            this.authReady = true;
            this.notify();
            return;
          }

          if (profileError || !authUser) {
            // Keep Firebase Auth session intact and let UI show recoverable retry state instead of demoting/logging out
            this.profileStatus = 'error';
            this.profileError = profileError || 'Failed to resolve user role from Firestore.';
            this.authReady = true;
            this.notify();
            return;
          }

          this.currentUser = authUser;
          this.profileStatus = 'resolved';
          this.profileError = null;
          this.saveSession(authUser);
          this.attachSessionWatchdog(fbUser.uid);
          this.authReady = true;
          this.notify();
        } else {
          if (seq !== this.authResolutionSeq) {
            return;
          }
          this.clearWatchdog();
          this.currentUser = null;
          this.profileStatus = 'idle';
          this.profileError = null;
          this.clearSession();
          this.authReady = true;
          this.notify();
        }
      });
    } catch (e: any) {
      console.warn('[authService] onAuthStateChanged listener notice:', e);
      monitoringService.recordEvent('auth', 'warn', 'AUTH_LISTENER_ERROR', e?.message || 'Auth listener error');
      this.authReady = true;
    }

    this.initialized = true;
    this.notify();
  }

  private notify() {
    this.listeners.forEach((listener) => listener(this.currentUser));
  }

  public subscribe(listener: (user: AuthUser | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public getCurrentUser(): AuthUser | null {
    return this.currentUser;
  }

  public isAuthenticated(): boolean {
    return this.currentUser !== null;
  }

  public isSuperAdmin(): boolean {
    return this.currentUser?.role === 'Super Admin';
  }

  public isCounsellor(): boolean {
    return this.currentUser?.role === 'Counsellor';
  }

  public isAnalyst(): boolean {
    return this.currentUser?.role === 'Analyst' || this.currentUser?.role === 'Analyst / Viewer';
  }

  public isStaff(): boolean {
    return (
      this.currentUser?.role === 'Staff' ||
      this.currentUser?.role === 'Counsellor' ||
      this.currentUser?.role === 'Super Admin'
    );
  }

  public isClient(): boolean {
    return this.currentUser?.role === 'Client';
  }

  /**
   * Firebase Authentication user registration with email and password
   */
  public async firebaseRegister(
    email: string,
    password: string,
    name?: string,
    role: AuthUser['role'] = 'Client'
  ): Promise<{ success: boolean; user?: AuthUser; error?: string }> {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { success: false, error: 'PASSWORD OR EMAIL INCORRECT' };
    }
    if (!password || password.length < 6) {
      return { success: false, error: 'Password must be at least 6 characters long.' };
    }

    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      const fbUser = cred.user;
      const displayName = name?.trim() || cleanEmail.split('@')[0];

      // Update Firebase Auth profile display name
      try {
        await updateProfile(fbUser, { displayName });
      } catch (profileErr) {
        console.warn('[authService] updateProfile notice:', profileErr);
      }

      // Save user profile to Firestore
      if (db) {
        try {
          await setDoc(
            doc(db, 'users', fbUser.uid),
            {
              id: fbUser.uid,
              name: displayName,
              email: cleanEmail,
              role: role,
              createdAt: serverTimestamp(),
            },
            { merge: true }
          );
        } catch (firestoreErr) {
          console.warn('[authService] Firestore user profile sync notice:', firestoreErr);
        }
      }

      const authUser: AuthUser = {
        id: fbUser.uid,
        name: displayName,
        email: fbUser.email || cleanEmail,
        role: role,
        username: cleanEmail.split('@')[0],
      };

      this.currentUser = authUser;
      this.saveSession(authUser);
      this.notify();

      return { success: true, user: authUser };
    } catch (err: any) {
      console.warn('[authService] Firebase registration error:', err);
      if (err.code === 'auth/email-already-in-use') {
        return { success: false, error: 'USER ALREADY EXISTS ,SIGN IN' };
      }
      if (err.code === 'auth/weak-password') {
        return { success: false, error: 'Password must be at least 6 characters long.' };
      }
      if (err.code === 'auth/invalid-email') {
        return { success: false, error: 'PASSWORD OR EMAIL INCORRECT' };
      }
      return { success: false, error: err.message || 'Registration failed. Please try again.' };
    }
  }

  /**
   * Resolve a staff username to their registered staff email address
   */
  public async resolveStaffEmail(identifier: string): Promise<string> {
    const trimmed = identifier.trim().toLowerCase();
    if (trimmed.includes('@')) {
      return trimmed;
    }

    const usernameMap: Record<string, string> = {
      'abiodun.ayodeji': 'ayodejiharbiodun24@gmail.com',
      'abiodun': 'ayodejiharbiodun24@gmail.com',
      'ayodeji': 'ayodejiharbiodun24@gmail.com',
      'ladipo.abiose': 'ladipo.abiose@gamblepause.org',
      'ladipo': 'ladipo.abiose@gamblepause.org',
      'micheal.akinniku': 'micheal.akinniku@gamblepause.org',
      'micheal': 'micheal.akinniku@gamblepause.org',
      'celia.badmus': 'celia.badmus@gamblepause.org',
      'celia': 'celia.badmus@gamblepause.org',
      'biodun.analyst': 'harbiodunjay2027@gmail.com',
      'analyst': 'harbiodunjay2027@gmail.com',
      'harbiodunjay20': 'harbiodunjay2027@gmail.com',
      'harbiodunjay2027': 'harbiodunjay2027@gmail.com',
    };

    if (usernameMap[trimmed]) {
      return usernameMap[trimmed];
    }

    if (db) {
      try {
        const uQ = query(collection(db, 'users'), where('username', '==', trimmed));
        const uSnap = await getDocs(uQ);
        if (!uSnap.empty) {
          const docData = uSnap.docs[0].data();
          if (docData.email) {
            return docData.email.toLowerCase().trim();
          }
        }
      } catch {
        // Ignore and fallback
      }
    }

    return `${trimmed}@gamblepause.org`;
  }

  /**
   * Firebase Authentication user login with email and password
   */
  public async firebaseLogin(
    email: string,
    password: string,
    targetPortal?: 'admin' | 'counsellor' | 'client'
  ): Promise<{ success: boolean; user?: AuthUser; error?: string }> {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      return { success: false, error: 'PASSWORD OR EMAIL INCORRECT' };
    }
    if (!password) {
      return { success: false, error: 'PASSWORD OR EMAIL INCORRECT' };
    }

    perfMonitor.start('authLogin');
    this.profileStatus = 'loading';
    this.profileError = null;

    try {
      let cred;
      try {
        cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
      } catch (signInErr: any) {
        // If it's an initial setup Super Admin (Abiodun/Ladipo) and account does not exist in Firebase Auth yet,
        // provision it securely in Firebase Auth with the password provided on first sign-in
        if (
          (cleanEmail === 'ayodejiharbiodun24@gmail.com' || cleanEmail === 'ladipo.abiose@gamblepause.org') &&
          (signInErr.code === 'auth/user-not-found' || signInErr.code === 'auth/invalid-credential')
        ) {
          try {
            cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
            const defaultName = cleanEmail === 'ayodejiharbiodun24@gmail.com' ? 'Abiodun Ayodeji' : 'Ladipo Abiose';
            await updateProfile(cred.user, { displayName: defaultName });
          } catch {
            throw signInErr;
          }
        } else {
          throw signInErr;
        }
      }

      const seq = ++this.authResolutionSeq;
      const { user: authUser, isDeactivated, profileError } = await this.resolveUserFromFirestore(cred.user);
      if (seq !== this.authResolutionSeq) {
        perfMonitor.end('authLogin', { status: 'superseded' });
        return { success: false, error: 'Session superseded by a newer authentication request.' };
      }

      // DEFENSE-IN-DEPTH CHECK: Deactivated accounts MUST NOT enter any protected route
      if (isDeactivated) {
        await signOut(auth).catch(() => {});
        this.clearWatchdog();
        this.currentUser = null;
        this.profileStatus = 'idle';
        this.profileError = null;
        this.clearSession();
        this.authReady = true;
        this.notify();
        perfMonitor.end('authLogin', { status: 'deactivated' });
        return {
          success: false,
          error: 'Your account has been deactivated. Please contact an administrator.',
        };
      }

      if (profileError || !authUser) {
        this.profileStatus = 'error';
        this.profileError = profileError || 'Unable to verify user profile from Firestore.';
        this.authReady = true;
        this.notify();
        perfMonitor.end('authLogin', { status: 'profile-error' });
        return {
          success: false,
          error: this.profileError,
        };
      }

      const role = authUser.role;

      // Check portal restrictions
      if (
        targetPortal === 'admin' &&
        role !== 'Super Admin' &&
        role !== 'Staff' &&
        role !== 'Counsellor' &&
        role !== 'Analyst' &&
        role !== 'Analyst / Viewer'
      ) {
        await signOut(auth).catch(() => {});
        this.clearWatchdog();
        this.currentUser = null;
        this.profileStatus = 'idle';
        this.profileError = null;
        this.clearSession();
        this.notify();
        perfMonitor.end('authLogin', { status: 'forbidden' });
        return {
          success: false,
          error: 'Access Denied: This account is not authorized for administrative access.',
        };
      }
      if (targetPortal === 'counsellor' && role !== 'Counsellor' && role !== 'Super Admin') {
        await signOut(auth).catch(() => {});
        this.clearWatchdog();
        this.currentUser = null;
        this.profileStatus = 'idle';
        this.profileError = null;
        this.clearSession();
        this.notify();
        perfMonitor.end('authLogin', { status: 'forbidden' });
        return {
          success: false,
          error: 'Access Denied: Counsellor credentials required.',
        };
      }
      if (targetPortal === 'client' && role !== 'Client') {
        await signOut(auth).catch(() => {});
        this.clearWatchdog();
        this.currentUser = null;
        this.profileStatus = 'idle';
        this.profileError = null;
        this.clearSession();
        this.notify();
        perfMonitor.end('authLogin', { status: 'forbidden' });
        return {
          success: false,
          error: 'This account is a Staff/Admin account. Please use the Admin & Staff Login.',
        };
      }

      this.currentUser = authUser;
      this.profileStatus = 'resolved';
      this.profileError = null;
      this.saveSession(authUser);
      this.attachSessionWatchdog(cred.user.uid);
      this.authReady = true;
      this.notify();

      const loginMs = perfMonitor.end('authLogin', { role: authUser.role });
      monitoringService.recordSlowOperation('auth.firebaseLogin', loginMs);

      return { success: true, user: authUser };
    } catch (err: any) {
      perfMonitor.end('authLogin', { status: 'error' });
      this.profileStatus = 'idle';
      console.warn('[authService] Firebase login error:', err);
      monitoringService.recordEvent('auth', 'warn', 'LOGIN_FAILED', err?.code || err?.message || 'Login failed');
      if (err?.code === 'auth/user-disabled') {
        return {
          success: false,
          error: 'Your account has been deactivated. Please contact an administrator.',
        };
      }
      if (err?.code === 'auth/network-request-failed') {
        return {
          success: false,
          error: 'Network error while connecting to Firebase Authentication. Please check your internet connection.',
        };
      }
      return { success: false, error: 'PASSWORD OR EMAIL INCORRECT' };
    }
  }

  /**
   * Secure authentication: Staff always uses real Firebase Auth; Clients use Firebase Auth with fallback
   */
  public async login(
    identifier: string,
    passwordAttempt: string,
    targetPortal?: 'admin' | 'counsellor' | 'client'
  ): Promise<{ success: boolean; user?: AuthUser; error?: string }> {
    const trimmedId = identifier.trim();

    // 1. For Staff and Admin portals: STRICTLY authenticate with real Firebase Authentication
    // Never authenticate one person by selecting another person's profile
    // Never use localStorage/demo data to authenticate staff
    if (targetPortal === 'admin' || targetPortal === 'counsellor') {
      const email = await this.resolveStaffEmail(trimmedId);
      return this.firebaseLogin(email, passwordAttempt, targetPortal);
    }

    // 2. If identifier is an email (for Client portal)
    if (trimmedId.includes('@')) {
      return this.firebaseLogin(trimmedId, passwordAttempt, targetPortal);
    }

    // 3. If identifier is a Client ID (e.g. GP-2026-001 or GP-0001):
    // Authoritatively resolve client's registered email directly from Cloud Firestore
    let clientEmail: string | null = null;
    if (db && isFirebaseConfigured) {
      try {
        const cDoc = await getDoc(doc(db, 'clients', trimmedId));
        if (cDoc.exists() && cDoc.data()?.email) {
          clientEmail = cDoc.data().email;
        } else {
          const q = query(collection(db, 'clients'), where('id', '==', trimmedId));
          const qSnap = await getDocs(q);
          if (!qSnap.empty && qSnap.docs[0].data()?.email) {
            clientEmail = qSnap.docs[0].data().email;
          }
        }
      } catch (err) {
        console.warn('[authService] Firestore lookup for client ID notice:', err);
      }
    }

    if (clientEmail) {
      return this.firebaseLogin(clientEmail, passwordAttempt, targetPortal);
    }

    return {
      success: false,
      error: 'PASSWORD OR EMAIL INCORRECT',
    };
  }

  /**
   * Log out active user and clear session immediately
   */
  public async logout(): Promise<void> {
    this.authResolutionSeq++;
    this.inFlightResolveByUid.clear();
    this.clearWatchdog();
    try {
      await signOut(auth);
    } catch (e) {
      console.warn('[authService] Firebase signOut notice:', e);
    }
    this.currentUser = null;
    this.profileStatus = 'idle';
    this.profileError = null;
    this.clearSession();
    try {
      localStorage.removeItem(STORAGE_KEYS.PASSWORDS);
      localStorage.removeItem(STORAGE_KEYS.CLIENT_ACCOUNTS);
      localStorage.removeItem('gamblepause_clients');
      localStorage.removeItem('gamblepause_submissions');
      localStorage.removeItem('gamblepause_case_notes');
      localStorage.removeItem('gamblepause_notifications');
      localStorage.removeItem('gamblepause_counsellor_assignments');
      localStorage.removeItem('gamblepause_staff');
      localStorage.removeItem('gamblepause_audit_logs');
    } catch {}
    this.notify();
  }

  /**
   * Change password for the currently logged-in user
   */
  public async changePassword(
    currentPasswordAttempt: string,
    newPassword: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!this.currentUser || !auth.currentUser || !auth.currentUser.email) {
      return { success: false, error: 'An active Firebase Authentication session is required to change your password.' };
    }

    if (!newPassword || newPassword.length < 6) {
      return { success: false, error: 'New password must be at least 6 characters long.' };
    }

    try {
      const credential = EmailAuthProvider.credential(auth.currentUser.email, currentPasswordAttempt);
      await reauthenticateWithCredential(auth.currentUser, credential);
      await updatePassword(auth.currentUser, newPassword);
      return { success: true };
    } catch (fbErr: any) {
      console.warn('[authService] Firebase password change error:', fbErr);
      if (
        fbErr.code === 'auth/wrong-password' ||
        fbErr.code === 'auth/invalid-credential' ||
        fbErr.code === 'auth/invalid-login-credentials'
      ) {
        return { success: false, error: 'Current password does not match.' };
      }
      if (fbErr.code === 'auth/weak-password') {
        return { success: false, error: 'New password must be at least 6 characters long.' };
      }
      if (fbErr.code === 'auth/requires-recent-login') {
        return {
          success: false,
          error: 'Security requirement: Please sign in again before updating your password.',
        };
      }
      return { success: false, error: fbErr.message || 'Failed to update Firebase password.' };
    }
  }

  /**
   * Send password reset email via Firebase Auth
   */
  public async sendStaffPasswordResetEmail(email: string): Promise<{ success: boolean; error?: string }> {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { success: false, error: 'A valid email address is required.' };
    }
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      return { success: true };
    } catch (e: any) {
      console.warn('[authService] sendPasswordResetEmail notice:', e);
      return { success: false, error: e.message || 'Failed to send password reset email.' };
    }
  }

  /**
   * Allows the currently authenticated user (e.g. Super Admin) to update their own email.
   * Respects Firebase Authentication security requirements (re-authentication if needed).
   * Upon successful update, refreshes the auth profile and synchronizes users/{uid}.email.
   */
  public async updateCurrentUserEmail(
    newEmail: string,
    currentPassword?: string
  ): Promise<{ success: boolean; requiresReauth?: boolean; error?: string; message?: string }> {
    const user = auth.currentUser;
    if (!user) {
      return { success: false, error: 'No active authenticated user session.' };
    }

    const cleanEmail = (newEmail || '').trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      return { success: false, error: 'Please enter a valid email address.' };
    }

    if (cleanEmail === (user.email || '').toLowerCase()) {
      return { success: false, error: 'New email is identical to the current email.' };
    }

    // If currentPassword is provided, attempt re-authentication first
    if (currentPassword && user.email) {
      try {
        const cred = EmailAuthProvider.credential(user.email, currentPassword);
        await reauthenticateWithCredential(user, cred);
      } catch (reauthErr: any) {
        return {
          success: false,
          error: `Re-authentication failed: ${reauthErr?.message || reauthErr?.code || 'Invalid password'}`,
        };
      }
    }

    try {
      try {
        await verifyBeforeUpdateEmail(user, cleanEmail);
        return {
          success: true,
          message: `Verification link sent to ${cleanEmail}. Please click the link in your inbox to confirm the Firebase Authentication email change. Once verified, return to GamblePause to sync your profile.`,
        };
      } catch (verifyErr: any) {
        if (verifyErr.code === 'auth/requires-recent-login') {
          return {
            success: false,
            requiresReauth: true,
            error: 'This operation is sensitive and requires recent authentication. Please enter your current password to proceed.',
          };
        }
        // Fallback to updateEmail if verifyBeforeUpdateEmail is not supported
        await updateEmail(user, cleanEmail);
        await user.reload();

        if (db) {
          await setDoc(
            doc(db, 'users', user.uid),
            {
              email: cleanEmail,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        }

        if (this.currentUser && this.currentUser.id === user.uid) {
          this.currentUser.email = cleanEmail;
          this.saveSession(this.currentUser);
          this.notify();
        }

        return {
          success: true,
          message: `Your email address has been successfully updated to ${cleanEmail}.`,
        };
      }
    } catch (err: any) {
      if (err.code === 'auth/requires-recent-login') {
        return {
          success: false,
          requiresReauth: true,
          error: 'This operation is sensitive and requires recent authentication. Please enter your current password to proceed.',
        };
      }
      return {
        success: false,
        error: err?.message || err?.code || 'Failed to update email in Firebase Authentication.',
      };
    }
  }

  /**
   * Synchronizes the active client's clientId onto the in-memory AuthUser session.
   * Never stores password hashes in localStorage.
   */
  public async registerClientCredentials(
    clientId: string,
    _email?: string,
    _firstName?: string,
    _lastName?: string,
    _password?: string
  ): Promise<void> {
    if (this.currentUser && this.currentUser.role === 'Client') {
      this.currentUser = {
        ...this.currentUser,
        clientId,
      };
      this.saveSession(this.currentUser);
      this.notify();
    }
  }

  /**
   * Retained as no-op compatibility method; Firebase Auth is sole credential store.
   */
  public async registerInitialCredentials(
    _userId: string,
    _email: string,
    _role: UserRole,
    _name: string,
    _passwordAttempt: string
  ): Promise<void> {
    return;
  }

  /**
   * Super Admin creates a new staff/counsellor account with real Firebase Authentication & Firestore persistence
   */
  public async createStaffAccount(
    staffUser: StaffUser,
    temporaryPassword: string = 'Gamblepause'
  ): Promise<{ success: boolean; user?: StaffUser; error?: string }> {
    if (!this.isSuperAdmin()) {
      return { success: false, error: 'Unauthorized: Only Super Admin can create staff accounts.' };
    }

    const cleanEmail = staffUser.email.toLowerCase().trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { success: false, error: 'A valid email address is required.' };
    }
    if (!staffUser.name || staffUser.name.trim().length === 0) {
      return { success: false, error: 'Staff name is required.' };
    }
    if (!temporaryPassword || temporaryPassword.length < 6) {
      return { success: false, error: 'Initial password must be at least 6 characters long.' };
    }

    let firebaseUid = staffUser.id;

    // 1. Create real user in Firebase Authentication via secondary app
    // This creates the auth user without changing or logging out the Super Admin's active session!
    if (isFirebaseConfigured) {
      try {
        const secondaryAppName = 'SecondaryAdminAuthApp';
        const secondaryApp =
          getApps().find((a) => a.name === secondaryAppName) ||
          initializeApp(firebaseConfig, secondaryAppName);
        const secondaryAuth = getAuth(secondaryApp);

        try {
          const cred = await createUserWithEmailAndPassword(secondaryAuth, cleanEmail, temporaryPassword);
          firebaseUid = cred.user.uid;
          try {
            await updateProfile(cred.user, { displayName: staffUser.name.trim() });
          } catch (pe) {
            console.warn('[authService] Secondary auth updateProfile notice:', pe);
          }
          await signOut(secondaryAuth);
        } catch (fbErr: any) {
          if (fbErr.code === 'auth/email-already-in-use') {
            console.warn('[authService] Account already exists in Firebase Auth, linking to Firestore.');
          } else if (fbErr.code === 'auth/weak-password') {
            return { success: false, error: 'Initial password must be at least 6 characters long.' };
          } else {
            return { success: false, error: fbErr.message || 'Firebase Auth account creation failed.' };
          }
        }
      } catch (authErr: any) {
        console.error('[authService] Firebase Auth create error:', authErr);
        return { success: false, error: authErr.message || 'Firebase Auth initialization failed.' };
      }
    }

    const cleanStaffCountry = String(staffUser.country || '').replace(/\s+/g, ' ').trim();
    const validStaffCountry =
      cleanStaffCountry && cleanStaffCountry.toLowerCase() !== 'other' ? cleanStaffCountry : undefined;

    const updatedStaffUser: StaffUser = {
      ...staffUser,
      ...(validStaffCountry ? { country: validStaffCountry } : {}),
      authUid: firebaseUid,
      active: true,
    };

    // 2. Persist to Firestore: users/{firebaseUid} and staff/{staffUser.id}
    if (db && isFirebaseConfigured) {
      try {
        // Users collection record for role and auth checks
        await setDoc(
          doc(db, 'users', firebaseUid),
          {
            id: firebaseUid,
            name: staffUser.name.trim(),
            email: cleanEmail,
            phone: staffUser.phone?.trim() || '',
            ...(validStaffCountry ? { country: validStaffCountry } : {}),
            role: staffUser.role,
            active: true,
            authUid: firebaseUid,
            createdAt: serverTimestamp(),
            createdBy: auth.currentUser?.uid || 'super-admin',
            createdByName: auth.currentUser?.displayName || 'Super Admin',
          },
          { merge: true }
        );

        // Staff collection record for administrative directory
        await setDoc(
          doc(db, 'staff', staffUser.id),
          {
            id: staffUser.id,
            name: staffUser.name.trim(),
            email: cleanEmail,
            phone: staffUser.phone?.trim() || '',
            ...(validStaffCountry ? { country: validStaffCountry } : {}),
            role: staffUser.role,
            assignedClientsCount: staffUser.assignedClientsCount || 0,
            active: true,
            authUid: firebaseUid,
            createdAt: serverTimestamp(),
            createdBy: auth.currentUser?.uid || 'super-admin',
          },
          { merge: true }
        );
      } catch (fsErr: any) {
        console.warn('[authService] Firestore staff sync notice:', fsErr);
      }
    }

    return { success: true, user: updatedStaffUser };
  }

  /**
   * Dedicated Super Admin Creation Workflow (Requirement 4)
   * Strictly restricted to authorized Super Admins.
   * Creates a real Firebase Authentication user and matching authorized Firestore user profile.
   * Validates duplicate emails/usernames and never reports success unless BOTH succeed.
   */
  public async createSuperAdminAccount(params: {
    name: string;
    email: string;
    phone?: string;
    country?: string;
    password: string;
  }): Promise<{
    success: boolean;
    uid?: string;
    staffId?: string;
    error?: string;
    message?: string;
  }> {
    if (!this.isSuperAdmin()) {
      return {
        success: false,
        error: 'Unauthorized: Only active Super Admins are permitted to provision new Super Admin accounts.',
      };
    }

    const cleanName = (params.name || '').trim();
    const cleanEmail = (params.email || '').toLowerCase().trim();
    const cleanPassword = (params.password || '').trim();
    const cleanPhone = (params.phone || '').trim();
    const cleanCountry = String(params.country || '').replace(/\s+/g, ' ').trim();

    if (cleanCountry.toLowerCase() === 'other') {
      return { success: false, error: 'Please enter the actual country name instead of "Other".' };
    }
    if (!cleanName) {
      return { success: false, error: 'Full name is required.' };
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { success: false, error: 'A valid email address is required.' };
    }
    if (!cleanPassword || cleanPassword.length < 6) {
      return { success: false, error: 'Password must be at least 6 characters long.' };
    }

    // 1. Check existing users/staff records in Firestore for duplicate email
    if (db && isFirebaseConfigured) {
      try {
        const [existingUsersSnap, existingStaffSnap] = await Promise.all([
          getDocs(query(collection(db, 'users'), where('email', '==', cleanEmail))),
          getDocs(query(collection(db, 'staff'), where('email', '==', cleanEmail))),
        ]);
        if (!existingUsersSnap.empty || !existingStaffSnap.empty) {
          return {
            success: false,
            error: `An account with email "${cleanEmail}" already exists. Duplicate Super Admin accounts cannot be created.`,
          };
        }
      } catch {
        // Proceed cleanly; Firebase Auth still enforces email uniqueness
      }
    }

    // 2. Try server-side Admin SDK endpoint first if Firebase Auth session is active
    let idToken = '';
    try {
      if (auth.currentUser) {
        idToken = await auth.currentUser.getIdToken();
      }
    } catch (tokenErr) {
      console.warn('[authService] ID token fetch notice:', tokenErr);
    }

    if (idToken) {
      try {
        const resp = await fetch(resolveApiUrl('/api/admin/create-superadmin'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            name: cleanName,
            email: cleanEmail,
            password: cleanPassword,
            phone: cleanPhone,
            ...(cleanCountry ? { country: cleanCountry } : {}),
          }),
        });
        const data = await resp.json();
        if (resp.ok && data.success) {
          return {
            success: true,
            uid: data.uid,
            staffId: data.staffId,
            message: data.message || `Super Admin account for ${cleanName} created successfully.`,
          };
        } else if (resp.status === 409 || data.error?.includes('already exists')) {
          return {
            success: false,
            error: data.error || `An account with email "${cleanEmail}" already exists.`,
          };
        }
        if (!resp.ok && data.error && !data.error.includes('Failed to fetch')) {
          console.warn('[authService] Server creation returned error, attempting secondary app fallback:', data.error);
        }
      } catch (apiErr) {
        console.warn('[authService] /api/admin/create-superadmin fetch error:', apiErr);
      }
    }

    // 3. Fallback to SecondaryAdminAuthApp (Direct Firebase Auth + Firestore SDK)
    let firebaseUid = '';
    const staffId = `staff-superadmin-${Date.now()}`;

    if (isFirebaseConfigured) {
      try {
        const secondaryAppName = 'SecondarySuperAdminAuthApp';
        const secondaryApp =
          getApps().find((a) => a.name === secondaryAppName) ||
          initializeApp(firebaseConfig, secondaryAppName);
        const secondaryAuth = getAuth(secondaryApp);

        try {
          const cred = await createUserWithEmailAndPassword(secondaryAuth, cleanEmail, cleanPassword);
          firebaseUid = cred.user.uid;
          try {
            await updateProfile(cred.user, { displayName: cleanName });
          } catch {
            // Non-fatal
          }
          await signOut(secondaryAuth);
        } catch (fbErr: any) {
          if (fbErr.code === 'auth/email-already-in-use') {
            return {
              success: false,
              error: `An account with email "${cleanEmail}" already exists in Firebase Authentication. Duplicate accounts are forbidden.`,
            };
          } else if (fbErr.code === 'auth/weak-password') {
            return { success: false, error: 'Password must be at least 6 characters long.' };
          } else {
            return { success: false, error: fbErr.message || 'Firebase Auth account creation failed.' };
          }
        }
      } catch (authErr: any) {
        console.error('[authService] Firebase Auth initialization error:', authErr);
        return { success: false, error: authErr.message || 'Firebase Auth service unavailable.' };
      }
    }

    if (!firebaseUid) {
      return { success: false, error: 'Failed to obtain verified Firebase Authentication UID.' };
    }

    // 4. Provision Firestore security profile in both /users and /staff
    if (db && isFirebaseConfigured) {
      try {
        const callerUid = auth.currentUser?.uid || 'super-admin';
        const callerName = auth.currentUser?.displayName || this.currentUser?.name || 'Super Admin';

        await setDoc(
          doc(db, 'users', firebaseUid),
          {
            id: firebaseUid,
            name: cleanName,
            email: cleanEmail,
            phone: cleanPhone,
            ...(cleanCountry ? { country: cleanCountry } : {}),
            role: 'Super Admin',
            active: true,
            authUid: firebaseUid,
            createdAt: serverTimestamp(),
            createdBy: callerUid,
            createdByName: callerName,
          },
          { merge: true }
        );

        await setDoc(
          doc(db, 'staff', staffId),
          {
            id: staffId,
            name: cleanName,
            email: cleanEmail,
            phone: cleanPhone,
            ...(cleanCountry ? { country: cleanCountry } : {}),
            role: 'Super Admin',
            assignedClientsCount: 0,
            active: true,
            authUid: firebaseUid,
            createdAt: serverTimestamp(),
            createdBy: callerUid,
          },
          { merge: true }
        );
      } catch (fsErr: any) {
        console.error('[authService] Firestore Super Admin profile creation error:', fsErr);
        return {
          success: false,
          error: `Firestore Super Admin profile creation failed: ${fsErr?.message || fsErr}. Account was not fully provisioned.`,
        };
      }
    }

    return {
      success: true,
      uid: firebaseUid,
      staffId,
      message: `Super Admin account for ${cleanName} (${cleanEmail}) was created successfully with verified Firebase Auth UID: ${firebaseUid}`,
    };
  }

  /**
   * Toggle staff account active status in Firestore
   */
  public async toggleStaffStatus(userId: string, active: boolean): Promise<void> {
    const currentAdminUid = auth.currentUser?.uid || 'super-admin';
    const now = serverTimestamp();
    const updateObj = active
      ? {
          active: true,
          status: 'Active',
          reactivatedAt: now,
          reactivatedBy: currentAdminUid,
        }
      : {
          active: false,
          status: 'Deactivated',
          deactivatedAt: now,
          deactivatedBy: currentAdminUid,
        };

    if (db && isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'users', userId), updateObj, { merge: true });
      } catch {
        // Ignore
      }
      try {
        await setDoc(doc(db, 'staff', userId), updateObj, { merge: true });
      } catch {
        // Ignore
      }
    }
  }

  /**
   * Super User triggers password reset email for a staff/counsellor account via Firebase Auth
   */
  public async resetStaffPassword(
    emailOrUserId: string,
    _temporaryPassword?: string
  ): Promise<boolean> {
    if (emailOrUserId && emailOrUserId.includes('@')) {
      const res = await this.sendStaffPasswordResetEmail(emailOrUserId);
      return res.success;
    }
    return false;
  }

  /**
   * Compatibility cleanup hook
   */
  public deleteStaffAccount(_userId: string): void {
    // Firebase Auth deletion is handled server-side via /api/admin/delete-auth-user
  }
}

export const authService = new AuthService();
