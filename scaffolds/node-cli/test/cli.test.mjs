import test from 'node:test';
import assert from 'node:assert/strict';
import {greet, parseArgs} from '../src/cli.mjs';

test('默认参数与问候', () => {
  assert.equal(greet('world'), 'Hello, world!');
});

test('--shout 转大写', () => {
  const opts = parseArgs(['--name', 'Ada', '--shout']);
  assert.deepEqual(opts, {name: 'Ada', shout: true});
  assert.equal(greet(opts.name, opts.shout), 'HELLO, ADA!');
});
