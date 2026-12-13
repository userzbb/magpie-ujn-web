import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  buildSession,
  deleteSession,
  identityFromToken,
  listSessions,
  newSessionId,
  readSession,
  sessionsDir,
  touchSession,
  validateSession,
  writeSession,
} from '../lib/session.mjs';
import { makeToken, sessionInput, TEST_TOKEN } from './helpers/fake-upstream.mjs';

const dirs = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ujn-web-session-'));
  dirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_700_000_000_000;

function session(overrides = {}) {
  return buildSession({ ...sessionInput(), identity: '123456789', now: NOW, ...overrides });
}

function without(key, overrides = {}) {
  const built = session(overrides);
  delete built[key];
  return built;
}

describe('1. session ids and validation', () => {
  it('generates 32 hex characters', () => {
    assert.match(newSessionId(), /^[0-9a-f]{32}$/);
    assert.notEqual(newSessionId(), newSessionId());
  });

  it('accepts a well-formed session', () => {
    assert.equal(validateSession(session()), true);
  });

  it('rejects a bad id, missing fields, line breaks and impossible timestamps', () => {
    assert.equal(validateSession(session({ id: 'nope' })), false);
    assert.equal(validateSession(without('cookie')), false);
    assert.equal(validateSession(session({ token: '' })), false);
    assert.equal(validateSession(session({ token: 'a\r\nb' })), false);

    const zero = session();
    zero.createdAt = 0;
    assert.equal(validateSession(zero), false);

    const backwards = session();
    backwards.createdAt = 10;
    backwards.lastUsedAt = 5;
    assert.equal(validateSession(backwards), false);

    assert.equal(validateSession(null), false);
  });
});

describe('2. storage', () => {
  it('round-trips a session', () => {
    const dir = tempDir();
    const stored = writeSession(dir, session());
    assert.deepEqual(readSession(dir, stored.id), stored);
    assert.deepEqual(listSessions(dir).map((item) => item.id), [stored.id]);
  });

  it('keeps the file private on POSIX', { skip: process.platform === 'win32' }, () => {
    const dir = tempDir();
    const stored = writeSession(dir, session());
    const mode = fs.statSync(path.join(sessionsDir(dir), `${stored.id}.json`)).mode & 0o777;
    assert.equal(mode, 0o600);
  });

  it('leaves no temporary file behind', () => {
    const dir = tempDir();
    writeSession(dir, session());
    const names = fs.readdirSync(sessionsDir(dir));
    assert.equal(names.filter((name) => name.endsWith('.tmp')).length, 0);
  });

  it('refuses to store an invalid session and an invalid id', () => {
    const dir = tempDir();
    assert.throws(() => writeSession(dir, session({ id: '../escape' })));
    assert.throws(() => writeSession(dir, { ...session(), token: '' }));
    assert.equal(readSession(dir, '../escape'), null);
  });

  it('returns null for a missing or corrupt file', () => {
    const dir = tempDir();
    assert.equal(readSession(dir, 'b'.repeat(32)), null);
    const stored = writeSession(dir, session());
    fs.writeFileSync(path.join(sessionsDir(dir), `${stored.id}.json`), '{not json');
    assert.equal(readSession(dir, stored.id), null);
  });

  it('touches lastUsedAt without going below createdAt', () => {
    const dir = tempDir();
    const stored = writeSession(dir, session());
    const touched = touchSession(dir, stored.id, stored.createdAt + 5000);
    assert.equal(touched.lastUsedAt, stored.createdAt + 5000);
    const older = touchSession(dir, stored.id, 1);
    assert.equal(older.lastUsedAt, stored.createdAt);
  });

  it('deletes a session', () => {
    const dir = tempDir();
    const stored = writeSession(dir, session());
    assert.equal(deleteSession(dir, stored.id), true);
    assert.equal(readSession(dir, stored.id), null);
    assert.equal(deleteSession(dir, 'c'.repeat(32)), true);
  });
});

describe('3. identity', () => {
  it('reads the user id out of the token payload', () => {
    assert.equal(identityFromToken(makeToken('abc-123')), 'abc-123');
  });

  it('falls back to a stable fingerprint for an opaque token', () => {
    const opaque = 'not.a.jwt';
    const first = identityFromToken(opaque);
    assert.match(first, /^token-[0-9a-f]{12}$/);
    assert.equal(identityFromToken(opaque), first);
  });

  it('never leaks the token into the identity', () => {
    const opaque = crypto.randomBytes(24).toString('base64url');
    assert.ok(!identityFromToken(opaque).includes(opaque));
  });

  it('builds a session with sane defaults', () => {
    const built = session({ id: undefined, identity: undefined });
    assert.match(built.id, /^[0-9a-f]{32}$/);
    assert.equal(built.identity, '123456789');
    assert.equal(built.createdAt, built.lastUsedAt);
    assert.equal(built.lastVerifiedAt, built.createdAt);
  });
});
