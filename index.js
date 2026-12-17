import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { readdir, realpath, rm, stat } from 'node:fs/promises';

export const inject = ['webServer', 'sessionPersistence', 'workspaceRegistry', 'sessions'];

const ROUTE = '/api/sessionzero';
const MODULE = '[sessionzero]';

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

async function waitFor(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise).then(() => true, () => true),
      new Promise((done) => { timer = setTimeout(() => done(false), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * DSH 0.3.0-rc.3's subagent manager has a buggy `agent/disposed` listener:
 * closing a local activation calls `this.close(...).catch(...)` but the
 * listener sees an undefined return and logs a TypeError. Disposal itself
 * completes. The message can appear during our cascade delete or when a
 * subagent finishes naturally, so the exact known message is filtered for the
 * lifetime of this plugin while every other warning passes through untouched.
 */
function installKnownSubagentDisposalWarningFilter(ctx) {
  const targets = new Set();
  const addTarget = (logger) => {
    if (logger !== undefined && logger !== null && typeof logger.warn === 'function') targets.add(logger);
  };
  addTarget(ctx.logger);
  try {
    addTarget(ctx.get?.('agents')?.ctx?.logger);
  } catch {
    // The root logger is still covered when the registry is not ready yet.
  }

  let count = 0;
  const installed = [];
  const isKnown = (args) => {
    const text = args
      .map((arg) => typeof arg === 'string' ? arg : String(arg?.message ?? arg))
      .join(' ');
    return text.includes('agent/disposed listener threw') && text.includes("reading 'catch'");
  };
  for (const logger of targets) {
    const originalWarn = logger.warn;
    const wrapped = function (...args) {
      if (isKnown(args)) {
        count += 1;
        return;
      }
      return originalWarn.apply(this, args);
    };
    try {
      logger.warn = wrapped;
      if (logger.warn === wrapped) installed.push({ logger, originalWarn, wrapped });
    } catch {
      // Best effort: an unwritable logger simply leaves the upstream warning visible.
    }
  }
  return {
    count: () => count,
    restore() {
      for (const { logger, originalWarn, wrapped } of installed) {
        try {
          if (logger.warn === wrapped) logger.warn = originalWarn;
        } catch {
          // Best effort on unload.
        }
      }
    },
  };
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function isSafeId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:~-]{0,199}$/.test(value);
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Reject cross-site browser POSTs while still allowing local non-browser callers. */
function isTrustedRequest(req) {
  const headers = req.headers ?? {};
  const site = headers['sec-fetch-site'];
  if (typeof site === 'string' && site === 'cross-site') return false;
  const origin = headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      const parsed = new URL(origin);
      if (!LOOPBACK_HOSTS.has(parsed.hostname)) return false;
      if (typeof headers.host === 'string' && parsed.host !== headers.host) return false;
    } catch {
      return false;
    }
  }
  const contentType = headers['content-type'];
  if (typeof contentType === 'string' && contentType.length > 0
    && !contentType.toLowerCase().startsWith('application/json')) return false;
  return true;
}

function errorStatus(result) {
  if (result.reason === 'invalid-id') return 400;
  if (result.reason === 'list-failed' || result.reason === 'partial') return 500;
  return 409;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16 * 1024) throw new Error('request too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function harnessHome() {
  const configured = process.env.DSH_HOME;
  if (typeof configured === 'string' && configured.trim() !== '') {
    if (configured === '~') return homedir();
    if (configured.startsWith('~/') || configured.startsWith('~\\')) {
      return resolve(homedir(), configured.slice(2));
    }
    return resolve(configured);
  }
  return join(homedir(), '.dsh');
}

function sessionsRoot(ctx) {
  const configured = ctx.sessionPersistence?.root;
  return resolve(typeof configured === 'string' && configured !== '' ? configured : join(harnessHome(), 'sessions'));
}

function isWithin(root, target) {
  return target === root || target.startsWith(root + sep);
}

async function listStoredSessionDirs(ctx) {
  const root = sessionsRoot(ctx);
  let projects;
  try {
    projects = await readdir(root, { withFileTypes: true });
  } catch {
    return null; // Cannot prove absence; leave bookkeeping untouched.
  }
  const names = new Set();
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    let children;
    try {
      children = await readdir(join(root, project.name), { withFileTypes: true });
    } catch {
      return null;
    }
    for (const child of children) {
      if (child.isDirectory()) names.add(child.name);
    }
  }
  return names;
}

async function stopAgent(ctx, sessionId) {
  const agents = ctx.get?.('agents');
  const agent = agents?.get?.(sessionId);
  if (agent === undefined) return { found: false, idle: true };

  try {
    if (agent.status === 'running' && typeof agent.cancel === 'function') {
      agent.cancel({ kind: 'user' });
    }
  } catch {
    return { found: true, idle: false, reason: 'cancel-failed' };
  }
  try {
    if (typeof agent.whenIdle === 'function') {
      const idle = await waitFor(agent.whenIdle(), 10000);
      if (!idle) return { found: true, idle: false, reason: 'still-running' };
    }
  } catch {
    return { found: true, idle: false, reason: 'still-running' };
  }
  return { found: true, idle: true };
}

function detachAgentRegistry(ctx, sessionId) {
  const agents = ctx.get?.('agents');
  const entry = agents?.store?.get?.(sessionId);
  if (entry === undefined) return false;
  try {
    if (entry !== undefined && typeof agents.detachEntered === 'function') agents.detachEntered(entry);
    else entry?.detach?.();
    return true;
  } catch {
    return false;
  }
}

async function flushLiveSession(ctx, sessionId) {
  const session = ctx.sessions?.get?.(sessionId);
  if (session === undefined) return { live: false };

  try {
    if (typeof ctx.sessions.flush === 'function') {
      const flushed = await ctx.sessions.flush(session);
      if (flushed === false) return { live: true, flushError: 'session persistence did not accept a final flush' };
    }
  } catch (error) {
    return { live: true, flushError: String(error?.message ?? error) };
  }
  return { live: true };
}

function detachLiveSessionStore(ctx, sessionId) {
  try {
    const entry = ctx.sessions.store?.get?.(sessionId);
    if (entry !== undefined && typeof ctx.sessions.detachEntered === 'function') ctx.sessions.detachEntered(entry);
    else entry?.detach?.();
    return entry !== undefined;
  } catch {
    // Best effort: the registry reconciliation also drops stale live rows.
    return false;
  }
}

async function detachFromAllWorkspaces(ctx, sessionId) {
  let allSucceeded = true;
  for (const workspace of ctx.workspaceRegistry?.list?.() ?? []) {
    try {
      await workspace.detachSession(sessionId);
    } catch {
      allSucceeded = false;
    }
  }
  return allSucceeded;
}

/**
 * Collect every agent-spawned descendant of one Session. Ordinary forks are
 * independent conversations and are intentionally left untouched.
 */
function collectSubagentDescendants(ctx, snapshots, rootId) {
  const headers = new Map();
  for (const snapshot of snapshots) {
    const header = snapshot?.header;
    if (header !== undefined && typeof header.id === 'string') headers.set(header.id, header);
  }
  try {
    for (const session of ctx.sessions?.list?.() ?? []) {
      const header = session?.header;
      if (header !== undefined && typeof header.id === 'string' && !headers.has(header.id)) headers.set(header.id, header);
    }
  } catch {
    // Persisted snapshots are sufficient for the common case.
  }

  const childrenByParent = new Map();
  for (const header of headers.values()) {
    if (header.origin !== 'subagent' || typeof header.parentSession !== 'string') continue;
    const list = childrenByParent.get(header.parentSession) ?? [];
    list.push(header);
    childrenByParent.set(header.parentSession, list);
  }

  const descendants = [];
  const visited = new Set([rootId]);
  const pending = [rootId];
  for (let index = 0; index < pending.length; index += 1) {
    const parentId = pending[index];
    for (const child of childrenByParent.get(parentId) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      descendants.push(child.id);
      pending.push(child.id);
    }
  }
  return descendants;
}

async function cleanupLedger(ctx, sessionId) {
  const registry = ctx.workspaceRegistry;
  if (registry === undefined) return false;

  // Workspace.sessionIds is a filtered projection: a session whose log is gone
  // can disappear from it while the durable record still accounts the id.
  // Detach unconditionally; detachSession is idempotent. Never archive here:
  // archive triggers worktree reclamation, which expects the Session to still
  // be readable and would warn after deletion.
  const detached = await detachFromAllWorkspaces(ctx, sessionId);

  let cleaned = false;
  const liveGone = ctx.sessions?.get?.(sessionId) === undefined;
  // Never clear the archive flag while the id could still surface as an
  // ungrouped row. A hidden tombstone is safer than an undeletable ghost.
  if (liveGone && detached) {
  try {
    if (Array.isArray(registry.archivedSessionIds)
      && registry.archivedSessionIds.includes(sessionId)
      && typeof registry.unarchiveSession === 'function') {
      await registry.unarchiveSession(sessionId);
      cleaned = true;
    }
  } catch {
    // Best effort: the tombstone is harmless, but we try to remove it.
  }
  }
  try {
    if (Array.isArray(registry.pinnedSessionIds)
      && registry.pinnedSessionIds.includes(sessionId)
      && typeof registry.unpinSession === 'function') {
      await registry.unpinSession(sessionId);
    }
  } catch {
    // Best effort.
  }
  return cleaned;
}

async function sweepStaleArchiveFlags(ctx, stored) {
  const registry = ctx.workspaceRegistry;
  const ids = Array.isArray(registry?.archivedSessionIds) ? [...registry.archivedSessionIds] : [];
  let cleaned = 0;
  for (const id of ids) {
    if (!isSafeId(id)) continue;
    if (ctx.sessions?.get?.(id) !== undefined) continue;
    if (stored.has(id)) continue;
    const detached = await detachFromAllWorkspaces(ctx, id);
    if (!detached) continue;
    try {
      await registry.unarchiveSession(id);
      cleaned += 1;
    } catch {
      // Leave the tombstone for a later startup rather than breaking activation.
    }
  }
  if (cleaned > 0) ctx.logger?.info?.(MODULE, `cleaned ${cleaned} stale archive flag(s)`);
}

async function sweepStaleWorkspaceRows(ctx, stored) {
  let cleaned = 0;
  for (const workspace of ctx.workspaceRegistry?.list?.() ?? []) {
    // Workspace.sessionIds filters out missing logs, but the durable record can
    // still account them. Use the record when available so ghosts are removed.
    const ids = Array.isArray(workspace.record?.sessionIds)
      ? [...workspace.record.sessionIds]
      : [...(workspace.sessionIds ?? [])];
    for (const id of ids) {
      if (!isSafeId(id)) continue;
      if (ctx.sessions?.get?.(id) !== undefined) continue;
      if (stored.has(id)) continue;
      try {
        await workspace.detachSession(id);
        cleaned += 1;
      } catch {
        // Leave it for a later startup rather than breaking activation.
      }
    }
  }
  if (cleaned > 0) ctx.logger?.info?.(MODULE, `cleaned ${cleaned} stale workspace row(s)`);
}

async function sweepStalePinnedFlags(ctx, stored) {
  const registry = ctx.workspaceRegistry;
  const ids = Array.isArray(registry?.pinnedSessionIds) ? [...registry.pinnedSessionIds] : [];
  let cleaned = 0;
  for (const id of ids) {
    if (!isSafeId(id)) continue;
    if (ctx.sessions?.get?.(id) !== undefined) continue;
    if (stored.has(id)) continue;
    try {
      await registry.unpinSession(id);
      cleaned += 1;
    } catch {
      // Leave the flag for a later startup rather than breaking activation.
    }
  }
  if (cleaned > 0) ctx.logger?.info?.(MODULE, `cleaned ${cleaned} stale pin flag(s)`);
}

async function removeSession(ctx, sessionId, warningFilter) {
  if (!isSafeId(sessionId)) return { ok: false, reason: 'invalid-id' };
  const warningCountBefore = warningFilter?.count?.() ?? 0;

  // Stop the root first so it cannot spawn more subagents while we enumerate
  // and delete the tree. A still-running root is left untouched.
  const rootAgentBefore = ctx.get?.('agents')?.get?.(sessionId);
  if (rootAgentBefore !== undefined) {
    const rootStop = await stopAgent(ctx, sessionId);
    if (rootStop.found && !rootStop.idle) {
      return { ok: false, reason: rootStop.reason ?? 'still-running' };
    }
  }

  let snapshots;
  try {
    snapshots = await ctx.sessionPersistence.list();
  } catch (error) {
    return { ok: false, reason: 'list-failed', message: String(error?.message ?? error) };
  }

  const initial = new Map(snapshots.map((snapshot) => [snapshot.header.id, snapshot]));
  const descendants = collectSubagentDescendants(ctx, snapshots, sessionId);

  // Let the subagent manager close its own activations first. Its disposal
  // transaction also unwinds the child Agent scopes and avoids bypassing the
  // manager by detaching child agents directly.
  if (rootAgentBefore !== undefined) {
    const subagents = ctx.get?.('subagents');
    if (typeof subagents?.drainDescendants === 'function') {
      try {
        await subagents.drainDescendants([rootAgentBefore]);
      } catch (error) {
        ctx.logger?.warn?.(MODULE, 'subagent drain failed; falling back to direct detach:', String(error?.message ?? error));
      }
    }
  }

  // Re-list after admission is closed to catch a child spawned during the
  // initial enumeration or before the manager finished draining.
  try {
    const latest = await ctx.sessionPersistence.list();
    for (const snapshot of latest) initial.set(snapshot.header.id, snapshot);
    for (const id of collectSubagentDescendants(ctx, latest, sessionId)) {
      if (!descendants.includes(id)) descendants.push(id);
    }
  } catch {
    // Keep the initial snapshot set; the first enumeration already has the tree.
  }
  const ids = [sessionId, ...descendants];

  // Cancel and wait for every remaining agent before flushing or detaching any
  // session. If one refuses to become idle, stop before touching durable data.
  for (const id of [...ids].reverse()) {
    const stopped = await stopAgent(ctx, id);
    if (stopped.found && !stopped.idle) {
      return { ok: false, reason: stopped.reason ?? 'still-running', message: `session ${id} is still running` };
    }
  }

  let closedAny = false;
  const liveIds = new Set();
  for (const id of [...ids].reverse()) {
    const flushed = await flushLiveSession(ctx, id);
    if (flushed.flushError !== undefined) {
      return { ok: false, reason: 'flush-failed', message: flushed.flushError };
    }
    if (flushed.live) liveIds.add(id);
  }
  if (liveIds.size > 0) {
    closedAny = true;
    await sleep(200);
  }
  for (const id of [...ids].reverse()) {
    if (detachAgentRegistry(ctx, id)) closedAny = true;
  }
  for (const id of [...ids].reverse()) {
    if (detachLiveSessionStore(ctx, id)) closedAny = true;
  }
  const handledWarnings = (warningFilter?.count?.() ?? 0) - warningCountBefore;

  let realRoot = null;
  try {
    realRoot = await realpath(sessionsRoot(ctx));
  } catch {
    // A missing root is fine for ghost cleanup, but any concrete location fails below.
  }
  const cacheRoot = join(harnessHome(), 'storages', 'session_projcache', 'sessions');
  const deleted = [];
  const failed = [];
  let rootGhost = false;
  let ledgerCleaned = false;

  for (const id of ids) {
    let snapshot;
    try {
      snapshot = await ctx.sessionPersistence.stat(id);
    } catch {
      snapshot = undefined;
    }
    if (snapshot === undefined) snapshot = initial.get(id);

    const location = snapshot?.location;
    let hadFiles = false;
    if (snapshot !== undefined && location === undefined) {
      failed.push({ id, reason: 'no-location' });
      continue;
    }
    if (snapshot === undefined && liveIds.has(id)) {
      failed.push({ id, reason: 'no-location' });
      continue;
    }
    if (location !== undefined) {
      if (location.kind !== 'jsonl' || typeof location.path !== 'string' || location.path === '') {
        failed.push({ id, reason: 'unsupported-location' });
        continue;
      }
      if (realRoot === null) {
        failed.push({ id, reason: 'unsafe-path' });
        continue;
      }
      let target;
      try {
        target = await realpath(resolve(dirname(location.path)));
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          failed.push({ id, reason: 'stat-failed', message: String(error?.message ?? error) });
          continue;
        }
        target = null;
      }
      if (target !== null) {
        if (!isWithin(realRoot, target) || target === realRoot || basename(target) !== id) {
          failed.push({ id, reason: 'unsafe-path' });
          continue;
        }
        try {
          hadFiles = (await stat(target)).isDirectory();
        } catch {
          hadFiles = false;
        }
      }
      if (hadFiles) {
        try {
          await rm(target, { recursive: true, force: true });
          await rm(join(cacheRoot, `${id}.json`), { force: true });
          if (closedAny) {
            await sleep(300);
            await rm(target, { recursive: true, force: true });
            await rm(join(cacheRoot, `${id}.json`), { force: true });
          }
        } catch (error) {
          failed.push({ id, reason: 'remove-failed', message: String(error?.message ?? error) });
          continue;
        }
      }
    }
    if (id === sessionId && !hadFiles && !liveIds.has(id)) rootGhost = true;
    try {
      await rm(join(cacheRoot, `${id}.json`), { force: true });
    } catch {
      // Cache cleanup is best effort.
    }

    if (await cleanupLedger(ctx, id)) ledgerCleaned = true;
    try {
      ctx.emit('api-session/removed', id);
    } catch {
      // Best effort; the client also refreshes the list after a successful delete.
    }
    deleted.push(id);
  }

  if (failed.length > 0) {
    return { ok: false, reason: 'partial', deleted, cascade: descendants.length, failed };
  }

  ctx.logger?.info?.(
    MODULE,
    'deleted session',
    sessionId,
    descendants.length > 0 ? `(cascade ${descendants.length})` : '',
    closedAny ? '(closed live session)' : '',
    ledgerCleaned ? '(ledger cleaned)' : '',
    handledWarnings > 0 ? `(handled ${handledWarnings} known DSH subagent disposal warning)` : '',
  );
  return {
    ok: true,
    deleted,
    cascade: descendants.length,
    ghost: rootGhost,
    closed: closedAny,
    ledgerCleaned,
  };
}

export function apply(ctx) {
  const warningFilter = installKnownSubagentDisposalWarningFilter(ctx);
  ctx.effect(() => () => warningFilter.restore(), `${MODULE} warning filter`);
  let queue = Promise.resolve();
  const enqueue = (task) => {
    const next = queue.then(task, task);
    queue = next.then(() => {}, () => {});
    return next;
  };
  const dispose = ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') {
          json(res, 405, { ok: false, reason: 'method-not-allowed' });
          return;
        }
        if (!isTrustedRequest(req)) {
          json(res, 403, { ok: false, reason: 'forbidden' });
          return;
        }
        const body = await readBody(req);
        const result = await enqueue(() => removeSession(ctx, body?.sessionId, warningFilter));
        json(res, result.ok ? 200 : errorStatus(result), result);
      } catch (error) {
        json(res, 400, { ok: false, reason: 'bad-request', message: String(error?.message ?? error) });
      }
    },
  });
  ctx.effect(() => dispose, `${MODULE} route`);
  void (async () => {
    const stored = await listStoredSessionDirs(ctx);
    if (stored === null) return;
    await sweepStaleWorkspaceRows(ctx, stored);
    await sweepStaleArchiveFlags(ctx, stored);
    await sweepStalePinnedFlags(ctx, stored);
  })().catch((error) => {
    ctx.logger?.warn?.(MODULE, 'startup bookkeeping sweep failed:', String(error?.message ?? error));
  });
}
