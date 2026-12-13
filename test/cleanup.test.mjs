import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import UjnWebPlugin from '../index.mjs';
import { cleanupSessions, MAX_IDLE_MS, pluginInstalled } from '../lib/cleanup.mjs';
import { buildSession, sessionsDir, writeSession } from '../lib/session.mjs';
import { sessionInput } from './helpers/fake-upstream.mjs';

const dirs = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ujn-web-cleanup-'));
  dirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function writePluginsJson(directory, plugins) {
  fs.writeFileSync(path.join(directory, 'plugins.json'), JSON.stringify({ plugins }));
}

function storeSession(dataDir, id, lastUsedAt) {
  const session = buildSession({ ...sessionInput(), id, identity: 'student-1', now: lastUsedAt });
  return writeSession(dataDir, session);
}

describe('1. is the plugin still installed', () => {
  it('assumes yes when Magpie keeps no readable list', () => {
    assert.equal(pluginInstalled(tempDir()), true);
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'plugins.json'), '{not json');
    assert.equal(pluginInstalled(dir), true);
  });

  it('assumes yes for an empty list or a folder spec', () => {
    const empty = tempDir();
    writePluginsJson(empty, []);
    assert.equal(pluginInstalled(empty), true);

    const folder = tempDir();
    writePluginsJson(folder, [{ spec: './my-plugin' }]);
    assert.equal(pluginInstalled(folder), true);
  });

  it('sees this plugin in the list', () => {
    const dir = tempDir();
    writePluginsJson(dir, [{ spec: 'magpie-ujn-web' }]);
    assert.equal(pluginInstalled(dir), true);
  });

  it('sees the plugin gone when only others are listed', () => {
    const dir = tempDir();
    writePluginsJson(dir, [{ spec: 'magpie-other' }, { spec: 'github:someone/else' }]);
    assert.equal(pluginInstalled(dir), false);
  });
});

describe('2. removing the plugin', () => {
  it('deletes every stored campus session', () => {
    const dataDir = tempDir();
    storeSession(dataDir, 'a'.repeat(32), Date.now());
    storeSession(dataDir, 'b'.repeat(32), Date.now());

    const result = cleanupSessions(dataDir, { installed: false });
    assert.deepEqual(result.removed.sort(), ['a'.repeat(32), 'b'.repeat(32)]);
    assert.equal(fs.existsSync(sessionsDir(dataDir)), false);
  });

  it('happens on the next load once the plugin left plugins.json', async () => {
    const directory = tempDir();
    const dataDir = path.join(directory, 'ujn-web');
    storeSession(dataDir, 'c'.repeat(32), Date.now());
    writePluginsJson(directory, [{ spec: 'magpie-other' }]);

    await UjnWebPlugin({ directory }, {});
    assert.equal(fs.existsSync(sessionsDir(dataDir)), false);
  });

  it('keeps sessions while the plugin is installed', async () => {
    const directory = tempDir();
    const dataDir = path.join(directory, 'ujn-web');
    storeSession(dataDir, 'd'.repeat(32), Date.now());
    writePluginsJson(directory, [{ spec: 'magpie-ujn-web' }]);

    await UjnWebPlugin({ directory }, {});
    assert.equal(fs.existsSync(path.join(sessionsDir(dataDir), `${'d'.repeat(32)}.json`)), true);
  });
});

describe('3. idle sessions', () => {
  it('prunes a session unused for more than 30 days and keeps a fresh one', () => {
    const dataDir = tempDir();
    const now = Date.now();
    const idle = storeSession(dataDir, 'e'.repeat(32), now - MAX_IDLE_MS - 1000);
    const fresh = storeSession(dataDir, 'f'.repeat(32), now - 1000);

    const result = cleanupSessions(dataDir, { installed: true, now });
    assert.deepEqual(result.pruned, [idle.id]);
    assert.deepEqual(result.removed, []);
    assert.equal(fs.existsSync(path.join(sessionsDir(dataDir), `${idle.id}.json`)), false);
    assert.equal(fs.existsSync(path.join(sessionsDir(dataDir), `${fresh.id}.json`)), true);
  });

  it('touches nothing when there is no session directory', () => {
    const result = cleanupSessions(tempDir(), { installed: true });
    assert.deepEqual(result, { removed: [], pruned: [] });
  });
});
