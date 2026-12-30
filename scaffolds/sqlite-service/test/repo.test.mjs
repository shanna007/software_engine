import test from 'node:test';
import assert from 'node:assert/strict';
import {addItem, listItems, openRepo} from '../src/repo.mjs';

test('建表、插入与查询', () => {
  const db = openRepo();
  try {
    addItem(db, '二手书');
    addItem(db, '台灯');
    assert.deepEqual(listItems(db).map(i => i.name), ['二手书', '台灯']);
    assert.throws(() => addItem(db, '二手书'));
  } finally { db.close(); }
});
