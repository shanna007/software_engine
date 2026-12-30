import test from 'node:test';
import assert from 'node:assert/strict';
import {createSessionStore} from '../src/session.mjs';

test('签发、校验、撤销与过期', () => {
  let clock = 1_000_000;
  const store = createSessionStore({secret: 's3cret', ttlMs: 1000, now: () => clock});
  const token = store.issue('u1');
  assert.deepEqual(store.verify(token), {userId: 'u1'});
  assert.equal(store.verify(token + 'x'), null);
  store.revoke(token);
  assert.equal(store.verify(token), null);
  const fresh = store.issue('u2');
  clock += 2000;
  assert.equal(store.verify(fresh), null);
});
