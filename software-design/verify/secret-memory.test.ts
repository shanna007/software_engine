import assert from 'node:assert/strict';
import {existsSync, mkdtempDisposableSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {HostSecretVault} from '../../workflow-orchestrator/src/server/secret-vault.ts';
import {createOrchestratorRuntime} from '../../workflow-orchestrator/src/server/runtime.ts';

test('memory keys never enter persistence, mask old values, clear for this run and disappear on restart', () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'memory-key-'));
  const path = join(temp.path, 'secrets.json');
  const vault = new HostSecretVault(path);
  vault.setApiKey('deepseek', 'fake-memory-only', 'memory');
  assert.equal(existsSync(path), false);
  vault.setApiKey('openai', 'fake-other-persistent');
  assert.doesNotMatch(readFileSync(path, 'utf8'), /fake-memory-only/);
  assert.equal(new HostSecretVault(path).getRawApiKey('deepseek'), null);
  vault.setApiKey('deepseek', 'fake-old-persistent');
  vault.setApiKey('deepseek', 'fake-new-memory', 'memory');
  assert.equal(vault.getRawApiKey('deepseek'), 'fake-new-memory');
  vault.setApiKey('openai', 'fake-next-persistent');
  assert.doesNotMatch(readFileSync(path, 'utf8'), /fake-new-memory/);
  assert.equal(vault.getRawApiKey('deepseek'), 'fake-new-memory');
  assert.doesNotMatch(JSON.stringify(vault.getKeyStatus('deepseek')), /fake|memory/);
  vault.setApiKey('deepseek', '', 'memory');
  assert.equal(vault.getRawApiKey('deepseek'), null);
  assert.equal(new HostSecretVault(path).getRawApiKey('deepseek'), 'fake-old-persistent');
  vault.setApiKey('deepseek', '');
  assert.equal(new HostSecretVault(path).getRawApiKey('deepseek'), null);
  assert.doesNotMatch(readFileSync(path, 'utf8'), /fake-old-persistent|fake-new-memory|fake-memory-only/);
  assert.equal(new HostSecretVault(path).getRawApiKey('openai'), 'fake-next-persistent');
});

test('provider HTTP endpoint accepts memory mode without leaking keys into database or responses', async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), 'memory-key-http-'));
  const runtime = await createOrchestratorRuntime({dataDir: temp.path, seedSample: false});
  const post = async (provider: string, body: unknown) => {
    const response = await fetch(`${runtime.baseUrl}/api/providers/${provider}/secret`, {method: 'POST',
      headers: {Authorization: `Bearer ${runtime.sessionToken}`, 'Content-Type': 'application/json'},
      body: JSON.stringify(body)});
    return {status: response.status, text: await response.text()};
  };
  try {
    const response = await post('deepseek', {apiKey: 'fake-api-memory-secret', storage: 'memory'});
    assert.equal(response.status, 200);
    assert.doesNotMatch(response.text, /fake-api-memory-secret/);
    assert.equal(existsSync(join(temp.path, 'secrets.json')), false);
    assert.equal(runtime.vault.getRawApiKey('deepseek'), 'fake-api-memory-secret');
    assert.equal((await post('openai', {apiKey: 'fake-api-persistent'})).status, 200);
    assert.doesNotMatch(readFileSync(join(temp.path, 'secrets.json'), 'utf8'), /fake-api-memory-secret/);
    assert.equal((await post('deepseek', {apiKey: 'fake-rejected-secret', storage: 'invalid'})).status, 400);
    assert.equal(runtime.vault.getRawApiKey('deepseek'), 'fake-api-memory-secret');
    runtime.store.db.exec('PRAGMA wal_checkpoint(FULL)');
    assert.equal(readFileSync(join(temp.path, 'orchestrator.sqlite')).includes(Buffer.from('fake-api-memory-secret')), false);
    assert.equal((await post('deepseek', {apiKey: '', storage: 'memory'})).status, 200);
    assert.equal(runtime.vault.getRawApiKey('deepseek'), null);
  } finally {await runtime.stop();}
});
