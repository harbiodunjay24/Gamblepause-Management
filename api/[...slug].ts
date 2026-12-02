import { applyApiHeaders } from './_utils/cors';

export default async function handler(req: any, res: any) {
  if (applyApiHeaders(req, res, 'GET, POST, PUT, PATCH, DELETE, OPTIONS')) {
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(404).json({
    success: false,
    code: 'API_ROUTE_NOT_FOUND',
    error: `API endpoint ${req.method || 'GET'} ${req.url || '/api'} not found.`,
  });
}
