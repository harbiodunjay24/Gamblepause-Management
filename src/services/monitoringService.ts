import { auth } from '../lib/firebase';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export type DiagnosticSeverity = 'info' | 'warn' | 'error';

export interface DiagnosticEvent {
  id: string;
  timestamp: string;
  category: 'firestore' | 'auth' | 'performance' | 'runtime' | 'network';
  severity: DiagnosticSeverity;
  code: string;
  message: string;
  path?: string | null;
  durationMs?: number;
}

const MAX_EVENTS = 100;

function sanitizeMessage(msg: string): string {
  if (!msg) return '';
  // Redact email addresses or bearer tokens from diagnostics buffer
  return msg
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[redacted-email]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]')
    .slice(0, 400);
}

class MonitoringService {
  private events: DiagnosticEvent[] = [];
  private listenersInstalled = false;

  public installGlobalErrorHandlers(): void {
    if (this.listenersInstalled || typeof window === 'undefined') return;
    this.listenersInstalled = true;

    window.addEventListener('error', (event) => {
      const msg = event?.message || event?.error?.message || 'Unhandled script error';
      if (msg.includes('ResizeObserver') || msg.includes('WebSocket') || msg.includes('vite-hmr')) {
        return;
      }
      this.recordEvent('runtime', 'error', 'UNHANDLED_ERROR', msg);
    });

    window.addEventListener('unhandledrejection', (event) => {
      const reason = event?.reason;
      const msg =
        reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Unhandled promise rejection';
      if (msg.includes('WebSocket') || msg.includes('vite-hmr')) {
        return;
      }
      this.recordEvent('runtime', 'error', 'UNHANDLED_REJECTION', msg);
    });
  }

  public recordEvent(
    category: DiagnosticEvent['category'],
    severity: DiagnosticSeverity,
    code: string,
    message: string,
    extra?: { path?: string | null; durationMs?: number }
  ): void {
    const entry: DiagnosticEvent = {
      id: `diag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      category,
      severity,
      code,
      message: sanitizeMessage(message),
      path: extra?.path ?? undefined,
      durationMs: extra?.durationMs,
    };
    this.events.push(entry);
    if (this.events.length > MAX_EVENTS) {
      this.events.shift();
    }
  }

  public recordSlowOperation(operation: string, durationMs: number, thresholdMs: number = 2000): void {
    if (durationMs >= thresholdMs) {
      this.recordEvent(
        'performance',
        'warn',
        'SLOW_OPERATION',
        `${operation} completed in ${Math.round(durationMs)}ms`,
        { durationMs: Math.round(durationMs) }
      );
    }
  }

  public getEvents(): DiagnosticEvent[] {
    return [...this.events];
  }

  public clear(): void {
    this.events = [];
  }

  public formatFirestoreError(
    error: unknown,
    operationType: OperationType,
    path: string | null
  ): FirestoreErrorInfo {
    const currentUser = auth?.currentUser;
    return {
      error: error instanceof Error ? error.message : String(error),
      operationType,
      path,
      authInfo: {
        userId: currentUser?.uid || null,
        email: currentUser?.email || null,
        emailVerified: currentUser?.emailVerified ?? null,
        isAnonymous: currentUser?.isAnonymous ?? null,
        tenantId: currentUser?.tenantId || null,
        providerInfo:
          currentUser?.providerData?.map((provider) => ({
            providerId: provider.providerId,
            email: provider.email,
          })) || [],
      },
    };
  }

  public handleFirestoreError(
    error: unknown,
    operationType: OperationType,
    path: string | null,
    rethrow: boolean = true
  ): FirestoreErrorInfo {
    const errInfo = this.formatFirestoreError(error, operationType, path);
    this.recordEvent('firestore', 'error', `FIRESTORE_${operationType.toUpperCase()}`, errInfo.error, { path });
    console.error('Firestore Error: ', JSON.stringify(errInfo));
    if (rethrow) {
      throw new Error(JSON.stringify(errInfo));
    }
    return errInfo;
  }
}

export const monitoringService = new MonitoringService();
