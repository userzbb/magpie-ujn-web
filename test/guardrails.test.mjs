import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { RULES, checkGuardrails } from '../scripts/check-guardrails.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = path.join(REPO_ROOT, 'scripts', 'check-guardrails.mjs');

const RULE_IDS = [
  'no-external-or-bare-imports',
  'layer-boundary',
  'closed-package-files-graph',
  'unix-shebang-lf',
];

/** Throwaway repo under the OS temp dir, removed again after `fn` returns. */
function withRepo(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ujn-guardrails-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(dir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

const pkg = (files, extra = {}) =>
  `${JSON.stringify({ name: 'fixture', version: '0.0.0', type: 'module', files, ...extra }, null, 2)}\n`;

function onlyRule(result, ruleId) {
  assert.equal(result.ok, false);
  assert.ok(result.violations.length > 0, `expected at least one ${ruleId} violation`);
  for (const violation of result.violations) {
    assert.equal(violation.rule, ruleId, `unexpected rule in ${JSON.stringify(violation)}`);
    assert.ok(violation.file && violation.message && violation.fix, 'violation needs file/message/fix');
    assert.ok(Number.isInteger(violation.line) && violation.line >= 1, 'violation needs a 1-based line');
  }
}

test('RULES exposes exactly the four guardrails', () => {
  assert.deepEqual(
    RULES.map((rule) => rule.id),
    RULE_IDS,
  );
  for (const rule of RULES) assert.ok(rule.description.length > 0);
});

test('the real repository satisfies every guardrail', () => {
  const result = checkGuardrails({ rootDir: REPO_ROOT });
  assert.deepEqual(result.violations, []);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.rules.map((rule) => rule.id),
    RULE_IDS,
  );
  assert.ok(result.checkedFiles.includes('package.json'));
});

test('CLI reports the real repository as clean and --json is machine readable', () => {
  const run = spawnSync(process.execPath, [CHECKER, '--json'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.violations, []);
  assert.deepEqual(
    parsed.rules.map((rule) => rule.id),
    RULE_IDS,
  );
});

test('no-external-or-bare-imports: bare, external and require() specifiers fire', () => {
  withRepo(
    {
      'package.json': pkg(['index.mjs', 'lib/', 'scripts/']),
      'index.mjs': [
        "import fs from 'fs';",
        "import { join } from 'node:path';",
        "const lazy = await import('lodash');",
        "const legacy = require('https://example.com/x.js');",
        "export { join };",
        '',
      ].join('\n'),
      'lib/a.mjs': "import sqlite from 'bun:sqlite';\nexport default sqlite;\n",
      'scripts/tool.mjs': "export * from '../lib/a.mjs';\n",
    },
    (dir) => {
      const result = checkGuardrails({ rootDir: dir });
      onlyRule(result, 'no-external-or-bare-imports');
      assert.equal(result.violations.length, 4);
      const messages = result.violations.map((v) => v.message).join('\n');
      for (const spec of ['"fs"', '"lodash"', '"https://example.com/x.js"', '"bun:sqlite"']) {
        assert.ok(messages.includes(spec), `expected a violation for ${spec}`);
      }
      assert.deepEqual(
        result.violations.map((v) => v.file).sort(),
        ['index.mjs', 'index.mjs', 'index.mjs', 'lib/a.mjs'],
      );
    },
  );
});

test('the scanner ignores specifiers inside comments, strings, templates and regex literals', () => {
  withRepo(
    {
      'package.json': pkg(['index.mjs']),
      'index.mjs': [
        "// import fs from 'fs';",
        "/* import 'lodash'; require('fs') */",
        "const text = \"import 'lodash'\";",
        "const re = /import 'fs'/;",
        'const label = `import \'fs\' ${text}`;',
        "const other = 'require(\"fs\")';",
        'export { text, re, label, other };',
        '',
      ].join('\n'),
    },
    (dir) => {
      const result = checkGuardrails({ rootDir: dir });
      assert.deepEqual(result.violations, []);
      assert.equal(result.ok, true);
    },
  );
});

test('layer-boundary: lib/, index.mjs, scripts/ and repo-root edges fire', () => {
  withRepo(
    {
      'package.json': pkg(['index.mjs', 'lib/', 'scripts/', 'test/']),
      'index.mjs': "import './scripts/tool.mjs';\n",
      'lib/a.mjs': "import '../index.mjs';\nimport '../../outside.mjs';\n",
      'scripts/tool.mjs': "import '../test/helper.mjs';\n",
      'test/helper.mjs': 'export const helper = 1;\n',
    },
    (dir) => {
      const result = checkGuardrails({ rootDir: dir });
      onlyRule(result, 'layer-boundary');
      assert.equal(result.violations.length, 4);
      const where = result.violations.map((v) => `${v.file}:${v.line}`);
      assert.deepEqual(where.sort(), ['index.mjs:1', 'lib/a.mjs:1', 'lib/a.mjs:2', 'scripts/tool.mjs:1']);
    },
  );
});

test('closed-package-files-graph: a relative import of a shipped file is not shipped', () => {
  withRepo(
    {
      'package.json': pkg(['index.mjs', 'lib/a.mjs']),
      'index.mjs': "import './lib/a.mjs';\n",
      'lib/a.mjs': "import './b.mjs';\n",
      'lib/b.mjs': 'export const b = 1;\n',
    },
    (dir) => {
      const result = checkGuardrails({ rootDir: dir });
      onlyRule(result, 'closed-package-files-graph');
      assert.equal(result.violations.length, 1);
      assert.equal(result.violations[0].file, 'lib/a.mjs');
      assert.ok(result.violations[0].message.includes('lib/b.mjs'));
    },
  );
});

test('closed-package-files-graph: dependencies and devDependencies must be empty', () => {
  withRepo(
    {
      'package.json': pkg(['index.mjs'], {
        dependencies: { lodash: '^4.17.21' },
        devDependencies: {},
      }),
      'index.mjs': 'export const x = 1;\n',
    },
    (dir) => {
      const result = checkGuardrails({ rootDir: dir });
      onlyRule(result, 'closed-package-files-graph');
      assert.equal(result.violations.length, 1);
      assert.equal(result.violations[0].file, 'package.json');
      assert.ok(result.violations[0].message.includes('dependencies'));
    },
  );
});

test('closed-package-files-graph: every "files" entry must exist on disk', () => {
  withRepo(
    {
      'package.json': pkg(['index.mjs', 'lib/missing.mjs']),
      'index.mjs': 'export const x = 1;\n',
    },
    (dir) => {
      const result = checkGuardrails({ rootDir: dir });
      onlyRule(result, 'closed-package-files-graph');
      assert.equal(result.violations.length, 1);
      assert.ok(result.violations[0].message.includes('lib/missing.mjs'));
    },
  );
});

test('closed-package-files-graph: shipped secrets and databases fire', () => {
  withRepo(
    {
      'package.json': pkg(['index.mjs', 'lib/']),
      'index.mjs': "import './lib/a.mjs';\n",
      'lib/a.mjs': 'export const a = 1;\n',
      'lib/.env': 'TOKEN=1\n',
      'lib/session.db': 'sqlite\n',
      'lib/my-secret-notes.md': 'nope\n',
    },
    (dir) => {
      const result = checkGuardrails({ rootDir: dir });
      onlyRule(result, 'closed-package-files-graph');
      assert.deepEqual(
        result.violations.map((v) => v.file).sort(),
        ['lib/.env', 'lib/my-secret-notes.md', 'lib/session.db'],
      );
    },
  );
});

test('unix-shebang-lf: CR characters in sources and workflows fire', () => {
  withRepo(
    {
      'package.json': pkg(['index.mjs', 'lib/', 'scripts/']),
      'index.mjs': "import './lib/a.mjs';\r\nexport const x = 1;\r\n",
      'lib/a.mjs': 'export const a = 1;\n',
      'scripts/tool.mjs': "export * from '../lib/a.mjs';\r\n",
      '.github/workflows/ci.yml': 'name: ci\r\non: push\r\n',
    },
    (dir) => {
      const result = checkGuardrails({ rootDir: dir });
      onlyRule(result, 'unix-shebang-lf');
      assert.deepEqual(
        result.violations.map((v) => v.file).sort(),
        ['.github/workflows/ci.yml', 'index.mjs', 'scripts/tool.mjs'],
      );
    },
  );
});

test('missing entry points and directories are skipped instead of failing', () => {
  // No index.mjs, no lib/, no scripts/, no workflows: nothing to scan, nothing to fail.
  withRepo({ 'package.json': pkg([]) }, (dir) => {
    const result = checkGuardrails({ rootDir: dir });
    assert.deepEqual(result.violations, []);
    assert.equal(result.ok, true);
    assert.deepEqual(result.checkedFiles, ['package.json']);
  });
});
