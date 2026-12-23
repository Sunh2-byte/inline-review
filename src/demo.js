'use strict';

const { entry, payload } = require('./core');

// The read-only command uses synthetic files and never reads the workspace.
function sample() {
  const client = [
    'export function requestOptions() {',
    '  return {',
    '    timeoutMs: 3000,',
    '    cache: true,',
    '    retries: 2,',
    '  };',
    '}',
    '',
  ].join('\n');
  return payload([
    entry('client/options.js', client,
      client.replace('timeoutMs: 3000', 'timeoutMs: 5000').replace('retries: 2', 'retries: 3')),
    entry('tests/options.test.js', 'assert.equal(options.retries, 2);\n',
      'assert.equal(options.retries, 3);\n'),
    entry('docs/options.md', '# 请求设置\n\n默认超时 3 秒。\n',
      '# 请求设置\n\n默认超时 5 秒。\n最多重试 3 次。\n'),
  ], 'demo');
}

module.exports = { sample };
