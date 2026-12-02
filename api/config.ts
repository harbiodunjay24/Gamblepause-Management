import { applyApiHeaders, BACKEND_DEPLOYMENT_ID } from './_utils/cors';

export default async function handler(req: any, res: any) {
  if (applyApiHeaders(req, res, 'GET, OPTIONS')) {
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET', 'OPTIONS']);
    return res.status(405).json({
      success: false,
      code: 'METHOD_NOT_ALLOWED',
      error: `Method ${req.method} Not Allowed. Use GET.`,
    });
  }

  const projectId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || 'gamblepause-africa';
  const databaseId =
    process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || '(default)';

  return res.status(200).json({
    success: true,
    projectId,
    databaseId,
    storageMode: 'cloud-firestore',
    runtime: process.env.VERCEL ? 'serverless' : 'express-node',
    backendDeploymentId: BACKEND_DEPLOYMENT_ID,
    apiVersion: '2026-11-production',
  });
}
