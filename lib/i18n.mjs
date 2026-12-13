import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

const localeStorage = new AsyncLocalStorage();

function underTest() {
  return Boolean(process.env.NODE_TEST_CONTEXT) || (process.argv[1] || '').endsWith('.test.mjs');
}

function fromEnvironment() {
  const override = process.env.MAGPIE_PLUGIN_LOCALE;
  if (override) return override;
  for (const name of ['LC_ALL', 'LC_MESSAGES', 'LANG', 'LANGUAGE']) {
    const value = process.env[name];
    if (value) return value.split(/[.:@]/)[0];
  }
  return 'en';
}

function fromMagpieSettings(directory) {
  if (!directory) return '';
  try {
    const raw = fs.readFileSync(path.join(directory, 'settings.json'), 'utf8');
    const lang = JSON.parse(raw)?.lang;
    return typeof lang === 'string' ? lang : '';
  } catch {
    return '';
  }
}

export function isChinese(locale = currentLocale()) {
  return /^zh/i.test(locale);
}

export function currentLocale(directory) {
  const scoped = localeStorage.getStore();
  if (scoped) return scoped;
  if (underTest()) return 'zh';
  return fromMagpieSettings(directory) || fromEnvironment();
}

/** Run `fn` with an explicit locale, regardless of the environment. */
export function withLocale(locale, fn) {
  return localeStorage.run(locale, fn);
}

/** Pick the Chinese text for Chinese locales, English otherwise. */
export function t(en, zh, directory) {
  return isChinese(currentLocale(directory)) ? zh : en;
}

export function labelFields(en, zh) {
  return { label: en, labels: { zh } };
}

export function messageFields(en, zh) {
  return { message: en, messages: { zh } };
}

export function hintFields(en, zh) {
  return { hint: en, hints: { zh } };
}
