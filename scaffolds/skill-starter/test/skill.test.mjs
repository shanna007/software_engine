import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('技能卡 frontmatter 完整', () => {
  const text = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  assert.ok(text.startsWith('---\n'));
  assert.match(text, /^title: .+$/m);
  assert.match(text, /^category: (pm_plan|backend|frontend|qa|governance)$/m);
  const fences = (text.match(/^---$/gm) || []).length;
  assert.ok(fences >= 2);
});
