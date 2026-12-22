// Stands in for api.github.com. Routes map "METHOD /path" (no query) to a reply, or to
// a function of { url, body, count }. An array splits a list into pages.
const API = 'https://api.github.com';

export const reply = (status, body = {}, headers = {}) => ({ status, body, headers, isReply: true });
export const pages = (key, ...lists) => ({ key, lists, isPages: true });
export const file = (cron = true) =>
  cron ? "on:\n  schedule:\n    - cron: '0 3 * * *'\njobs: {}\n" : 'on: push\njobs: {}\n';

export const NOW = Date.parse('2026-01-31T12:00:00Z');
export const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

export const repo = (full_name, extra = {}) => ({
  full_name,
  owner: { login: full_name.split('/')[0] },
  private: false,
  archived: false,
  pushed_at: daysAgo(1),
  ...extra,
});

export const workflow = (id, extra = {}) => ({
  id,
  name: `Workflow ${id}`,
  path: `.github/workflows/w${id}.yml`,
  state: 'active',
  html_url: `https://github.com/acme/site/blob/main/.github/workflows/w${id}.yml`,
  ...extra,
});

export const run = (conclusion, extra = {}) => ({
  created_at: daysAgo(0),
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  html_url: 'https://github.com/acme/site/actions/runs/1',
  ...extra,
});

// Routes for one repo. workflows: [{ ...workflow fields, file, runs }]
export function repoRoutes(data, workflows) {
  const base = `GET /repos/${data.full_name}`;
  const routes = { [base]: data, [`${base}/actions/workflows`]: { workflows: workflows.map(({ file: f, runs, ...w }) => w) } };
  for (const w of workflows) {
    routes[`${base}/contents/${w.path}`] = w.file ?? file();
    routes[`${base}/actions/workflows/${w.id}/runs`] = { workflow_runs: w.runs ?? [] };
  }
  return routes;
}

export function fakeGitHub(routes) {
  const calls = [];
  const counts = {};
  const sleeps = [];
  const fetch = async (href, { method, headers, body }) => {
    const url = new URL(href);
    if (url.origin !== API) throw new Error(`Unexpected host: ${url.origin}`);
    const key = `${method} ${url.pathname}`;
    counts[key] = (counts[key] ?? 0) + 1;
    const call = { key, url, token: headers.authorization, headers, body: body && JSON.parse(body), count: counts[key] };
    calls.push(call);
    let route = Object.hasOwn(routes, key) ? routes[key] : reply(404, { message: 'Not Found' });
    if (typeof route === 'function') route = route(call);
    if (route.isPages) {
      const page = Number(url.searchParams.get('page') ?? 1);
      const list = route.lists[page - 1];
      const link = {};
      if (page < route.lists.length) {
        url.searchParams.set('page', page + 1);
        link.link = `<${url.href}>; rel="next", <${url.href}>; rel="last"`;
      }
      route = reply(200, route.key ? { [route.key]: list } : list, link);
    }
    if (!route.isReply) route = reply(200, route);
    return new Response(typeof route.body === 'string' ? route.body : JSON.stringify(route.body), {
      status: route.status,
      headers: route.headers,
    });
  };
  return { fetch, calls, sleep: async (ms) => void sleeps.push(ms), sleeps };
}
