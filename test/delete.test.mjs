import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';

test('deletes subagent descendants recursively but keeps ordinary forks', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-session-delete-test-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const sessionsRoot = join(home, 'sessions');
    const project = join(sessionsRoot, 'project');
    await mkdir(project, { recursive: true });
    const defs = [
      { id: 'session-root', origin: undefined },
      { id: 'session-child', origin: 'subagent', parentSession: 'session-root' },
      { id: 'session-grand', origin: 'subagent', parentSession: 'session-child' },
      { id: 'session-fork', origin: undefined, parentSession: 'session-root' },
    ];
    const snapshots = [];
    for (const def of defs) {
      const dir = join(project, def.id);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'x');
      snapshots.push({ header: def, location: { kind: 'jsonl', path: join(dir, 'session.v4.jsonl.zstd') } });
    }

    const detached = [];
    const archived = new Set(['session-root']);
    let archiveCalled = false;
    const warnings = [];
    const rootAgent = { status: 'idle', async whenIdle() {} };
    const logger = { info() {}, warn(...args) { warnings.push(args.join(' ')); } };
    const agents = { ctx: { logger }, get(id) { return id === 'session-root' ? rootAgent : undefined; } };
    let drained = false;
    const registry = {
      archivedSessionIds: [...archived],
      pinnedSessionIds: [],
      list() {
        return [{
          sessionIds: ['session-root', 'session-child', 'session-grand'],
          async detachSession(id) { detached.push(id); },
        }];
      },
      async archiveSession() { archiveCalled = true; throw new Error('must not archive'); },
      async unarchiveSession(id) { archived.delete(id); },
      async unpinSession() {},
    };

    let handler;
    const ctx = {
      webServer: { register(route) { handler = route.handler; return () => {}; } },
      effect() {},
      get(key) {
        if (key === 'agents') return agents;
        if (key === 'subagents') return {
          async drainDescendants(parents) {
            assert.deepEqual(parents, [rootAgent]);
            drained = true;
            // Simulate the known upstream subagent-manager listener bug.
            ctx.logger.warn('agent "child": agent/disposed listener threw: TypeError: Cannot read properties of undefined (reading \'catch\')');
            ctx.logger.warn('unrelated warning must survive');
          },
        };
        return undefined;
      },
      emit() {},
      logger,
      sessionPersistence: {
        root: sessionsRoot,
        async list() { return snapshots; },
        async stat(id) { return snapshots.find((s) => s.header.id === id); },
      },
      sessions: { get() {}, list() { return []; }, async flush() {} },
      workspaceRegistry: registry,
    };
    apply(ctx);

    const req = {
      method: 'POST',
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ sessionId: 'session-root' })); },
    };
    let body;
    const res = {
      statusCode: 0,
      setHeader() {},
      end(text) { body = JSON.parse(text); },
    };
    await handler(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(body.ok, true);
    assert.deepEqual(body.deleted, ['session-root', 'session-child', 'session-grand']);
    assert.equal(body.cascade, 2);
    assert.equal(drained, true);
    assert.deepEqual(warnings, ['unrelated warning must survive']);
    assert.equal(archiveCalled, false);
    assert.equal(archived.has('session-root'), false);
    for (const id of ['session-root', 'session-child', 'session-grand']) {
      await assert.rejects(stat(join(project, id)));
      assert.ok(detached.includes(id));
    }
    assert.equal((await stat(join(project, 'session-fork'))).isDirectory(), true);
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});

test('rejects cross-site browser requests before touching persistence', async () => {
  let handler;
  let listed = false;
  const ctx = {
    webServer: { register(route) { handler = route.handler; return () => {}; } },
    effect() {},
    get() {},
    emit() {},
    logger: { info() {}, warn() {} },
    sessionPersistence: {
      root: join(tmpdir(), 'dsh-session-delete-no-such-root'),
      async list() { listed = true; return []; },
    },
    sessions: { get() {}, list() { return []; } },
    workspaceRegistry: { list() { return []; } },
  };
  apply(ctx);
  const req = {
    method: 'POST',
    headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example', host: '127.0.0.1:1234' },
    async *[Symbol.asyncIterator]() { yield Buffer.from('{"sessionId":"session-root"}'); },
  };
  let body;
  const res = {
    statusCode: 0,
    setHeader() {},
    end(text) { body = JSON.parse(text); },
  };
  await handler(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(body.reason, 'forbidden');
  assert.equal(listed, false);
});

test('does not report success when a persisted session has no usable location', async () => {
  const snapshot = { header: { id: 'session-unknown', origin: undefined } };
  let handler;
  const ctx = {
    webServer: { register(route) { handler = route.handler; return () => {}; } },
    effect() {},
    get() {},
    emit() {},
    logger: { info() {}, warn() {} },
    sessionPersistence: {
      root: join(tmpdir(), 'dsh-session-delete-no-such-root-2'),
      async list() { return [snapshot]; },
      async stat(id) { return id === snapshot.header.id ? snapshot : undefined; },
    },
    sessions: { get() {}, list() { return []; } },
    workspaceRegistry: { list() { return []; } },
  };
  apply(ctx);
  const req = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield Buffer.from('{"sessionId":"session-unknown"}'); },
  };
  let body;
  const res = {
    statusCode: 0,
    setHeader() {},
    end(text) { body = JSON.parse(text); },
  };
  await handler(req, res);
  assert.equal(res.statusCode, 500);
  assert.equal(body.ok, false);
  assert.equal(body.reason, 'partial');
  assert.equal(body.failed[0].reason, 'no-location');
});

test('rejects a session directory that resolves outside the sessions root', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-session-delete-link-'));
  const root = join(base, 'sessions');
  const project = join(root, 'project');
  const outside = join(base, 'outside');
  const id = 'session-linked';
  const outsideDir = join(outside, id);
  await mkdir(project, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  const outsideFile = join(outsideDir, 'session.v4.jsonl.zstd');
  await writeFile(outsideFile, 'keep');
  await symlink(outside, join(project, 'link'));
  const snapshot = { header: { id, origin: undefined }, location: { kind: 'jsonl', path: join(project, 'link', id, 'session.v4.jsonl.zstd') } };
  let handler;
  const ctx = {
    webServer: { register(route) { handler = route.handler; return () => {}; } },
    effect() {},
    get() {},
    emit() {},
    logger: { info() {}, warn() {} },
    sessionPersistence: { root, async list() { return [snapshot]; }, async stat() { return snapshot; } },
    sessions: { get() {}, list() { return []; } },
    workspaceRegistry: { list() { return []; } },
  };
  apply(ctx);
  const req = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ sessionId: id })); },
  };
  let body;
  const res = { statusCode: 0, setHeader() {}, end(text) { body = JSON.parse(text); } };
  try {
    await handler(req, res);
    assert.equal(res.statusCode, 500);
    assert.equal(body.failed[0].reason, 'unsafe-path');
    assert.equal((await stat(outsideFile)).isFile(), true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
