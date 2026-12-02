// 打印免费池（free/auto、free/smart、free/fast）与已接入平台
import { loadConfig } from '../src/config.mjs';
import { loadCatalog } from '../src/catalog.mjs';
import { buildFreePools, describeFreePools } from '../src/freepool.mjs';

const cfg = loadConfig();
const catalog = loadCatalog();
const pools = buildFreePools({ catalog, providers: cfg.providers });
const view = describeFreePools(pools, cfg.providers, catalog);
const json = process.argv.includes('--json');

if (json) {
  console.log(JSON.stringify({ pools: view }, null, 2));
} else {
  console.log('');
  console.log('免费池（catalog 里 category=free 且已配 Key 的平台）');
  console.log('='.repeat(78));
  if (!Object.values(view).some((p) => p.total)) {
    console.log('  还没有可用平台。先接一家：npm run setup -- --id sensenova --key sk-...');
  }
  for (const [name, v] of Object.entries(view)) {
    console.log('');
    console.log(name + '  (' + v.total + ' 个模型)');
    for (const [pid, p] of Object.entries(v.providers)) {
      console.log('  - ' + pid.padEnd(14) + ' ' + p.period.padEnd(6) + ' ' + p.models.join(', '));
    }
  }
  console.log('');
  console.log('用法：model="free/auto" 走全部免费模型；free/smart 只走大模型；free/fast 只走小而快。');
  console.log('额度用尽时按重置时间冷却该模型，不会反复撞 429；试用到期的平台默认不进池。');
}
