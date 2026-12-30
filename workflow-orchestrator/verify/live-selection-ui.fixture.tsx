import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CapabilitiesView} from '../renderer/src/views/CapabilitiesView.tsx';
import {DesignHandoffPanel} from '../renderer/src/components/DesignHandoffPanel.tsx';
import type {DesignRevision} from '../../software-design/src/reviews.ts';
import {DEFAULT_MODEL_PROVIDERS} from '../src/store/schema.ts';

const providers = DEFAULT_MODEL_PROVIDERS.map(p => ({...p, hasApiKey: false, maskedKeyHint: '', updatedAt: ''}));
const memoryPage = renderToStaticMarkup(createElement(CapabilitiesView, {
  lang: 'ZH', capabilities: [], capabilityHealth: [], modelProviders: providers,
  skills: [], mcpServers: [], domainTerms: [], onRefresh: async () => {},
}));
assert.match(memoryPage, /value="memory"/);
assert.match(memoryPage, /仅本次运行 \/ 内存/);
assert.match(memoryPage, /服务重启后恢复原磁盘/);
assert.match(memoryPage, /value="persistent"/);
const snapshot = JSON.parse(readFileSync(new URL('../../software-design/verify/step4-evidence.json', import.meta.url), 'utf8')).confirmedSnapshot as DesignRevision;
const handoffPage = renderToStaticMarkup(createElement(DesignHandoffPanel, {lang: 'ZH', snapshot, onOpenWorkflow: () => {}}));
assert.match(handoffPage, /value="deepseek" selected=""/);
assert.match(handoffPage, /deepseek-flash（失败不回退）/);
assert.match(handoffPage, /value="structural"/);
console.log('[PASS] UI rendering: memory/persistent key choices and formal DeepSeek/structural PM choices');
