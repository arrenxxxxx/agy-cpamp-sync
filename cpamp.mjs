import { tr } from './i18n.mjs';

export const importPath = '/v0/management/usage/import';
const bridge = '/api/v2/cpamp';
const connectionError = 'CPAMP connection failed or timed out (redirects disabled)';

async function get(url, key) {
  try {
    return await fetch(url, {
      redirect:'manual', signal:AbortSignal.timeout(10_000),
      headers:key ? {Accept:'application/json', Authorization:'Bearer '+key} : {Accept:'text/html'},
    });
  } catch { throw Error(connectionError); }
}

// Read a small, protected resource in the same usage API as the importer.
// A dashboard HTML shell or a public info page cannot prove authorization.
async function probe(base, version, key) {
  const url = base + (version === 2 ? bridge : '') + importPath;
  const r = await get(url+'-sessions?limit=1', key);
  const json = /^application\/json\b/i.test(r.headers.get('content-type') || '');
  if (r.status !== 200 || !json) {
    await r.body?.cancel();
    if ([404,405,200].includes(r.status)) return null;
    throw Error('CPAMP probe HTTP '+r.status);
  }
  let data;
  try { data = await r.json(); } catch { throw Error('CPAMP probe invalid'); }
  if (!Number.isSafeInteger(data?.total) || !Array.isArray(data.sessions)) throw Error('CPAMP probe invalid');
  return {url,version};
}

// Only inspect a single anonymous redirect from the configured site root.
// Never follow a redirect on a request carrying credentials or usage.
async function redirectedPanel(origin) {
  const r = await get(origin);
  await r.body?.cancel();
  if (![301,302,303,307,308].includes(r.status)) return null;
  const location = r.headers.get('location');
  const panel = location && URL.parse(location,origin);
  if (!panel || panel.origin !== origin || panel.username || panel.password ||
      panel.search || panel.hash || !/^\/[\w-]+\/?$/.test(panel.pathname)) return null;
  return panel.href.replace(/\/$/,'');
}

export async function resolvePanel(c) {
  const base = c.url.slice(0,-importPath.length);
  const {origin} = new URL(base);
  let target;
  if (c.adminPrefix) {
    target = await probe(base+c.adminPrefix,2,c.key);
  } else if (base === origin) {
    target = await probe(base,1,c.key);
    if (!target) {
      const panel = await redirectedPanel(origin);
      target = await probe(panel || origin,2,c.key);
    }
  } else {
    target = await probe(base,2,c.key) || await probe(base,1,c.key);
  }
  if (!target) throw Error('CPAMP probe invalid');
  return target;
}

export async function checkPanel(c) {
  const {version} = await resolvePanel(c);
  return 'CPAMP v'+version+tr(' 管理接口验证成功，未上传用量。',' management API authenticated. No usage uploaded.');
}
