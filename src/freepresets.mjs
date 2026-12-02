// 免费档平台预设：来自 FreeLLMAPI 0.16.38 的 provider 注册表与模型目录，
// 只收录「官方平台 + 明确免费额度/免费模型 + OpenAI 兼容」的档位。
// keyless 公共节点在 freenodes.mjs 的 FREE_NODE_SEEDS 中；本文件负责需要注册 Key 的免费档。
// 额度会变，导入前以平台控制台为准；这里只做一键落地模板，不承诺永久免费。

export const FREE_PROVIDER_PRESETS = [
  {
    id: 'groq', name: 'Groq（免费档）', baseUrl: 'https://api.groq.com/openai/v1',
    signup: 'https://console.groq.com/keys', category: 'free-tier',
    models: ['groq/compound', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b'],
    quota: '30 RPM / 1,000 RPD，约 6M tokens/日（随模型变化）',
    note: '免费档需信用卡验证；OpenAI 兼容端点。',
  },
  {
    id: 'cerebras', name: 'Cerebras Inference（免费档）', baseUrl: 'https://api.cerebras.ai/v1',
    signup: 'https://cloud.cerebras.ai/', category: 'free-tier',
    models: ['gpt-oss-120b', 'llama3.1-8b', 'qwen-3-coder-480b', 'qwen-3-235b-a22b-instruct-2507', 'llama-4-maverick-17b-128e-instruct'],
    quota: '30 RPM / 1M TPD（免费层）',
    note: '速度极快；免费层模型与限额由控制台展示为准。',
  },
  {
    id: 'google-ai-studio', name: 'Google AI Studio（Gemini 免费层）', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    signup: 'https://aistudio.google.com/apikey', category: 'free-tier',
    models: ['gemini-3.5-flash', 'gemini-3.1-flash-lite-preview', 'gemini-3-flash-preview', 'gemma-4-31b-it', 'gemma-4-26b-a4b-it'],
    quota: '按模型每日免费请求数，控制台可查',
    note: '国内需自备网络；OpenAI 兼容路径以 /v1beta/openai/ 结尾。',
  },
  {
    id: 'mistral', name: 'Mistral La Plateforme（免费实验层）', baseUrl: 'https://api.mistral.ai/v1',
    signup: 'https://console.mistral.ai/api-keys', category: 'free-tier',
    models: ['codestral-latest', 'devstral-latest', 'ministral-8b-latest', 'mistral-small-latest', 'magistral-medium-latest'],
    quota: 'Experiment 免费层 1 RPS / 500k tokens/月（以控制台为准）',
    note: 'Codestral 适合代码；免费层需手机号验证。',
  },
  {
    id: 'nvidia-nim', name: 'NVIDIA NIM（免费 credits）', baseUrl: 'https://integrate.api.nvidia.com/v1',
    signup: 'https://build.nvidia.com/', category: 'free-tier',
    models: ['deepseek-ai/deepseek-v4-flash', 'meta/llama-3.3-70b-instruct', 'nvidia/nemotron-3-super-120b-a12b', 'qwen/qwen3-coder-480b-a35b-instruct', 'moonshotai/kimi-k2.6'],
    quota: '注册赠送 credits，约 40 RPM',
    note: 'build.nvidia.com 直接生成 key。',
  },
  {
    id: 'huggingface', name: 'HuggingFace Router（免费 credits）', baseUrl: 'https://router.huggingface.co/v1',
    signup: 'https://huggingface.co/settings/tokens', category: 'free-tier',
    models: ['Qwen/Qwen3-Coder-Next', 'deepseek-ai/DeepSeek-V4-Flash', 'moonshotai/Kimi-K2.6', 'accounts/fireworks/models/llama-v3p3-70b-instruct'],
    quota: '每月免费 inference credits（随账号等级变化）',
    note: 'Token 需要 inference 权限；模型名带组织前缀。',
  },
  {
    id: 'ollama-cloud', name: 'Ollama Cloud（免费额度）', baseUrl: 'https://ollama.com/v1',
    signup: 'https://ollama.com/settings/keys', category: 'free-tier',
    models: ['qwen3-coder:480b', 'deepseek-v3.2', 'gpt-oss:120b', 'kimi-k2-thinking', 'glm-4.7', 'devstral-2:123b'],
    quota: '免费账号每小时/每日额度，控制台可查',
    note: '与本地 Ollama 不同，这是云端托管大模型。',
  },
  {
    id: 'zhipu', name: '智谱 BigModel（GLM 免费模型）', baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    signup: 'https://open.bigmodel.cn/usercenter/apikeys', category: 'free-tier',
    models: ['glm-4.7-flash', 'glm-4.6', 'glm-4.5-air', 'glm-4.5-flash'],
    quota: 'GLM-Flash 系列免费；其余按 token 计费',
    note: '国内直连；免费模型 IDs 以控制台为准。',
  },
  {
    id: 'modelscope', name: '魔搭 ModelScope（每日免费额度）', baseUrl: 'https://api-inference.modelscope.cn/v1',
    signup: 'https://modelscope.cn/my/myaccesstoken', category: 'free-tier',
    models: ['Qwen/Qwen3.8-Flash-Next', 'Qwen/Qwen3.5-27B', 'deepseek-ai/DeepSeek-V4-Flash-0731', 'ZhipuAI/GLM-5.2'],
    quota: '每日登录领免费推理额度（魔粒/积分）',
    note: '国内直连；只选「支持推理 API-Inference」的模型。',
  },
  {
    id: 'openrouter', name: 'OpenRouter（:free 模型池）', baseUrl: 'https://openrouter.ai/api/v1',
    signup: 'https://openrouter.ai/keys', category: 'free-tier',
    models: ['nvidia/nemotron-3-super-120b-a12b:free', 'qwen/qwen3-coder:free', 'arcee-ai/trinity-large-thinking:free', 'nousresearch/hermes-3-llama-3.1-405b:free'],
    quota: '免费模型 20 RPM / 200 RPD（账号等级影响）',
    note: '模型名必须带 :free 才不扣费。',
  },
  {
    id: 'opencode-zen', name: 'OpenCode Zen（免费模型）', baseUrl: 'https://opencode.ai/zen/v1',
    signup: 'https://opencode.ai/auth', category: 'free-tier',
    models: ['grok-code', 'qwen3-coder', 'kimi-k2', 'glm-4.6', 'minimax-m2'],
    quota: '部分模型限时免费，控制台标注为准',
    note: 'OpenCode 官方网关；模型清单随活动变化。',
  },
  {
    id: 'siliconflow-global', name: 'SiliconFlow 国际站（免费模型）', baseUrl: 'https://api.siliconflow.com/v1',
    signup: 'https://cloud.siliconflow.com/account/ak', category: 'free-tier',
    models: ['Qwen/Qwen3-8B', 'deepseek-ai/DeepSeek-V3.2', 'moonshotai/Kimi-K2.6', 'zai-org/GLM-4.7'],
    quota: '部分小模型免费；注册赠送余额',
    note: '国际站与中国站账号/key 不通用。',
  },
  {
    id: 'github-models', name: 'GitHub Models（免费层）', baseUrl: 'https://models.github.ai/inference',
    signup: 'https://github.com/settings/tokens', category: 'free-tier',
    models: ['openai/gpt-4.1', 'openai/gpt-4o', 'meta/Llama-3.3-70B-Instruct', 'deepseek/DeepSeek-V3-0324'],
    quota: 'GitHub 账号免费层 10 RPM / 50 RPD，约 18M tokens/月',
    note: '用 GitHub PAT（models:read 权限）；端点若变更以 GitHub 文档为准。',
  },
  {
    id: 'requesty', name: 'Requesty Router（免费模型）', baseUrl: 'https://router.requesty.ai/v1',
    signup: 'https://app.requesty.ai/api-keys', category: 'free-tier',
    models: ['mistral/leanstral-1-5', 'deepseek/deepseek-v3.2', 'qwen/qwen3-coder'],
    quota: '免费模型池，按平台公示限额',
    note: '支持 OpenAI 兼容路由；免费模型名称以控制台为准。',
  },
  {
    id: 'sambanova', name: 'SambaNova Cloud（免费档）', baseUrl: 'https://api.sambanova.ai/v1',
    signup: 'https://cloud.sambanova.ai/apis', category: 'free-tier',
    models: ['DeepSeek-V3.2', 'Meta-Llama-3.3-70B-Instruct', 'Llama-4-Maverick-17B-128E-Instruct', 'gpt-oss-120b'],
    quota: '20 RPM / 20 RPD（免费层，随模型变化）',
    note: '注册即得 key；长上下文模型较多。',
  },
  {
    id: 'reka', name: 'Reka（免费 credits）', baseUrl: 'https://api.reka.ai/v1',
    signup: 'https://platform.reka.ai/', category: 'free-tier',
    models: ['reka-flash-3', 'reka-edge-2603'],
    quota: '注册赠送 credits',
    note: '多模态模型；OpenAI 兼容。',
  },
  {
    id: 'cohere', name: 'Cohere Compatibility API（试用 key）', baseUrl: 'https://api.cohere.ai/compatibility/v1',
    signup: 'https://dashboard.cohere.com/api-keys', category: 'free-tier',
    models: ['command-a-03-2025', 'command-r-plus-08-2024', 'command-r-08-2024'],
    quota: 'Trial key 20 RPM / 33 RPD，约 1-2M tokens/月',
    note: '必须使用 Compatibility API 路径，不是原生 /v1。',
  },
  {
    id: 'cloudflare', name: 'Cloudflare Workers AI（免费 Neurons）', baseUrlTemplate: 'https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1',
    signup: 'https://dash.cloudflare.com/profile/api-tokens', category: 'free-tier', requiresAccountId: true,
    models: ['@cf/openai/gpt-oss-120b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/qwen/qwen3-30b-a3b-fp8', '@cf/moonshotai/kimi-k2.6', '@cf/zai-org/glm-4.7-flash'],
    quota: '每日 10,000 Neurons 免费额度',
    note: '需要 Account ID 与 Workers AI 权限的 API Token；baseUrl 含账户 ID。',
  },
  {
    id: 'agnes', name: 'Agnes AI（免费档）', baseUrl: 'https://apihub.agnes-ai.com/v1',
    signup: 'https://apihub.agnes-ai.com/', category: 'free-tier',
    models: ['agnes-2.0-flash', 'agnes-1.5-pro'],
    quota: '注册赠送额度（以平台为准）',
    note: '目录中的 agnes-ai.cn 为国内入口，国际站为 apihub.agnes-ai.com。',
  },
];

export function getPreset(id) {
  return FREE_PROVIDER_PRESETS.find((p) => p.id === String(id || '').toLowerCase()) ?? null;
}

export function presetNode(preset, { apiKey, accountId } = {}) {
  if (!preset) return null;
  let baseUrl = preset.baseUrl || preset.baseUrlTemplate || '';
  if (preset.requiresAccountId) {
    if (!accountId) throw Object.assign(new Error('该预设需要 Cloudflare Account ID'), { status: 400, code: 'ACCOUNT_ID_REQUIRED' });
    baseUrl = baseUrl.replace('{accountId}', encodeURIComponent(String(accountId).trim()));
  }
  if (!apiKey) throw Object.assign(new Error('该预设需要 API Key'), { status: 400, code: 'API_KEY_REQUIRED' });
  return {
    id: 'free-' + preset.id,
    name: preset.name,
    baseUrl,
    protocol: 'openai',
    models: preset.models ?? [],
    keyless: false,
    apiKey: String(apiKey).trim(),
    source: 'preset',
    weight: 3,
    meta: {
      presetId: preset.id, category: preset.category, signup: preset.signup,
      quota: preset.quota, note: preset.note, verifiedAt: '2026-11-24',
    },
  };
}
