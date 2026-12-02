/**
 * Centralized frontend API URL resolver.
 *
 * - When frontend and backend run on the same origin (e.g. unified Node/Express or Cloudflare route
 *   proxying https://gamblepausemanagement.com/api/* to the backend), leave VITE_API_BASE_URL empty
 *   so requests target the same origin `/api/...`.
 * - When the frontend is hosted statically and the Express backend runs on a separate HTTPS origin
 *   (e.g. https://api.gamblepausemanagement.com), set VITE_API_BASE_URL at build time.
 *   Never silently falls back to a relative static-host path when VITE_API_BASE_URL is configured.
 */

function readApiBaseEnv(): string {
  try {
    if (typeof import.meta !== 'undefined' && (import.meta as any)?.env?.VITE_API_BASE_URL) {
      return String((import.meta as any).env.VITE_API_BASE_URL).trim();
    }
  } catch {
    // Ignore non-Vite runtime
  }
  try {
    if (typeof process !== 'undefined' && process?.env?.VITE_API_BASE_URL) {
      return String(process.env.VITE_API_BASE_URL).trim();
    }
  } catch {
    // Ignore browser runtime
  }
  return '';
}

export function getConfiguredApiBaseUrl(): string {
  const raw = readApiBaseEnv();
  if (!raw) return '';

  const trimmed = raw.replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    const isLocalhost =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1';

    if (!isLocalhost && parsed.protocol !== 'https:') {
      throw new Error(
        `Insecure VITE_API_BASE_URL "${trimmed}": production backend API URL must use HTTPS.`
      );
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch (err: any) {
    if (err instanceof Error && err.message.startsWith('Insecure VITE_API_BASE_URL')) {
      throw err;
    }
    throw new Error(
      `Invalid VITE_API_BASE_URL "${trimmed}": expected a valid absolute HTTPS origin (e.g. https://api.gamblepausemanagement.com).`
    );
  }
}

export function resolveApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const configuredBase = getConfiguredApiBaseUrl();
  if (configuredBase) {
    return `${configuredBase}${normalizedPath}`;
  }
  return normalizedPath;
}

export function describeApiTarget(path: string): string {
  const resolved = resolveApiUrl(path);
  if (/^https?:\/\//i.test(resolved)) return resolved;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${resolved}`;
  }
  return resolved;
}
