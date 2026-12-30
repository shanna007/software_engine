import assert from 'node:assert/strict';
import {loadRoleDefinition, resolveOrchestrationRole} from '../src/engines/agent-prompt.ts';

function roleNode(title: string) {
  return {
    code: 'P2.UIUX', title, description: '', kind: 'task' as const,
    assignedRole: 'worker' as const, outputContract: '', fileScope: ['src/**'],
  };
}

assert.equal(resolveOrchestrationRole(roleNode('视觉设计与交互规范')), 'uiux');
assert.equal(resolveOrchestrationRole(roleNode('用户体验与页面信息架构')), 'uiux');
assert.equal(resolveOrchestrationRole(roleNode('前端页面组件实现')), 'frontend');
assert.equal(resolveOrchestrationRole(roleNode('真实浏览器与视觉验收')), 'browser-qa');
assert.equal(resolveOrchestrationRole({...roleNode('任意任务'), role: 'uiux'}), 'uiux');
assert.match(loadRoleDefinition('uiux').content, /design tokens/);
assert.match(loadRoleDefinition('browser-qa').content, /unverified/);
console.log('UI/UX role routing and definition checks passed.');
