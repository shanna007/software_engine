import test from 'node:test';
import assert from 'node:assert/strict';
import {validateField, validateForm} from '../src/validate.mjs';

test('字段校验', () => {
  assert.equal(validateField('email', 'a@b.co'), null);
  assert.equal(validateField('email', 'bad'), '邮箱格式不正确');
  assert.equal(validateField('nickname', 'x'), '昵称长度 2-20');
});
test('表单校验聚合', () => {
  assert.deepEqual(validateForm({email: 'a@b.co', nickname: '小明'}), {});
  assert.deepEqual(Object.keys(validateForm({})), ['email', 'nickname']);
});
