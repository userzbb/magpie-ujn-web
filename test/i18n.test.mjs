import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { labelFields, messageFields, resolveLocale, t, withLocale } from '../lib/i18n.mjs';

const dirs = [];
function tempDir(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ujn-web-locale-'));
  dirs.push(dir);
  if (settings) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
  return dir;
}
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe('1. language', () => {
  it('is Chinese by default', () => {
    assert.equal(resolveLocale(tempDir()), 'zh');
    assert.equal(resolveLocale(tempDir({ theme: 'dark' })), 'zh');
    assert.equal(resolveLocale(undefined), 'zh');
  });

  it('stays Chinese when Magpie follows the system language', () => {
    assert.equal(resolveLocale(tempDir({ lang: 'system' })), 'zh');
  });

  it('follows a language Magpie names', () => {
    assert.equal(resolveLocale(tempDir({ lang: 'en' })), 'en');
    assert.equal(resolveLocale(tempDir({ lang: 'zh-CN' })), 'zh-CN');
  });

  it('shows the Chinese text by default and English on request', () => {
    assert.equal(t('English', '中文'), '中文');
    assert.equal(withLocale('en', () => t('English', '中文')), 'English');
  });
});

describe('2. labels', () => {
  it('default to Chinese and offer both languages to the host', () => {
    assert.deepEqual(labelFields('Sign in', '登录'), { label: '登录', labels: { en: 'Sign in', zh: '登录' } });
    assert.deepEqual(messageFields('Paste', '粘贴'), { message: '粘贴', messages: { en: 'Paste', zh: '粘贴' } });
  });
});
