/**
 * 多供应商 API 预设目录回归（离线、无外网）：
 *   - 预设数量 ≥ 36（当前 36），id 唯一且合法；
 *   - 覆盖 openai-compatible / anthropic-messages / gemini / ollama 四种协议；
 *   - 远端预设必须 https，本地预设必须 127.0.0.1/localhost；
 *   - 默认模型必须在候选模型列表中；环境变量名非空且格式合法；
 *   - 汇总、按 id 查询、关键词搜索与 payload 一致性；
 *   - 编排器默认通道 opencode-go 的默认模型为 deepseek-v4.1-flash。
 */
import assert from 'node:assert/strict';
import {
  API_PRESETS,
  API_PRESET_PROTOCOLS,
  getApiPreset,
  listApiPresets,
  listApiPresetsPayload,
  searchApiPresets,
  summarizeApiPresets,
} from '../src/engines/api-presets.ts';

function main(): void {
  // 1) 数量与唯一性
  assert.ok(API_PRESETS.length >= 36, `API 预设至少 36 个，当前 ${API_PRESETS.length}`);
  assert.equal(new Set(API_PRESETS.map(p => p.id)).size, API_PRESETS.length, '预设 id 必须唯一');
  assert.equal(listApiPresets().length, API_PRESETS.length);

  // 2) 每个预设的字段约束
  const seenProtocols = new Set<string>();
  for (const preset of API_PRESETS) {
    assert.match(preset.id, /^[a-z0-9][a-z0-9-]{1,40}$/, `id 非法：${preset.id}`);
    assert.ok(preset.name.trim().length >= 2, `${preset.id}: name 缺失`);
    assert.ok(
      API_PRESET_PROTOCOLS.includes(preset.protocol),
      `${preset.id}: protocol 非法 ${preset.protocol}`,
    );
    seenProtocols.add(preset.protocol);
    if (preset.region === '本地') {
      assert.match(
        preset.baseUrl,
        /^http:\/\/(?:127\.0\.0\.1|localhost):\d+\//,
        `${preset.id}: 本地预设 baseUrl 应指向回环地址`,
      );
    } else {
      assert.match(preset.baseUrl, /^https:\/\//, `${preset.id}: 远端预设必须使用 HTTPS`);
    }
    assert.ok(Array.isArray(preset.envKeys), `${preset.id}: envKeys 必须是数组`);
    for (const key of preset.envKeys) {
      assert.match(key, /^[A-Z][A-Z0-9_]{2,}$/, `${preset.id}: 环境变量名非法 ${key}`);
    }
    assert.ok(preset.models.length >= 1, `${preset.id}: 至少一个候选模型`);
    const modelIds = preset.models.map(m => m.id);
    assert.equal(new Set(modelIds).size, modelIds.length, `${preset.id}: 候选模型重复`);
    assert.ok(
      modelIds.includes(preset.defaultModel),
      `${preset.id}: 默认模型 ${preset.defaultModel} 不在候选列表中`,
    );
    for (const model of preset.models) {
      assert.ok(['strong', 'balanced', 'fast'].includes(model.tier), `${preset.id}: tier 非法`);
      assert.ok(model.label.trim().length >= 1, `${preset.id}: 模型 ${model.id} 缺少说明`);
    }
    assert.ok(['国内', '国际', '本地'].includes(preset.region), `${preset.id}: region 非法`);
    assert.ok(preset.tags.length >= 1 && preset.tags.length <= 6, `${preset.id}: tags 数量异常`);
    assert.ok(preset.notes.trim().length >= 4, `${preset.id}: notes 缺失`);
  }

  // 3) 协议覆盖
  for (const protocol of API_PRESET_PROTOCOLS) {
    assert.ok(seenProtocols.has(protocol), `缺少协议 ${protocol} 的预设`);
  }

  // 4) 汇总
  const summary = summarizeApiPresets();
  assert.equal(summary.total, API_PRESETS.length);
  assert.equal(summary.local, API_PRESETS.filter(p => p.region === '本地').length);
  assert.ok(summary.local >= 3, '至少 3 个本地推理预设');
  const protocolSum = Object.values(summary.protocols).reduce((a, b) => a + b, 0);
  assert.equal(protocolSum, summary.total);
  assert.equal(summary.models, API_PRESETS.reduce((acc, p) => acc + p.models.length, 0));
  assert.ok(summary.models >= 85, `候选模型总数应形成目录规模（当前 ${summary.models}）`);
  assert.equal(summary.protocols['openai-compatible'] >= 20, true);

  // 5) 按 id 查询 + 默认通道
  const opencode = getApiPreset('opencode-go');
  assert.ok(opencode, '应存在 opencode-go 预设');
  assert.equal(opencode.defaultModel, 'deepseek-v4.1-flash', '编排器默认通道的默认模型为 deepseek-v4.1-flash');
  assert.equal(getApiPreset('DEEPSEEK')?.id, 'deepseek', 'id 查询应忽略大小写');
  assert.equal(getApiPreset('no-such-preset'), undefined);

  // 6) 关键词搜索
  assert.equal(searchApiPresets('').length, API_PRESETS.length);
  const local = searchApiPresets('本地');
  assert.ok(local.length >= 3, '搜索「本地」应返回本地预设');
  assert.ok(local.every(p => p.region === '本地'));
  const anthropic = searchApiPresets('anthropic');
  assert.ok(anthropic.some(p => p.id === 'anthropic'));
  assert.ok(anthropic.some(p => p.id === 'openrouter'), '聚合网关的模型说明也应被搜索命中');
  const byModel = searchApiPresets('qwen3-coder-plus');
  assert.ok(byModel.some(p => p.id === 'dashscope'));
  assert.equal(searchApiPresets('zzz-不存在的词').length, 0);

  // 7) payload 与函数一致
  const payload = listApiPresetsPayload();
  assert.equal(payload.presets.length, API_PRESETS.length);
  assert.deepEqual(payload.summary, summary);

  console.log(
    `[PASS] api-presets: ${API_PRESETS.length} 个预设 / ${summary.models} 个候选模型 / 协议 ${API_PRESET_PROTOCOLS.join('·')}（本地 ${summary.local}）· 字段约束 · 查询 · 搜索 · payload 一致`,
  );
}

main();
