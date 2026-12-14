import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openInBrowser, openerCommand } from '../lib/open-browser.mjs';

const URL = 'http://one.ujn.edu.cn/up/view?m=up#act=up/appstore/applist';

describe('1. opener commands', () => {
  it('uses the system default browser on each platform', () => {
    assert.deepEqual(openerCommand(URL, 'win32'), { command: 'cmd', args: ['/c', 'start', '', URL] });
    assert.deepEqual(openerCommand(URL, 'darwin'), { command: 'open', args: [URL] });
    assert.deepEqual(openerCommand(URL, 'linux'), { command: 'xdg-open', args: [URL] });
  });

  it('refuses anything but a plain http(s) URL', () => {
    assert.equal(openerCommand('', 'linux'), null);
    assert.equal(openerCommand('file:///C:/Windows/system32/calc.exe', 'win32'), null);
    assert.equal(openerCommand('https://example.com/?a=1&calc', 'win32'), null);
    assert.equal(openerCommand('https://example.com/"x"', 'linux'), null);
    assert.equal(openerCommand('javascript:alert(1)', 'darwin'), null);
  });
});

describe('2. opening', () => {
  it('starts the opener detached and returns true', () => {
    const calls = [];
    const spawnFn = (command, args, options) => {
      calls.push({ command, args, options });
      return { unref() {} };
    };
    assert.equal(openInBrowser(URL, { platform: 'win32', spawnFn }), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, 'cmd');
    assert.deepEqual(calls[0].args, ['/c', 'start', '', URL]);
    assert.equal(calls[0].options.detached, true);
  });

  it('reports false when the opener fails or nothing can be opened', () => {
    const failing = () => {
      throw new Error('no opener');
    };
    assert.equal(openInBrowser(URL, { platform: 'linux', spawnFn: failing }), false);
    assert.equal(openInBrowser('not a url', { platform: 'linux', spawnFn: failing }), false);
  });
});
