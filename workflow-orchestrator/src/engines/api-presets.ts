/**
 * 多供应商 API 预设目录（只读，不含任何密钥）。
 *
 * 汇总主流云厂商、聚合网关与本地推理服务的接入预设：协议类型、Base URL、
 * 环境变量名、默认模型与候选模型。`bpq presets` 与 GET /api/api-presets 共用本目录。
 */
import type {
  ApiPreset,
  ApiPresetListPayload,
  ApiPresetModel,
  ApiPresetProtocol,
} from '../shared/types.ts';

export const API_PRESET_PROTOCOLS: readonly ApiPresetProtocol[] = [
  'openai-compatible',
  'anthropic-messages',
  'gemini',
  'ollama',
];

const strong = (id: string, label: string): ApiPresetModel => ({
  id,
  label,
  tier: 'strong',
});
const balanced = (id: string, label: string): ApiPresetModel => ({
  id,
  label,
  tier: 'balanced',
});
const fast = (id: string, label: string): ApiPresetModel => ({
  id,
  label,
  tier: 'fast',
});

export const API_PRESETS: readonly ApiPreset[] = [
  {
    id: 'opencode-go',
    name: 'OpenCode Go（订阅直连）',
    protocol: 'openai-compatible',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    envKeys: ['OPENCODE_GO_API_KEY'],
    defaultModel: 'deepseek-v4.1-flash',
    models: [
      fast('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash（编排默认主力）'),
      strong('deepseek-v4-pro', 'DeepSeek V4 Pro（强推理）'),
    ],
    region: '国际',
    tags: ['默认通道', '订阅'],
    notes: '编排器默认通道；当前默认模型为 deepseek-v4.1-flash。',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    envKeys: ['DEEPSEEK_API_KEY'],
    defaultModel: 'deepseek-v4.1-flash',
    models: [
      fast('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'),
      strong('deepseek-v4-pro', 'DeepSeek V4 Pro'),
      strong('deepseek-reasoner', 'DeepSeek Reasoner'),
    ],
    region: '国内',
    tags: ['直连'],
    notes: '官方 OpenAI 兼容端点，适合作为备用直连通道。',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    envKeys: ['OPENAI_API_KEY'],
    defaultModel: 'gpt-5',
    models: [
      strong('gpt-5', 'GPT-5'),
      fast('gpt-5-mini', 'GPT-5 Mini'),
      balanced('gpt-4.1', 'GPT-4.1'),
    ],
    region: '国际',
    tags: ['直连', '工具调用'],
    notes: '也适用于任何 OpenAI 兼容网关（修改 Base URL 即可）。',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1',
    envKeys: ['ANTHROPIC_API_KEY'],
    defaultModel: 'claude-sonnet-4-5',
    models: [
      strong('claude-opus-4-6', 'Claude Opus 4.6'),
      balanced('claude-sonnet-4-5', 'Claude Sonnet 4.5'),
      fast('claude-haiku-4-5', 'Claude Haiku 4.5'),
    ],
    region: '国际',
    tags: ['Messages 协议', '长上下文'],
    notes: '使用 Anthropic Messages 协议，不走 OpenAI 兼容层。',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    defaultModel: 'gemini-2.5-pro',
    models: [
      strong('gemini-2.5-pro', 'Gemini 2.5 Pro'),
      fast('gemini-2.5-flash', 'Gemini 2.5 Flash'),
    ],
    region: '国际',
    tags: ['Gemini 协议', '多模态'],
    notes: '使用 Gemini generateContent 协议；密钥可用 GEMINI_API_KEY 或 GOOGLE_API_KEY。',
  },
  {
    id: 'azure-openai',
    name: 'Azure OpenAI',
    protocol: 'openai-compatible',
    baseUrl: 'https://{resource}.openai.azure.com/openai/deployments',
    envKeys: ['AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_ENDPOINT'],
    defaultModel: 'gpt-5',
    models: [
      strong('gpt-5', 'GPT-5（部署名）'),
      fast('gpt-5-mini', 'GPT-5 Mini（部署名）'),
    ],
    region: '国际',
    tags: ['企业', '部署名'],
    notes: '把 {resource} 换成资源名，模型 ID 填部署名。',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter 聚合网关',
    protocol: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKeys: ['OPENROUTER_API_KEY'],
    defaultModel: 'openai/gpt-5',
    models: [
      strong('openai/gpt-5', 'OpenAI GPT-5'),
      balanced('anthropic/claude-sonnet-4.5', 'Claude Sonnet 4.5'),
      balanced('deepseek/deepseek-chat', 'DeepSeek Chat'),
      balanced('google/gemini-2.5-pro', 'Gemini 2.5 Pro'),
    ],
    region: '国际',
    tags: ['聚合网关', '多模型'],
    notes: '一个密钥路由多家模型，适合做降级与比价。',
  },
  {
    id: 'groq',
    name: 'Groq 高速推理',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKeys: ['GROQ_API_KEY'],
    defaultModel: 'llama-3.3-70b-versatile',
    models: [
      balanced('llama-3.3-70b-versatile', 'Llama 3.3 70B'),
      strong('gpt-oss-120b', 'GPT-OSS 120B'),
      fast('qwen3-32b', 'Qwen3 32B'),
    ],
    region: '国际',
    tags: ['低延迟'],
    notes: '低延迟推理，适合高频小任务。',
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    envKeys: ['MISTRAL_API_KEY'],
    defaultModel: 'mistral-large-latest',
    models: [
      strong('mistral-large-latest', 'Mistral Large'),
      balanced('mistral-medium-latest', 'Mistral Medium'),
      balanced('codestral-latest', 'Codestral'),
    ],
    region: '国际',
    tags: ['欧洲', '代码'],
    notes: 'Codestral 适合代码补全类切片。',
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.x.ai/v1',
    envKeys: ['XAI_API_KEY'],
    defaultModel: 'grok-4',
    models: [
      strong('grok-4', 'Grok 4'),
      fast('grok-3-mini', 'Grok 3 Mini'),
    ],
    region: '国际',
    tags: ['直连'],
    notes: 'OpenAI 兼容接口。',
  },
  {
    id: 'together',
    name: 'Together AI',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.together.xyz/v1',
    envKeys: ['TOGETHER_API_KEY'],
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: [
      balanced('deepseek-ai/DeepSeek-V3', 'DeepSeek V3'),
      balanced('meta-llama/Llama-3.3-70B-Instruct-Turbo', 'Llama 3.3 70B Turbo'),
      balanced('Qwen/Qwen2.5-Coder-32B-Instruct', 'Qwen2.5 Coder 32B'),
    ],
    region: '国际',
    tags: ['开源模型托管'],
    notes: '开源权重模型托管平台。',
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    envKeys: ['FIREWORKS_API_KEY'],
    defaultModel: 'accounts/fireworks/models/deepseek-v3',
    models: [
      balanced('accounts/fireworks/models/deepseek-v3', 'DeepSeek V3'),
      balanced('accounts/fireworks/models/qwen2p5-coder-32b-instruct', 'Qwen2.5 Coder 32B'),
    ],
    region: '国际',
    tags: ['开源模型托管', '低延迟'],
    notes: '模型 ID 采用 accounts/fireworks/models/ 前缀。',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.perplexity.ai',
    envKeys: ['PERPLEXITY_API_KEY'],
    defaultModel: 'sonar-pro',
    models: [
      strong('sonar-pro', 'Sonar Pro'),
      fast('sonar', 'Sonar'),
    ],
    region: '国际',
    tags: ['联网检索'],
    notes: '联网检索增强，适合资料调研类任务。',
  },
  {
    id: 'cohere',
    name: 'Cohere',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    envKeys: ['COHERE_API_KEY'],
    defaultModel: 'command-a-03-2025',
    models: [
      strong('command-a-03-2025', 'Command A'),
      balanced('command-r-plus', 'Command R+'),
    ],
    region: '国际',
    tags: ['企业', '兼容层'],
    notes: '使用 Cohere 的 OpenAI 兼容层。',
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.cerebras.ai/v1',
    envKeys: ['CEREBRAS_API_KEY'],
    defaultModel: 'gpt-oss-120b',
    models: [
      strong('gpt-oss-120b', 'GPT-OSS 120B'),
      fast('qwen-3-32b', 'Qwen3 32B'),
    ],
    region: '国际',
    tags: ['高速推理'],
    notes: '高吞吐推理通道。',
  },
  {
    id: 'deepinfra',
    name: 'DeepInfra',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    envKeys: ['DEEPINFRA_API_KEY'],
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: [
      balanced('deepseek-ai/DeepSeek-V3', 'DeepSeek V3'),
      balanced('meta-llama/Llama-4-Maverick-17B-128E-Instruct', 'Llama 4 Maverick'),
    ],
    region: '国际',
    tags: ['开源模型托管'],
    notes: '按 token 计费的开源模型托管。',
  },
  {
    id: 'github-models',
    name: 'GitHub Models',
    protocol: 'openai-compatible',
    baseUrl: 'https://models.github.ai/inference',
    envKeys: ['GITHUB_TOKEN'],
    defaultModel: 'openai/gpt-4.1',
    models: [
      balanced('openai/gpt-4.1', 'GPT-4.1'),
      strong('openai/o4-mini', 'o4-mini'),
      balanced('deepseek/DeepSeek-V3', 'DeepSeek V3'),
    ],
    region: '国际',
    tags: ['CI', 'GitHub'],
    notes: '使用 GitHub PAT 访问，适合 CI 内调用。',
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.moonshot.cn/v1',
    envKeys: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
    defaultModel: 'kimi-k2-0905-preview',
    models: [
      strong('kimi-k2-0905-preview', 'Kimi K2'),
      fast('kimi-k2-turbo-preview', 'Kimi K2 Turbo'),
      balanced('moonshot-v1-128k', 'Moonshot v1 128K'),
    ],
    region: '国内',
    tags: ['长上下文'],
    notes: '兼容 OpenAI 接口。',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    protocol: 'openai-compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    envKeys: ['ZHIPU_API_KEY'],
    defaultModel: 'glm-4.6',
    models: [
      strong('glm-4.6', 'GLM-4.6'),
      fast('glm-4.5-air', 'GLM-4.5 Air'),
    ],
    region: '国内',
    tags: ['直连'],
    notes: '智谱开放平台 OpenAI 兼容端点。',
  },
  {
    id: 'dashscope',
    name: '阿里云百炼 Qwen',
    protocol: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    envKeys: ['DASHSCOPE_API_KEY'],
    defaultModel: 'qwen3-coder-plus',
    models: [
      strong('qwen3-max', 'Qwen3 Max'),
      strong('qwen3-coder-plus', 'Qwen3 Coder Plus'),
      fast('qwen-plus', 'Qwen Plus'),
    ],
    region: '国内',
    tags: ['代码', '直连'],
    notes: 'DashScope 兼容模式端点。',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    envKeys: ['SILICONFLOW_API_KEY'],
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: [
      balanced('deepseek-ai/DeepSeek-V3', 'DeepSeek V3'),
      strong('Qwen/Qwen3-Coder-480B-A35B-Instruct', 'Qwen3 Coder 480B'),
      strong('moonshotai/Kimi-K2-Instruct', 'Kimi K2'),
    ],
    region: '国内',
    tags: ['聚合网关', '开源模型'],
    notes: '国内多模型聚合托管。',
  },
  {
    id: 'ark',
    name: '火山方舟 Ark',
    protocol: 'openai-compatible',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    envKeys: ['ARK_API_KEY'],
    defaultModel: 'doubao-seed-1.6',
    models: [
      strong('doubao-seed-1.6', 'Doubao Seed 1.6'),
      balanced('doubao-seed-code-preview', 'Doubao Seed Code'),
    ],
    region: '国内',
    tags: ['直连'],
    notes: '模型 ID 可填接入点 ID（ep-…）或模型名。',
  },
  {
    id: 'qianfan',
    name: '百度千帆',
    protocol: 'openai-compatible',
    baseUrl: 'https://qianfan.baidubce.com/v2',
    envKeys: ['QIANFAN_API_KEY'],
    defaultModel: 'ernie-4.5-turbo-128k',
    models: [
      strong('ernie-4.5-turbo-128k', 'ERNIE 4.5 Turbo 128K'),
      strong('ernie-x1-turbo-32k', 'ERNIE X1 Turbo'),
    ],
    region: '国内',
    tags: ['直连'],
    notes: '千帆 v2 兼容接口。',
  },
  {
    id: 'hunyuan',
    name: '腾讯混元',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    envKeys: ['HUNYUAN_API_KEY'],
    defaultModel: 'hunyuan-turbos-latest',
    models: [
      balanced('hunyuan-turbos-latest', 'Hunyuan TurboS'),
      strong('hunyuan-t1-latest', 'Hunyuan T1'),
    ],
    region: '国内',
    tags: ['直连'],
    notes: '混元 OpenAI 兼容接口。',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.minimaxi.com/v1',
    envKeys: ['MINIMAX_API_KEY'],
    defaultModel: 'MiniMax-M2',
    models: [
      strong('MiniMax-M2', 'MiniMax M2'),
      balanced('MiniMax-Text-01', 'MiniMax Text-01'),
    ],
    region: '国内',
    tags: ['长上下文'],
    notes: 'MiniMax 开放平台。',
  },
  {
    id: 'stepfun',
    name: '阶跃星辰 StepFun',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.stepfun.com/v1',
    envKeys: ['STEPFUN_API_KEY'],
    defaultModel: 'step-3',
    models: [
      strong('step-3', 'Step-3'),
      fast('step-2-16k', 'Step-2 16K'),
    ],
    region: '国内',
    tags: ['直连'],
    notes: '阶跃星辰开放平台。',
  },
  {
    id: 'ollama',
    name: 'Ollama 本地推理',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    envKeys: ['OLLAMA_API_KEY'],
    defaultModel: 'qwen3:32b',
    models: [
      strong('qwen3:32b', 'Qwen3 32B'),
      strong('llama3.3:70b', 'Llama 3.3 70B'),
      balanced('deepseek-r1:32b', 'DeepSeek R1 32B'),
    ],
    region: '本地',
    tags: ['本地', '离线'],
    notes: '本地服务无需云端密钥（OLLAMA_API_KEY 可留空）；模型需先 ollama pull。',
  },
  {
    id: 'vllm',
    name: 'vLLM 自托管',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:8000/v1',
    envKeys: ['VLLM_API_KEY'],
    defaultModel: 'local-model',
    models: [balanced('local-model', 'served-model-name')],
    region: '本地',
    tags: ['本地', '自托管'],
    notes: '把模型 ID 换成启动参数 --served-model-name 的值。',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio 本地服务',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    envKeys: ['LMSTUDIO_API_KEY'],
    defaultModel: 'local-model',
    models: [balanced('local-model', '已加载的本地模型')],
    region: '本地',
    tags: ['本地', '离线'],
    notes: '在 LM Studio 中开启本地服务器后即可接入。',
  },
  {
    id: 'nvidia-nim',
    name: 'NVIDIA NIM',
    protocol: 'openai-compatible',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    envKeys: ['NVIDIA_API_KEY'],
    defaultModel: 'meta/llama-3.3-70b-instruct',
    models: [
      balanced('meta/llama-3.3-70b-instruct', 'Llama 3.3 70B Instruct'),
      strong('deepseek-ai/deepseek-r1', 'DeepSeek R1'),
      balanced('nvidia/llama-3.1-nemotron-70b-instruct', 'Nemotron 70B'),
    ],
    region: '国际',
    tags: ['托管推理', '开源模型'],
    notes: 'NVIDIA API Catalog 的 OpenAI 兼容推理端点。',
  },
  {
    id: 'huggingface',
    name: 'Hugging Face Inference Providers',
    protocol: 'openai-compatible',
    baseUrl: 'https://router.huggingface.co/v1',
    envKeys: ['HF_TOKEN'],
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct',
    models: [
      balanced('meta-llama/Llama-3.3-70B-Instruct', 'Llama 3.3 70B Instruct'),
      strong('Qwen/Qwen3-Coder-480B-A35B-Instruct', 'Qwen3 Coder 480B'),
      balanced('deepseek-ai/DeepSeek-V3', 'DeepSeek V3'),
    ],
    region: '国际',
    tags: ['聚合网关', '开源模型'],
    notes: '通过 HF Router 路由到多家推理提供方。',
  },
  {
    id: 'cloudflare-workers-ai',
    name: 'Cloudflare Workers AI',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1',
    envKeys: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    models: [
      fast('@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'Llama 3.3 70B FP8 Fast'),
      balanced('@cf/qwen/qwen2.5-coder-32b-instruct', 'Qwen2.5 Coder 32B'),
    ],
    region: '国际',
    tags: ['边缘计算', '兼容层'],
    notes: '把 {account_id} 换成 Cloudflare 账户 ID；模型 ID 带 @cf/ 前缀。',
  },
  {
    id: 'sambanova',
    name: 'SambaNova Cloud',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.sambanova.ai/v1',
    envKeys: ['SAMBANOVA_API_KEY'],
    defaultModel: 'Meta-Llama-3.3-70B-Instruct',
    models: [
      balanced('Meta-Llama-3.3-70B-Instruct', 'Llama 3.3 70B Instruct'),
      strong('DeepSeek-R1', 'DeepSeek R1'),
      fast('Qwen3-32B', 'Qwen3 32B'),
    ],
    region: '国际',
    tags: ['高速推理'],
    notes: 'SambaNova 云推理 OpenAI 兼容端点。',
  },
  {
    id: 'nebius',
    name: 'Nebius AI Studio',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.studio.nebius.ai/v1',
    envKeys: ['NEBIUS_API_KEY'],
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: [
      balanced('deepseek-ai/DeepSeek-V3', 'DeepSeek V3'),
      strong('Qwen/Qwen3-235B-A22B', 'Qwen3 235B A22B'),
      balanced('meta-llama/Llama-3.3-70B-Instruct', 'Llama 3.3 70B Instruct'),
    ],
    region: '国际',
    tags: ['开源模型托管'],
    notes: 'Nebius AI Studio 的 OpenAI 兼容端点。',
  },
  {
    id: 'spark',
    name: '讯飞星火 Spark',
    protocol: 'openai-compatible',
    baseUrl: 'https://spark-api-open.xf-yun.com/v1',
    envKeys: ['SPARK_API_KEY'],
    defaultModel: '4.0Ultra',
    models: [
      strong('4.0Ultra', 'Spark 4.0 Ultra'),
      balanced('generalv3.5', 'Spark 3.5'),
      fast('max-32k', 'Spark Max 32K'),
    ],
    region: '国内',
    tags: ['直连'],
    notes: '讯飞星火 OpenAI 兼容 HTTP 端点，密钥为控制台的 APIPassword。',
  },
  {
    id: 'baichuan',
    name: '百川智能 Baichuan',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.baichuan-ai.com/v1',
    envKeys: ['BAICHUAN_API_KEY'],
    defaultModel: 'Baichuan4-Turbo',
    models: [
      strong('Baichuan4-Turbo', 'Baichuan4 Turbo'),
      strong('Baichuan4', 'Baichuan4'),
      balanced('Baichuan3-Turbo-128k', 'Baichuan3 Turbo 128K'),
    ],
    region: '国内',
    tags: ['直连'],
    notes: '百川智能开放平台 OpenAI 兼容接口。',
  },
];

export function listApiPresets(): readonly ApiPreset[] {
  return API_PRESETS;
}

export function getApiPreset(id: string): ApiPreset | undefined {
  const key = id.trim().toLowerCase();
  return API_PRESETS.find(p => p.id === key);
}

export function summarizeApiPresets(
  presets: readonly ApiPreset[] = API_PRESETS,
): ApiPresetListPayload['summary'] {
  const protocols: Record<ApiPresetProtocol, number> = {
    'openai-compatible': 0,
    'anthropic-messages': 0,
    gemini: 0,
    ollama: 0,
  };
  let models = 0;
  let local = 0;
  for (const p of presets) {
    protocols[p.protocol] += 1;
    models += p.models.length;
    if (p.region === '本地') local += 1;
  }
  return {total: presets.length, protocols, local, models};
}

export function searchApiPresets(query: string): readonly ApiPreset[] {
  const q = query.trim().toLowerCase();
  if (!q) return API_PRESETS;
  return API_PRESETS.filter(p => {
    const hay = [
      p.id,
      p.name,
      p.protocol,
      p.baseUrl,
      p.region,
      p.notes,
      ...p.envKeys,
      ...p.tags,
      ...p.models.map(m => `${m.id} ${m.label}`),
    ]
      .join(' ')
      .toLowerCase();
    return q.split(/\s+/).every(token => hay.includes(token));
  });
}

export function listApiPresetsPayload(): ApiPresetListPayload {
  return {presets: API_PRESETS, summary: summarizeApiPresets(API_PRESETS)};
}
