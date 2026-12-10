// Shared session check from n8n-flows/lib/session.js (2026-12-10 (on request)); edit it there,
// then run tools/lib-sync.js (lib/README.md). Only for a Webhook with jwtAuth, which has
// already verified the token: this reads its claims (jwtPayload, else the header token).
// sessionCheck(item, { roles: ['admin'], denied: '...' }) passes { ok: true, claims, me,
// roles, body, query } or fails { ok: false, statusCode: 401 | 403, body: { error } }.
function sessionClaims(item) {
  let c = item && item.jwtPayload && typeof item.jwtPayload === 'object' ? item.jwtPayload : null;
  if (!c) {
    try {
      const tok = String(((item && item.headers) || {}).authorization || '').replace(/^Bearer\s+/i, '');
      const part = String(tok.split('.')[1] || '').replace(/-/g, '+').replace(/_/g, '/');
      c = part ? JSON.parse(Buffer.from(part, 'base64').toString('utf8')) : null;
    } catch (e) {
      c = null;
    }
  }
  if (!c || typeof c !== 'object' || String(c.hub_id || '') !== '43793456' || c.iss !== 'fairbank-sales') return null;
  return c;
}
function sessionBody(item) {
  let b = (item && item.body) || {};
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch (e) { b = {}; }
  }
  return b && typeof b === 'object' ? b : {};
}
function sessionCheck(item, opts) {
  const o = opts || {};
  const c = sessionClaims(item);
  if (!c) return { ok: false, statusCode: 401, body: { error: 'Session is not valid. Sign in again.' } };
  const roles = Array.isArray(c.roles) ? c.roles.map((r) => String(r)) : [];
  const need = Array.isArray(o.roles) ? o.roles : [];
  if (need.length && !need.some((r) => roles.includes(r))) return { ok: false, statusCode: 403, body: { error: o.denied || 'You do not have access to this.' } };
  return { ok: true, claims: c, me: String(c.e_user_id || '').trim().toUpperCase(), roles, body: sessionBody(item), query: (item && item.query) || {} };
}

// <node-only> (lib-sync.js leaves this part out of Code nodes)
if (typeof module !== 'undefined') module.exports = { sessionClaims, sessionBody, sessionCheck };
// </node-only>
