export const BACKEND_DEPLOYMENT_ID =
  process.env.BACKEND_DEPLOYMENT_ID ||
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ||
  process.env.RENDER_GIT_COMMIT?.slice(0, 12) ||
  process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ||
  process.env.K_REVISION ||
  'gamblepause-api-2026-11-19';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://gamblepausemanagement.com',
  'https://www.gamblepausemanagement.com',
];

function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  const extra = process.env.ALLOWED_ORIGINS || process.env.CORS_ALLOWED_ORIGINS || '';
  for (const raw of extra.split(',')) {
    const cleaned = raw.trim().replace(/\/+$/, '');
    if (cleaned) allowed.add(cleaned);
  }
  const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    allowed.add(appUrl);
  }
  return allowed;
}

function isOriginPermitted(origin: string): boolean {
  const normalized = origin.trim().replace(/\/+$/, '');
  if (!normalized) return false;
  if (getAllowedOrigins().has(normalized)) return true;

  // Allow localhost and AI Studio Cloud Run dev/preview origins outside locked production
  if (process.env.NODE_ENV !== 'production') {
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
      return true;
    }
    if (/^https:\/\/[a-z0-9-]+\.run\.app$/i.test(normalized)) {
      return true;
    }
  }
  return false;
}

/**
 * Applies strict origin-restricted CORS headers, anti-cache headers, and deployment
 * identification headers on every /api/* response.
 *
 * Returns true if the request was an OPTIONS preflight that has already been answered (204).
 */
export function applyApiHeaders(
  req: any,
  res: any,
  methods: string = 'GET, POST, OPTIONS'
): boolean {
  const origin = typeof req?.headers?.origin === 'string' ? req.headers.origin.trim() : '';

  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Backend-Deployment', BACKEND_DEPLOYMENT_ID);
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');

  if (origin && isOriginPermitted(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }

  if (req.method === 'OPTIONS') {
    if (origin && !isOriginPermitted(origin)) {
      res.status(403).json({
        success: false,
        code: 'CORS_ORIGIN_FORBIDDEN',
        error: `Origin "${origin}" is not permitted to access this API.`,
      });
      return true;
    }
    res.status(204).end();
    return true;
  }

  return false;
}
