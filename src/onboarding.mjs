// 傻瓜化层: 体检 / 上手状态机 / 客户端一键接入 / 规则建议
// 目标: 用户不懂协议也能 3 步跑通; 出问题时给出可执行的下一步, 而不是报错堆栈.

const CLIENT_ORDER = ['cherry', 'chatbox', 'lobechat', 'openwebui', 'cline', 'continue', 'claudecode', 'openai-sdk', 'curl'];

function trimSlash(u) { return String(u || '').replace(/\/+$/, ''); }

export function buildClients({ baseUrl, apiKey, model } = {}) {
  const root = trimSlash(baseUrl || 'http://127.0.0.1:8787');
  const v1 = root + '/v1';
  const key = apiKey || 'sk-local-anything';
  const m = model || 'free/auto';
  const all = [
    {
      id: 'cherry', name: 'Cherry Studio', tag: '桌面客户端', icon: '🍒',
      steps: ['设置 → 模型服务 → 添加提供商，类型选 OpenAI', 'API 地址填下方 Base URL，密钥填任意值', '添加模型名 free/auto，回对话页选它即可'],
      snippet: 'Base URL: ' + v1 + '\nAPI Key:  ' + key + '\n模型:     ' + m,
      snippetLang: 'text',
    },
    {
      id: 'chatbox', name: 'Chatbox', tag: '桌面/手机', icon: '💬',
      steps: ['设置 → 模型 → 添加自定义 OpenAI 兼容', 'API Host 填下方地址，API Key 任意', '模型名填 ' + m],
      snippet: 'API Host: ' + v1 + '\nAPI Key:  ' + key + '\nModel:    ' + m,
      snippetLang: 'text',
    },
    {
      id: 'lobechat', name: 'LobeChat', tag: '网页/自部署', icon: '🧠',
      steps: ['启动时注入下面两个环境变量', '服务端会把所有请求转到本地网关', '模型列表里选 free/auto'],
      snippet: 'OPENAI_API_KEY=' + key + '\nOPENAI_PROXY_URL=' + v1,
      snippetLang: 'bash',
    },
    {
      id: 'openwebui', name: 'Open WebUI', tag: '自部署', icon: '🦉',
      steps: ['docker run 时加下面两个环境变量', '进入设置 → 连接，确认 OpenAI API 指向本地网关', '模型下拉选 free/auto'],
      snippet: 'docker run -d -p 3000:8080 \\\n  -e OPENAI_API_BASE_URL=' + v1 + ' \\\n  -e OPENAI_API_KEY=' + key + ' \\\n  ghcr.io/open-webui/open-webui:main',
      snippetLang: 'bash',
    },
    {
      id: 'cline', name: 'Cline / Roo Code', tag: 'VS Code 插件', icon: '🧩',
      steps: ['设置里 API Provider 选 OpenAI Compatible', 'Base URL 填下方地址，Key 任意', 'Model ID 填 ' + m],
      snippet: 'Provider: OpenAI Compatible\nBase URL: ' + v1 + '\nAPI Key:  ' + key + '\nModel ID: ' + m,
      snippetLang: 'text',
    },
    {
      id: 'continue', name: 'Continue', tag: 'IDE 插件', icon: '⏩',
      steps: ['打开 ~/.continue/config.yaml', '把下面 models 段粘进去（保留原有其它配置）', '重启 IDE，选择 OmniGate 模型'],
      snippet: 'models:\n  - name: OmniGate\n    provider: openai\n    model: ' + m + '\n    apiBase: ' + v1 + '\n    apiKey: ' + key,
      snippetLang: 'yaml',
    },
    {
      id: 'claudecode', name: 'Claude Code', tag: '命令行 Agent', icon: '⌨️',
      steps: ['设置两个环境变量后直接运行 claude', 'Claude Code 走 Anthropic /v1/messages 协议，网关会自动翻译', '模型可填 free/smart 走免费池'],
      snippet: 'ANTHROPIC_BASE_URL=' + root + '\nANTHROPIC_AUTH_TOKEN=' + key + '\nANTHROPIC_MODEL=' + (model || 'free/smart'),
      snippetLang: 'bash',
    },
    {
      id: 'openai-sdk', name: 'Python SDK', tag: '代码调用', icon: '🐍',
      steps: ['pip install openai', '用下面的 client 初始化', '模型名 ' + m + ' 会自动挑可用平台'],
      snippet: 'from openai import OpenAI\n\nclient = OpenAI(base_url=\"' + v1 + '\", api_key=\"' + key + '\")\nr = client.chat.completions.create(model=\"' + m + '\", messages=[{\"role\":\"user\",\"content\":\"你好\"}])\nprint(r.choices[0].message.content)',
      snippetLang: 'python',
    },
    {
      id: 'curl', name: 'curl', tag: '最小验证', icon: '🧪',
      steps: ['复制到终端直接跑', '返回 JSON 说明网关到上游全链路通了', '失败时看 responses 里的 error.message'],
      snippet: 'curl ' + v1 + '/chat/completions \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer ' + key + '" \\\n  -d \'{"model":"' + m + '","messages":[{"role":"user","content":"你好"}]}\'',
      snippetLang: 'bash',
    },
  ];
  const byId = Object.fromEntries(all.map((c) => [c.id, c]));
  return CLIENT_ORDER.map((id) => byId[id]);
}

function check(id, label, status, detail, nextAction) {
  return { id, label, status, detail, nextAction: nextAction || null };
}

/** 体检: 纯数据输入, 不发网络请求; probe=true 时由调用方负责上游探活 */
export function buildDiagnose(d) {
  const providers = d.providers || [];
  const withKey = providers.filter((p) => p.hasKey);
  const models = [...new Set(providers.flatMap((p) => p.models || []))];
  const pools = d.pools || {};
  const poolTotal = Object.values(pools).reduce((n, x) => n + (x.total || 0), 0);
  const checks = [];
  checks.push(check('config', '配置文件可读', providers.length ? 'pass' : 'fail', providers.length ? '已加载 ' + providers.length + ' 个平台' : '没有任何平台配置', providers.length ? null : '在「接入指引」里添加第一个平台'));
  checks.push(check('keys', '至少有一个平台填了 Key', withKey.length ? 'pass' : 'fail', withKey.length + ' / ' + providers.length + ' 个平台有 Key', withKey.length ? null : '打开「接入指引」，把免费平台的 Key 粘进来并测试保存'));
  checks.push(check('catalog', '内置平台目录', d.catalogOk ? 'pass' : 'warn', d.catalogOk ? '目录已加载' : '目录缺失，仍可手动添加平台', d.catalogOk ? null : '检查 config/catalog.json 是否存在'));
  checks.push(check('models', '有可用模型', models.length ? 'pass' : 'fail', models.length + ' 个模型', models.length ? null : '给平台填写模型名，或在「供应商」页测试后自动发现'));
  checks.push(check('pool', '免费池可用', poolTotal ? 'pass' : 'warn', poolTotal ? '合成 ' + poolTotal + ' 个候选（free/auto 等）' : '免费池为空，free/auto 无法使用', poolTotal ? null : '接入任意 category=free 的平台后免费池会自动合成'));
  checks.push(check('auth', '本地鉴权', d.authEnabled ? 'pass' : (d.loopback ? 'warn' : 'fail'), d.authEnabled ? '已开启，客户端必须带 Key' : (d.loopback ? '未开启；仅本机可访问，风险可接受' : '未开启且监听公网地址，任何人可调用'), d.authEnabled || d.loopback ? null : '在 settings.auth 开启，或在「虚拟 Key」页签发 Key'));
  checks.push(check('adminToken', '控制台管理令牌', d.adminTokenSet ? 'pass' : (d.loopback ? 'warn' : 'fail'), d.adminTokenSet ? '已设置 adminToken' : (d.loopback ? '未设置；本机访问可接受' : '控制台 API 无保护'), d.adminTokenSet || d.loopback ? null : '在 settings.admin.token 设置一个随机串'));
  checks.push(check('ledger', '调用记录库', d.ledgerOk ? 'pass' : 'fail', d.ledgerOk ? '可读写（已记录 ' + (d.requestCount || 0) + ' 条）' : '账本不可用，调用记录会丢', d.ledgerOk ? null : '检查 data/ 目录权限或 settings.ledger.path'));
  checks.push(check('cache', '响应缓存', d.cacheEnabled ? 'pass' : 'warn', d.cacheEnabled ? '已开启，重复请求命中缓存不计上游额度' : '未开启，重复请求会重复消耗额度', d.cacheEnabled ? null : '在 settings.cache 打开'));
  const route = d.routeSample;
  checks.push(check('route', '智能路由可用', route && route.chosen ? 'pass' : 'fail', route && route.chosen ? ('示例请求会走 ' + route.chosen.provider + '/' + route.chosen.model) : (route && route.error ? route.error : '无法给出候选'), route && route.chosen ? null : '确认 free/auto 或具体模型有候选（供应商页可测试）'));

  // 上游真实可用性：只看最近的调用结果，避免“配置齐全”被误报成“现在能用”。
  const usage = d.stats || {};
  const calls = Number(usage.n) || 0;
  const errors = Number(usage.errors) || 0;
  const cooling = Array.isArray(d.cooldowns) ? d.cooldowns.length : 0;
  const errorRate = calls >= 3 ? errors / calls : 0;
  const upstreamStatus = calls === 0 ? 'warn' : (errorRate >= 0.5 ? 'fail' : (errors > 0 ? 'warn' : 'pass'));
  const upstreamDetail = calls === 0
    ? '今天还没有调用，无法判断上游是否可用'
    : ('最近 ' + calls + ' 次调用中 ' + errors + ' 次失败' + (cooling ? '，' + cooling + ' 个模型在冷却' : '') + (errorRate >= 0.5 ? '；上游多半在限流或 Key 无权限' : ''));
  checks.push(check('upstream', '上游实际可用性', upstreamStatus, upstreamDetail, upstreamStatus === 'fail' ? '打开「调用记录」查看上游 429/403 原文；额度恢复或换平台 Key 后再试' : null));

  const fail = checks.filter((c) => c.status === 'fail').length;
  const warn = checks.filter((c) => c.status === 'warn').length;
  return { ok: fail === 0, summary: fail ? fail + ' 项需要修复，' + warn + ' 项建议优化' : (warn ? '可用，有 ' + warn + ' 项建议优化' : '全部通过，可以开始用'), checks, counts: { pass: checks.filter((c) => c.status === 'pass').length, warn, fail } };
}

/** 上手状态机: 5 步, 每步都有 done/current/todo 与一个可执行动作 */
export function buildOnboarding(d) {
  const withKey = (d.providers || []).filter((p) => p.hasKey).length;
  const modelCount = d.modelCount || 0;
  const keyCount = d.keyCount || 0;
  const requests = d.requestCount || 0;
  const steps = [
    { id: 'env', title: '环境自检', detail: d.diagnoseOk ? '网关已启动，配置可读' : '有配置问题，先跑一次一键体检', done: !!d.diagnoseOk, action: { label: '一键体检', type: 'diagnose' } },
    { id: 'provider', title: '接入第一个免费平台', detail: withKey ? '已接入 ' + withKey + ' 个平台' : '还没填 Key，免费池是空的', done: withKey > 0, action: { label: '去接入', type: 'goto', target: 'guide' } },
    { id: 'model', title: '确认模型可用', detail: modelCount ? modelCount + ' 个模型可用' : '还没有模型，测试一下平台即可自动发现', done: modelCount > 0, action: { label: '看供应商', type: 'goto', target: 'providers' } },
    { id: 'key', title: '生成访问 Key', detail: keyCount ? '已签发 ' + keyCount + ' 个 Key' : (d.authEnabled ? '鉴权已开，但还没签发 Key' : '鉴权未开，本地可直接用任意 Key'), done: keyCount > 0 || !d.authEnabled, action: { label: '签发 Key', type: 'goto', target: 'keys' } },
    { id: 'first', title: '发出第一条请求', detail: requests ? '今天已有 ' + requests + ' 次调用' : '还没调用过，去对话台或复制客户端配置', done: requests > 0, action: { label: '打开对话台', type: 'goto', target: 'play' } },
  ];
  let currentSet = false;
  for (const s of steps) {
    if (s.done) continue;
    if (!currentSet) { s.current = true; currentSet = true; }
  }
  const doneCount = steps.filter((s) => s.done).length;
  return { steps, doneCount, total: steps.length, percent: Math.round((doneCount / steps.length) * 100) };
}

/** 规则引擎: 8 条可执行建议, 不猜、不编, 全部来自当前状态 */
export function buildAdvice(d) {
  const out = [];
  const providers = d.providers || [];
  const withKey = providers.filter((p) => p.hasKey);
  const poolTotal = Object.values(d.pools || {}).reduce((n, x) => n + (x.total || 0), 0);
  const stats = d.stats || {};
  if (!providers.length) out.push({ level: 'error', id: 'no-provider', title: '还没有接入任何平台', detail: '网关现在没有任何上游可用，所有请求都会失败。', action: { label: '去接入指引', type: 'goto', target: 'guide' } });
  else if (!withKey.length) out.push({ level: 'error', id: 'no-key', title: '平台填了但都没有 Key', detail: '免费额度需要平台 Key 才能调用。', action: { label: '粘贴 Key', type: 'goto', target: 'guide' } });
  if (withKey.length && !poolTotal) out.push({ level: 'warn', id: 'pool-empty', title: '免费池为空', detail: '已接入的平台可能不是 free 类别，或模型名被判定为非对话模型。', action: { label: '看额度看板', type: 'goto', target: 'quota' } });
  if (!d.authEnabled && !d.loopback) out.push({ level: 'error', id: 'open-auth', title: '监听公网但没开鉴权', detail: '任何能看到端口的人都能白用你的额度。', action: { label: '开启鉴权', type: 'goto', target: 'keys' } });
  const success = stats.n || 0;
  const errors = stats.errors || 0;
  if (errors >= 3 && errors / Math.max(1, success + errors) > 0.2) out.push({ level: 'warn', id: 'error-rate', title: '失败率偏高', detail: '最近 ' + (success + errors) + ' 次里有 ' + errors + ' 次失败，多半是 Key 失效或额度用尽。', action: { label: '看调用记录', type: 'goto', target: 'logs' } });
  if (d.cooldowns && d.cooldowns.length) out.push({ level: 'warn', id: 'cooldown', title: d.cooldowns.length + ' 个模型在冷却', detail: '额度用尽后会按平台重置时间冷却，期间自动切到别的候选。', action: { label: '看额度看板', type: 'goto', target: 'quota' } });
  if (stats.cost > 0 && poolTotal > 0) out.push({ level: 'info', id: 'paid-hit', title: '今天产生了真实花费', detail: '免费池可用却走到了付费平台，可能是模型名不在免费池里。', action: { label: '看调用记录', type: 'goto', target: 'logs' } });
  if (!(stats.n || 0)) out.push({ level: 'info', id: 'first-call', title: '还没发过第一条请求', detail: '打开对话台，模型选 free/auto，直接发一句话就能验证全链路。', action: { label: '打开对话台', type: 'goto', target: 'play' } });
  return out;
}
