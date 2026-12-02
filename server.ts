import 'dotenv/config';
import express from 'express';
import path from 'path';
import sendCounsellorEmailHandler from './api/notifications/send-counsellor-email';
import deleteAuthUserHandler from './api/admin/delete-auth-user';
import setAuthStatusHandler from './api/admin/set-auth-status';
import removeDuplicateStaffHandler from './api/admin/remove-duplicate-staff';
import createSuperAdminHandler from './api/admin/create-superadmin';
import registerClientHandler from './api/clients/register';
import nextClientIdHandler from './api/clients/next-id';
import bulkAssignClientsHandler from './api/admin/bulk-assign-clients';
import healthHandler from './api/health';
import configHandler from './api/config';
import { applyApiHeaders, BACKEND_DEPLOYMENT_ID } from './api/_utils/cors';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '5mb' }));

// Baseline security headers (iframe-safe for AI Studio & embedded previews)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// ---------------------------------------------------------
// Authoritative API Routes (Vercel Serverless & Express Parity)
// ---------------------------------------------------------

// Health & safe non-sensitive public configuration
app.all('/api/health', (req, res) => {
  return healthHandler(req, res);
});

app.all('/api/config', (req, res) => {
  return configHandler(req, res);
});

// Authenticated Authoritative Client Registration & Sequential ID Allocation
app.all('/api/clients/register', (req, res) => {
  return registerClientHandler(req, res);
});

app.all('/api/clients/next-id', (req, res) => {
  return nextClientIdHandler(req, res);
});

// Authenticated Counsellor Email & SMTP Notification Dispatch Endpoints
app.all('/api/notifications/send-counsellor-email', (req, res) => {
  return sendCounsellorEmailHandler(req, res);
});
app.all('/api/send-counsellor-email', (req, res) => {
  return sendCounsellorEmailHandler(req, res);
});
app.all('/api/notifications/send-email', (req, res) => {
  return sendCounsellorEmailHandler(req, res);
});
app.all('/api/send-email', (req, res) => {
  return sendCounsellorEmailHandler(req, res);
});

// Authenticated Super Admin Endpoints (all enforce verified Firebase ID token + active Super Admin RBAC)
app.all('/api/admin/bulk-assign-clients', (req, res) => {
  return bulkAssignClientsHandler(req, res);
});

app.all('/api/admin/set-auth-status', (req, res) => {
  return setAuthStatusHandler(req, res);
});

app.all('/api/admin/delete-auth-user', (req, res) => {
  return deleteAuthUserHandler(req, res);
});

app.all('/api/admin/remove-duplicate-staff', (req, res) => {
  return removeDuplicateStaffHandler(req, res);
});

app.all('/api/admin/create-superadmin', (req, res) => {
  return createSuperAdminHandler(req, res);
});

// Strict JSON 404 catch-all for any unmatched /api/* route so Express NEVER serves index.html HTTP 200 for API endpoints
app.use('/api', (req, res) => {
  if (applyApiHeaders(req, res, 'GET, POST, PUT, PATCH, DELETE, OPTIONS')) {
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(404).json({
    success: false,
    code: 'API_ROUTE_NOT_FOUND',
    error: `API endpoint ${req.method} ${req.originalUrl} not found.`,
  });
});

// ---------------------------------------------------------
// Vite Dev Middleware (dev only) & Production Static Serving
// ---------------------------------------------------------

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(
      express.static(distPath, {
        maxAge: '1y',
        immutable: true,
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('index.html') ||
            filePath.endsWith('sw.js') ||
            filePath.endsWith('manifest.json') ||
            filePath.endsWith('manifest.webmanifest')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `GamblePause full-stack server (${BACKEND_DEPLOYMENT_ID}) running on http://0.0.0.0:${PORT} [NODE_ENV=${process.env.NODE_ENV || 'development'}]`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start GamblePause server:', err);
  process.exit(1);
});
