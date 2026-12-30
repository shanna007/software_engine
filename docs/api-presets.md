# 多供应商 API 预设目录

> 只读目录：把主流云厂商、聚合网关与本地推理服务的接入信息（协议、Base URL、密钥环境变量、默认模型与候选模型）集中在一处，不含任何密钥。
> 代码：`workflow-orchestrator/src/engines/api-presets.ts`；CLI：`bpq presets`；HTTP：`GET /api/api-presets`；工作台：扩展中心「模型供应商 API 预设」。

## 1 · 概览

| 项 | 数值 |
| --- | --- |
| 预设总数 | **36** 个 |
| 候选模型 | **89** 个 |
| 本地推理预设 | **3** 个（Ollama / vLLM / LM Studio） |
| 默认通道 | `opencode-go` · 默认模型 `deepseek-v4.1-flash`（与编排器默认模型一致） |

| 协议 | 预设数 | 说明 |
| --- | --- | --- |
| `openai-compatible` | 33 | OpenAI Chat Completions 兼容（含 Azure / 聚合网关 / 本地 vLLM、LM Studio） |
| `anthropic-messages` | 1 | Anthropic Messages 协议 |
| `gemini` | 1 | Google Gemini generateContent 协议 |
| `ollama` | 1 | Ollama 本地推理（同时暴露 OpenAI 兼容路径） |

## 2 · 预设总表（36 个）

| id | 名称 | 协议 | 区域 | Base URL | 默认模型 | 密钥环境变量 |
| --- | --- | --- | --- | --- | --- | --- |
| `opencode-go` | OpenCode Go（订阅直连） | `openai-compatible` | 国际 | `https://opencode.ai/inference/go/openai/v1` | `deepseek-v4.1-flash` | `OPENCODE_GO_API_KEY` |
| `deepseek` | DeepSeek 官方 | `openai-compatible` | 国内 | `https://api.deepseek.com/v1` | `deepseek-v4.1-flash` | `DEEPSEEK_API_KEY` |
| `openai` | OpenAI | `openai-compatible` | 国际 | `https://api.openai.com/v1` | `gpt-5` | `OPENAI_API_KEY` |
| `anthropic` | Anthropic Claude | `anthropic-messages` | 国际 | `https://api.anthropic.com/v1` | `claude-sonnet-4-5` | `ANTHROPIC_API_KEY` |
| `gemini` | Google Gemini | `gemini` | 国际 | `https://generativelanguage.googleapis.com/v1beta` | `gemini-2.5-pro` | `GEMINI_API_KEY` `GOOGLE_API_KEY` |
| `azure-openai` | Azure OpenAI | `openai-compatible` | 国际 | `https://{resource}.openai.azure.com/openai/deployments` | `gpt-5` | `AZURE_OPENAI_API_KEY` `AZURE_OPENAI_ENDPOINT` |
| `openrouter` | OpenRouter 聚合网关 | `openai-compatible` | 国际 | `https://openrouter.ai/api/v1` | `openai/gpt-5` | `OPENROUTER_API_KEY` |
| `groq` | Groq 高速推理 | `openai-compatible` | 国际 | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` | `GROQ_API_KEY` |
| `mistral` | Mistral AI | `openai-compatible` | 国际 | `https://api.mistral.ai/v1` | `mistral-large-latest` | `MISTRAL_API_KEY` |
| `xai` | xAI Grok | `openai-compatible` | 国际 | `https://api.x.ai/v1` | `grok-4` | `XAI_API_KEY` |
| `together` | Together AI | `openai-compatible` | 国际 | `https://api.together.xyz/v1` | `deepseek-ai/DeepSeek-V3` | `TOGETHER_API_KEY` |
| `fireworks` | Fireworks AI | `openai-compatible` | 国际 | `https://api.fireworks.ai/inference/v1` | `accounts/fireworks/models/deepseek-v3` | `FIREWORKS_API_KEY` |
| `perplexity` | Perplexity | `openai-compatible` | 国际 | `https://api.perplexity.ai` | `sonar-pro` | `PERPLEXITY_API_KEY` |
| `cohere` | Cohere | `openai-compatible` | 国际 | `https://api.cohere.ai/compatibility/v1` | `command-a-03-2025` | `COHERE_API_KEY` |
| `cerebras` | Cerebras | `openai-compatible` | 国际 | `https://api.cerebras.ai/v1` | `gpt-oss-120b` | `CEREBRAS_API_KEY` |
| `deepinfra` | DeepInfra | `openai-compatible` | 国际 | `https://api.deepinfra.com/v1/openai` | `deepseek-ai/DeepSeek-V3` | `DEEPINFRA_API_KEY` |
| `github-models` | GitHub Models | `openai-compatible` | 国际 | `https://models.github.ai/inference` | `openai/gpt-4.1` | `GITHUB_TOKEN` |
| `moonshot` | Moonshot Kimi | `openai-compatible` | 国内 | `https://api.moonshot.cn/v1` | `kimi-k2-0905-preview` | `MOONSHOT_API_KEY` `KIMI_API_KEY` |
| `zhipu` | 智谱 GLM | `openai-compatible` | 国内 | `https://open.bigmodel.cn/api/paas/v4` | `glm-4.6` | `ZHIPU_API_KEY` |
| `dashscope` | 阿里云百炼 Qwen | `openai-compatible` | 国内 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen3-coder-plus` | `DASHSCOPE_API_KEY` |
| `siliconflow` | 硅基流动 SiliconFlow | `openai-compatible` | 国内 | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` | `SILICONFLOW_API_KEY` |
| `ark` | 火山方舟 Ark | `openai-compatible` | 国内 | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-seed-1.6` | `ARK_API_KEY` |
| `qianfan` | 百度千帆 | `openai-compatible` | 国内 | `https://qianfan.baidubce.com/v2` | `ernie-4.5-turbo-128k` | `QIANFAN_API_KEY` |
| `hunyuan` | 腾讯混元 | `openai-compatible` | 国内 | `https://api.hunyuan.cloud.tencent.com/v1` | `hunyuan-turbos-latest` | `HUNYUAN_API_KEY` |
| `minimax` | MiniMax | `openai-compatible` | 国内 | `https://api.minimaxi.com/v1` | `MiniMax-M2` | `MINIMAX_API_KEY` |
| `stepfun` | 阶跃星辰 StepFun | `openai-compatible` | 国内 | `https://api.stepfun.com/v1` | `step-3` | `STEPFUN_API_KEY` |
| `ollama` | Ollama 本地推理 | `ollama` | 本地 | `http://127.0.0.1:11434/v1` | `qwen3:32b` | `OLLAMA_API_KEY` |
| `vllm` | vLLM 自托管 | `openai-compatible` | 本地 | `http://127.0.0.1:8000/v1` | `local-model` | `VLLM_API_KEY` |
| `lmstudio` | LM Studio 本地服务 | `openai-compatible` | 本地 | `http://127.0.0.1:1234/v1` | `local-model` | `LMSTUDIO_API_KEY` |
| `nvidia-nim` | NVIDIA NIM | `openai-compatible` | 国际 | `https://integrate.api.nvidia.com/v1` | `meta/llama-3.3-70b-instruct` | `NVIDIA_API_KEY` |
| `huggingface` | Hugging Face Inference Providers | `openai-compatible` | 国际 | `https://router.huggingface.co/v1` | `meta-llama/Llama-3.3-70B-Instruct` | `HF_TOKEN` |
| `cloudflare-workers-ai` | Cloudflare Workers AI | `openai-compatible` | 国际 | `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `CLOUDFLARE_API_TOKEN` `CLOUDFLARE_ACCOUNT_ID` |
| `sambanova` | SambaNova Cloud | `openai-compatible` | 国际 | `https://api.sambanova.ai/v1` | `Meta-Llama-3.3-70B-Instruct` | `SAMBANOVA_API_KEY` |
| `nebius` | Nebius AI Studio | `openai-compatible` | 国际 | `https://api.studio.nebius.ai/v1` | `deepseek-ai/DeepSeek-V3` | `NEBIUS_API_KEY` |
| `spark` | 讯飞星火 Spark | `openai-compatible` | 国内 | `https://spark-api-open.xf-yun.com/v1` | `4.0Ultra` | `SPARK_API_KEY` |
| `baichuan` | 百川智能 Baichuan | `openai-compatible` | 国内 | `https://api.baichuan-ai.com/v1` | `Baichuan4-Turbo` | `BAICHUAN_API_KEY` |

## 3 · 候选模型明细（89 个）

| 预设 | 模型数 | 候选模型（tier） |
| --- | --- | --- |
| `opencode-go` | 2 | `deepseek-v4.1-flash`（fast） · `deepseek-v4-pro`（strong） |
| `deepseek` | 3 | `deepseek-v4.1-flash`（fast） · `deepseek-v4-pro`（strong） · `deepseek-reasoner`（strong） |
| `openai` | 3 | `gpt-5`（strong） · `gpt-5-mini`（fast） · `gpt-4.1`（balanced） |
| `anthropic` | 3 | `claude-opus-4-6`（strong） · `claude-sonnet-4-5`（balanced） · `claude-haiku-4-5`（fast） |
| `gemini` | 2 | `gemini-2.5-pro`（strong） · `gemini-2.5-flash`（fast） |
| `azure-openai` | 2 | `gpt-5`（strong） · `gpt-5-mini`（fast） |
| `openrouter` | 4 | `openai/gpt-5`（strong） · `anthropic/claude-sonnet-4.5`（balanced） · `deepseek/deepseek-chat`（balanced） · `google/gemini-2.5-pro`（balanced） |
| `groq` | 3 | `llama-3.3-70b-versatile`（balanced） · `gpt-oss-120b`（strong） · `qwen3-32b`（fast） |
| `mistral` | 3 | `mistral-large-latest`（strong） · `mistral-medium-latest`（balanced） · `codestral-latest`（balanced） |
| `xai` | 2 | `grok-4`（strong） · `grok-3-mini`（fast） |
| `together` | 3 | `deepseek-ai/DeepSeek-V3`（balanced） · `meta-llama/Llama-3.3-70B-Instruct-Turbo`（balanced） · `Qwen/Qwen2.5-Coder-32B-Instruct`（balanced） |
| `fireworks` | 2 | `accounts/fireworks/models/deepseek-v3`（balanced） · `accounts/fireworks/models/qwen2p5-coder-32b-instruct`（balanced） |
| `perplexity` | 2 | `sonar-pro`（strong） · `sonar`（fast） |
| `cohere` | 2 | `command-a-03-2025`（strong） · `command-r-plus`（balanced） |
| `cerebras` | 2 | `gpt-oss-120b`（strong） · `qwen-3-32b`（fast） |
| `deepinfra` | 2 | `deepseek-ai/DeepSeek-V3`（balanced） · `meta-llama/Llama-4-Maverick-17B-128E-Instruct`（balanced） |
| `github-models` | 3 | `openai/gpt-4.1`（balanced） · `openai/o4-mini`（strong） · `deepseek/DeepSeek-V3`（balanced） |
| `moonshot` | 3 | `kimi-k2-0905-preview`（strong） · `kimi-k2-turbo-preview`（fast） · `moonshot-v1-128k`（balanced） |
| `zhipu` | 2 | `glm-4.6`（strong） · `glm-4.5-air`（fast） |
| `dashscope` | 3 | `qwen3-max`（strong） · `qwen3-coder-plus`（strong） · `qwen-plus`（fast） |
| `siliconflow` | 3 | `deepseek-ai/DeepSeek-V3`（balanced） · `Qwen/Qwen3-Coder-480B-A35B-Instruct`（strong） · `moonshotai/Kimi-K2-Instruct`（strong） |
| `ark` | 2 | `doubao-seed-1.6`（strong） · `doubao-seed-code-preview`（balanced） |
| `qianfan` | 2 | `ernie-4.5-turbo-128k`（strong） · `ernie-x1-turbo-32k`（strong） |
| `hunyuan` | 2 | `hunyuan-turbos-latest`（balanced） · `hunyuan-t1-latest`（strong） |
| `minimax` | 2 | `MiniMax-M2`（strong） · `MiniMax-Text-01`（balanced） |
| `stepfun` | 2 | `step-3`（strong） · `step-2-16k`（fast） |
| `ollama` | 3 | `qwen3:32b`（strong） · `llama3.3:70b`（strong） · `deepseek-r1:32b`（balanced） |
| `vllm` | 1 | `local-model`（balanced） |
| `lmstudio` | 1 | `local-model`（balanced） |
| `nvidia-nim` | 3 | `meta/llama-3.3-70b-instruct`（balanced） · `deepseek-ai/deepseek-r1`（strong） · `nvidia/llama-3.1-nemotron-70b-instruct`（balanced） |
| `huggingface` | 3 | `meta-llama/Llama-3.3-70B-Instruct`（balanced） · `Qwen/Qwen3-Coder-480B-A35B-Instruct`（strong） · `deepseek-ai/DeepSeek-V3`（balanced） |
| `cloudflare-workers-ai` | 2 | `@cf/meta/llama-3.3-70b-instruct-fp8-fast`（fast） · `@cf/qwen/qwen2.5-coder-32b-instruct`（balanced） |
| `sambanova` | 3 | `Meta-Llama-3.3-70B-Instruct`（balanced） · `DeepSeek-R1`（strong） · `Qwen3-32B`（fast） |
| `nebius` | 3 | `deepseek-ai/DeepSeek-V3`（balanced） · `Qwen/Qwen3-235B-A22B`（strong） · `meta-llama/Llama-3.3-70B-Instruct`（balanced） |
| `spark` | 3 | `4.0Ultra`（strong） · `generalv3.5`（balanced） · `max-32k`（fast） |
| `baichuan` | 3 | `Baichuan4-Turbo`（strong） · `Baichuan4`（strong） · `Baichuan3-Turbo-128k`（balanced） |

## 4 · 使用方式

```powershell
bpq presets                 # 表格：id / 名称 / 协议 / 区域 / 默认模型 / 密钥环境变量
bpq presets <id>            # 单个预设详情：Base URL、环境变量、候选模型、说明
bpq presets --json          # 机读
```

- HTTP：`GET /api/api-presets` 返回 `{ presets, summary{ total, protocols, local, models } }`。
- 工作台：**扩展中心** → 「模型供应商 API 预设」卡片区，支持关键词搜索（供应商 / 模型 / 环境变量 / 备注）与按协议筛选。
- 本地预设（Ollama / vLLM / LM Studio）的 Base URL 指向 `127.0.0.1`，无需云端密钥，环境变量可留空。

## 5 · 回归门禁

`verify/api-presets.verify.ts`（离线）：

- 预设数 ≥ 36（当前 36）、id 唯一；
- 每个预设：id / name / protocol / version 级字段合法，协议属于 4 种之一，远端必须 HTTPS、本地必须回环地址，`envKeys` 格式合法，默认模型必须在候选模型列表中，tier 与标签合法；
- 汇总：`total` / `protocols`（合计等于总数）/ `models`（89）/ `local`（3）一致；
- 查询：`getApiPreset('opencode-go').defaultModel === 'deepseek-v4.1-flash'`、大小写不敏感、未知 id 返回 `undefined`；
- 搜索：空串返回全部、「本地」只返回本地预设、按模型 id 可命中、无结果返回空数组；
- payload 与函数输出一致。

## 6 · 新增一个预设

1. 在 `API_PRESETS` 增加条目（id 小写短横线、远端 HTTPS / 本地回环、默认模型 ∈ 候选模型）；
2. 更新 `docs/reference-manifest.json` 中 `api-presets.ts` 的 sha256 与 reason；
3. 运行 `node scripts/verify-reference.mjs` 与 `node scripts/check.mjs`；`bpq presets --json` 可见新条目。
