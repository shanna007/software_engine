import test from 'node:test';
import assert from 'node:assert/strict';
import {loadConfig, parseEnv, redact} from '../src/config.mjs';

test('解析、校验与脱敏', () => {
  const env = parseEnv('# c\nPORT=3000\nAPI_TOKEN=abc\n');
  const cfg = loadConfig({defaults: {APP_NAME: 'demo'}, env, required: ['PORT']});
  assert.deepEqual(cfg, {APP_NAME: 'demo', PORT: '3000', API_TOKEN: 'abc'});
  assert.deepEqual(redact(cfg).API_TOKEN, '***');
  assert.throws(() => loadConfig({env: {}, required: ['PORT']}), /PORT/);
});
