import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import { getDb } from '@/lib/db';

/**
 * Agent API registry for ImpositionPDF.
 *
 * Exposes the app's own SQLite data to an authenticated agent (the NAS MCP
 * server) as a small set of read tools, a read-only run_sql escape hatch, and a
 * few guarded writes. Shape mirrors the IndieCrowdfund Agent API so one generic
 * MCP connector can register every site the same way:
 *   GET  /api/agent/v1            -> identity + scopes
 *   GET  /api/agent/v1/tools      -> catalog (JSON Schema per tool)
 *   POST /api/agent/v1/tools/{n}  -> run a tool (body = args)
 *
 * Auth is a single key/secret pair from the app's own env (AGENT_API_KEY /
 * AGENT_API_SECRET) — no key-management UI. Set the same pair on the NAS.
 */

export const AGENT_VERSION = '1.0';
const DAY = 86_400_000;

// ── Auth ─────────────────────────────────────────────────────────────────────

export interface AgentAuth {
  ok: boolean;
  scopes: string[];
  keyName: string;
  status: number;
  message?: string;
}

function safeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function authenticate(req: Request): AgentAuth {
  const envKey = process.env.AGENT_API_KEY || '';
  const envSecret = process.env.AGENT_API_SECRET || '';
  if (!envKey || !envSecret) {
    return { ok: false, scopes: [], keyName: '', status: 503, message: 'Agent API is not configured (AGENT_API_KEY / AGENT_API_SECRET unset).' };
  }
  let key = req.headers.get('x-api-key') || '';
  let secret = req.headers.get('x-api-secret') || '';
  if (!key || !secret) {
    const m = /^Bearer\s+([^:]+):(.+)$/i.exec(req.headers.get('authorization') || '');
    if (m) { key = m[1]; secret = m[2]; }
  }
  if (!key || !secret || !safeEq(key, envKey) || !safeEq(secret, envSecret)) {
    return { ok: false, scopes: [], keyName: '', status: 401, message: 'Provide X-API-Key and X-API-Secret headers, or Authorization: Bearer <key>:<secret>.' };
  }
  const writeOn = (process.env.AGENT_API_WRITE ?? 'true').toLowerCase() !== 'false';
  return { ok: true, scopes: writeOn ? ['agent:read', 'agent:write'] : ['agent:read'], keyName: process.env.AGENT_API_KEY_NAME || 'agent key', status: 200 };
}

// ── Tool framework ───────────────────────────────────────────────────────────

export class AgentError extends Error {
  constructor(public code: string, message: string, public details?: Array<{ path: string; message: string }>) {
    super(message);
  }
}

type Args = Record<string, unknown>;

interface Tool {
  name: string;
  description: string;
  scope: 'agent:read' | 'agent:write';
  mutating: boolean;
  inputSchema: Record<string, unknown>;
  run: (args: Args) => unknown;
}

const str = (a: Args, k: string): string | undefined => (typeof a[k] === 'string' ? (a[k] as string) : undefined);
const int = (a: Args, k: string, d: number): number => (Number.isFinite(Number(a[k])) ? Math.trunc(Number(a[k])) : d);

function requireConfirm(a: Args): void {
  if (a.confirm !== true) throw new AgentError('confirmation_required', 'This action changes data. Re-call with confirm: true after the user approves the exact change.');
}

/** WHERE clause selecting a user by email or id. */
function userWhere(a: Args): { clause: string; params: unknown[] } {
  const email = str(a, 'email');
  if (email) return { clause: 'email = ?', params: [email.toLowerCase()] };
  if (a.id != null && Number.isFinite(Number(a.id))) return { clause: 'id = ?', params: [Number(a.id)] };
  throw new AgentError('invalid_arguments', 'Provide email or id.', [{ path: 'email', message: 'email or id is required' }]);
}

const READONLY_SQL = /^\s*(select|with|explain)\b/i;
const FORBIDDEN_SQL = /\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex)\b/i;

// ── Tools ────────────────────────────────────────────────────────────────────

const TOOLS: Tool[] = [
  {
    name: 'overview',
    description: 'Platform snapshot: total users, pro/suspended counts, active subscriptions, and new users/usage in the last 30 days.',
    scope: 'agent:read', mutating: false,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: () => {
      const since = Date.now() - 30 * DAY;
      return getDb().prepare(
        `SELECT
           (SELECT COUNT(*) FROM users) AS users,
           (SELECT COUNT(*) FROM users WHERE plan='pro') AS proUsers,
           (SELECT COUNT(*) FROM users WHERE status='suspended') AS suspendedUsers,
           (SELECT COUNT(*) FROM subscriptions WHERE status='ACTIVE') AS activeSubscriptions,
           (SELECT COUNT(*) FROM users WHERE created_at >= ?) AS newUsers30d,
           (SELECT COUNT(*) FROM usage_events WHERE created_at >= ?) AS usageEvents30d,
           (SELECT COUNT(*) FROM contact_messages WHERE status='new') AS newMessages`,
      ).get(since, since);
    },
  },
  {
    name: 'list_users',
    description: 'List accounts, newest first. Filter by plan, status, or a name/email search.',
    scope: 'agent:read', mutating: false,
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Match on email or name.' },
        plan: { type: 'string', enum: ['free', 'pro'] },
        status: { type: 'string', enum: ['active', 'suspended'] },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
        offset: { type: 'integer', minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
    run: (a) => {
      const where: string[] = [];
      const p: unknown[] = [];
      const s = str(a, 'search'); if (s) { where.push('(email LIKE ? OR name LIKE ?)'); p.push(`%${s}%`, `%${s}%`); }
      const plan = str(a, 'plan'); if (plan) { where.push('plan = ?'); p.push(plan); }
      const status = str(a, 'status'); if (status) { where.push('status = ?'); p.push(status); }
      const limit = Math.min(200, int(a, 'limit', 50));
      const offset = Math.max(0, int(a, 'offset', 0));
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const users = getDb().prepare(`SELECT id,email,name,role,plan,status,created_at,updated_at FROM users ${w} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...p, limit, offset);
      const total = (getDb().prepare(`SELECT COUNT(*) AS n FROM users ${w}`).get(...p) as { n: number }).n;
      return { total, users };
    },
  },
  {
    name: 'get_user',
    description: 'Full detail for one account by email or id: profile, subscriptions, and usage summary.',
    scope: 'agent:read', mutating: false,
    inputSchema: { type: 'object', properties: { email: { type: 'string' }, id: { type: 'integer' } }, additionalProperties: false },
    run: (a) => {
      const { clause, params } = userWhere(a);
      const user = getDb().prepare(`SELECT id,email,name,role,plan,status,created_at,updated_at FROM users WHERE ${clause}`).get(...params);
      if (!user) throw new AgentError('not_found', 'No user matches that email/id.');
      const uid = (user as { id: number }).id;
      const subscriptions = getDb().prepare(`SELECT id,paypal_subscription_id,plan_id,billing_cycle,status,current_period_end,created_at,updated_at FROM subscriptions WHERE user_id=? ORDER BY created_at DESC`).all(uid);
      const usage = getDb().prepare(`SELECT kind, COUNT(*) AS count, SUM(bytes) AS bytes, MAX(created_at) AS lastAt FROM usage_events WHERE user_id=? GROUP BY kind`).all(uid);
      return { user, subscriptions, usage };
    },
  },
  {
    name: 'list_subscriptions',
    description: 'List PayPal subscriptions with the subscriber email, optionally filtered by status. Newest first.',
    scope: 'agent:read', mutating: false,
    inputSchema: { type: 'object', properties: { status: { type: 'string', description: 'ACTIVE | CANCELLED | SUSPENDED | EXPIRED | APPROVAL_PENDING' }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }, additionalProperties: false },
    run: (a) => {
      const status = str(a, 'status');
      const limit = Math.min(200, int(a, 'limit', 50));
      const w = status ? 'WHERE s.status = ?' : '';
      const p = status ? [status] : [];
      const subscriptions = getDb().prepare(`SELECT s.id,s.user_id,u.email,s.paypal_subscription_id,s.plan_id,s.billing_cycle,s.status,s.current_period_end,s.created_at,s.updated_at FROM subscriptions s JOIN users u ON u.id=s.user_id ${w} ORDER BY s.created_at DESC LIMIT ?`).all(...p, limit);
      return { total: subscriptions.length, subscriptions };
    },
  },
  {
    name: 'usage_stats',
    description: 'Usage-event counts by kind and by day over a trailing window.',
    scope: 'agent:read', mutating: false,
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 365, default: 30 } }, additionalProperties: false },
    run: (a) => {
      const days = Math.min(365, int(a, 'days', 30));
      const since = Date.now() - days * DAY;
      const byKind = getDb().prepare(`SELECT kind, COUNT(*) AS count, SUM(bytes) AS bytes FROM usage_events WHERE created_at>=? GROUP BY kind`).all(since);
      const byDay = getDb().prepare(`SELECT date(created_at/1000,'unixepoch') AS day, COUNT(*) AS count FROM usage_events WHERE created_at>=? GROUP BY day ORDER BY day DESC`).all(since);
      return { days, byKind, byDay };
    },
  },
  {
    name: 'list_contact_messages',
    description: 'Contact-form submissions, newest first, optionally filtered by status or topic.',
    scope: 'agent:read', mutating: false,
    inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['new', 'read', 'archived'] }, topic: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }, additionalProperties: false },
    run: (a) => {
      const where: string[] = [];
      const p: unknown[] = [];
      const st = str(a, 'status'); if (st) { where.push('status = ?'); p.push(st); }
      const tp = str(a, 'topic'); if (tp) { where.push('topic = ?'); p.push(tp); }
      const limit = Math.min(200, int(a, 'limit', 50));
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const messages = getDb().prepare(`SELECT id,name,email,subject,topic,message,status,created_at FROM contact_messages ${w} ORDER BY created_at DESC LIMIT ?`).all(...p, limit);
      return { total: messages.length, messages };
    },
  },
  {
    name: 'get_settings',
    description: 'All stored app settings (key/value).',
    scope: 'agent:read', mutating: false,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: () => ({ settings: getDb().prepare(`SELECT key,value,updated_at FROM settings ORDER BY key`).all() }),
  },
  {
    name: 'run_sql',
    description: "Run one read-only SQL query (SELECT / WITH / EXPLAIN) against the SQLite database and get rows back. One statement, up to 500 rows; write statements are refused. Tables: users, subscriptions, api_keys, usage_events, contact_messages, settings.",
    scope: 'agent:read', mutating: false,
    inputSchema: { type: 'object', properties: { sql: { type: 'string', minLength: 6, maxLength: 4000 }, maxRows: { type: 'integer', minimum: 1, maximum: 500, default: 200 } }, required: ['sql'], additionalProperties: false },
    run: (a) => {
      const sql = (str(a, 'sql') || '').trim();
      const maxRows = Math.min(500, int(a, 'maxRows', 200));
      if (!READONLY_SQL.test(sql)) throw new AgentError('invalid_arguments', 'Only SELECT / WITH / EXPLAIN queries are allowed.', [{ path: 'sql', message: 'must start with SELECT, WITH, or EXPLAIN' }]);
      if (/;/.test(sql.replace(/;\s*$/, ''))) throw new AgentError('invalid_arguments', 'Only a single statement is allowed.', [{ path: 'sql', message: 'remove extra semicolons' }]);
      if (FORBIDDEN_SQL.test(sql)) throw new AgentError('invalid_arguments', 'Write keywords are not allowed.', [{ path: 'sql', message: 'read-only queries only' }]);
      let rows: unknown[];
      try { rows = getDb().prepare(sql).all(); } catch (e) { throw new AgentError('query_error', e instanceof Error ? e.message : String(e)); }
      return { rowCount: rows.length, rows: rows.slice(0, maxRows), truncated: rows.length > maxRows };
    },
  },

  // ── Guarded writes (agent:write + confirm:true) ──────────────────────────────
  {
    name: 'set_user_status',
    description: 'Suspend or re-activate an account.',
    scope: 'agent:write', mutating: true,
    inputSchema: { type: 'object', properties: { email: { type: 'string' }, id: { type: 'integer' }, status: { type: 'string', enum: ['active', 'suspended'] }, confirm: { type: 'boolean', description: 'Must be true. Send only after the user approves.' } }, required: ['status', 'confirm'], additionalProperties: false },
    run: (a) => {
      requireConfirm(a);
      const status = str(a, 'status');
      if (status !== 'active' && status !== 'suspended') throw new AgentError('invalid_arguments', 'status must be active or suspended.');
      const { clause, params } = userWhere(a);
      const r = getDb().prepare(`UPDATE users SET status=?, updated_at=? WHERE ${clause}`).run(status, Date.now(), ...params);
      if (r.changes === 0) throw new AgentError('not_found', 'No user matched.');
      return { updated: r.changes, status };
    },
  },
  {
    name: 'set_user_plan',
    description: 'Set an account plan to free or pro (manual override; does not change PayPal billing).',
    scope: 'agent:write', mutating: true,
    inputSchema: { type: 'object', properties: { email: { type: 'string' }, id: { type: 'integer' }, plan: { type: 'string', enum: ['free', 'pro'] }, confirm: { type: 'boolean' } }, required: ['plan', 'confirm'], additionalProperties: false },
    run: (a) => {
      requireConfirm(a);
      const plan = str(a, 'plan');
      if (plan !== 'free' && plan !== 'pro') throw new AgentError('invalid_arguments', 'plan must be free or pro.');
      const { clause, params } = userWhere(a);
      const r = getDb().prepare(`UPDATE users SET plan=?, updated_at=? WHERE ${clause}`).run(plan, Date.now(), ...params);
      if (r.changes === 0) throw new AgentError('not_found', 'No user matched.');
      return { updated: r.changes, plan };
    },
  },
  {
    name: 'update_contact_status',
    description: 'Mark a contact message new / read / archived.',
    scope: 'agent:write', mutating: true,
    inputSchema: { type: 'object', properties: { id: { type: 'integer' }, status: { type: 'string', enum: ['new', 'read', 'archived'] }, confirm: { type: 'boolean' } }, required: ['id', 'status', 'confirm'], additionalProperties: false },
    run: (a) => {
      requireConfirm(a);
      const status = str(a, 'status') || '';
      const id = int(a, 'id', 0);
      const r = getDb().prepare(`UPDATE contact_messages SET status=? WHERE id=?`).run(status, id);
      if (r.changes === 0) throw new AgentError('not_found', 'No message with that id.');
      return { updated: r.changes, status };
    },
  },
  {
    name: 'set_setting',
    description: 'Create or update an app setting (key/value).',
    scope: 'agent:write', mutating: true,
    inputSchema: { type: 'object', properties: { key: { type: 'string', minLength: 1 }, value: { type: 'string' }, confirm: { type: 'boolean' } }, required: ['key', 'value', 'confirm'], additionalProperties: false },
    run: (a) => {
      requireConfirm(a);
      const key = str(a, 'key') || '';
      const value = str(a, 'value') ?? '';
      if (!key) throw new AgentError('invalid_arguments', 'key is required.');
      getDb().prepare(`INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`).run(key, value, Date.now());
      return { key, value };
    },
  },
];

// ── Public API ───────────────────────────────────────────────────────────────

export function toolCatalog() {
  return TOOLS.map((t) => ({ name: t.name, description: t.description, scope: t.scope, mutating: t.mutating, inputSchema: t.inputSchema }));
}

export function toolCount(): number {
  return TOOLS.length;
}

export function runTool(name: string, args: Args, scopes: string[]): { ok: true; tool: string; result: unknown } {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new AgentError('unknown_tool', `No tool named "${name}".`);
  if (tool.scope === 'agent:write' && !scopes.includes('agent:write')) throw new AgentError('insufficient_scope', 'This tool needs agent:write; this key is read-only.');
  return { ok: true, tool: name, result: tool.run(args ?? {}) };
}
