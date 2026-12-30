import test from 'node:test';
import assert from 'node:assert/strict';
import {renderReport} from '../src/report.mjs';

test('渲染标题、表头与行', () => {
  const md = renderReport({title: '验收', summary: '摘要', columns: ['项', '值'], rows: [['AC-01', 'pass'], ['备注', 'a|b']]});
  assert.match(md, /# 验收/);
  assert.match(md, /\| AC-01 \| pass \|/);
  assert.match(md, /a\\\|b/);
});
