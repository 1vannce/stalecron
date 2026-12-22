// Small GitHub REST client. Docs: https://docs.github.com/en/rest
const API = 'https://api.github.com';
const API_VERSION = '2026-03-10';
const TRIES = 3;

// kind: 'auth' | 'rate_limit' | 'forbidden' | 'not_found' | 'api' | 'network'
// Messages never hold a URL or repo name, so they are safe to show in a public issue.
export class GitHubError extends Error {
  constructor(kind, message, status = null) {
    super(message);
    this.name = 'GitHubError';
    this.kind = kind;
    this.status = status;
  }

  // Every later request would fail too, so the check should stop.
  get fatal() {
    return this.kind === 'auth' || this.kind === 'rate_limit';
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function toError(res) {
  const { status, headers } = res;
  let message = '';
  try {
    message = String((await res.json()).message ?? '');
  } catch {
    // The body is not JSON. The status is enough.
  }
  if (status === 401) {
    return new GitHubError('auth', 'GitHub rejected the token (401). It may be wrong or expired.', status);
  }
  const limited =
    status === 429 ||
    (status === 403 &&
      (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after') || /rate limit/i.test(message)));
  if (limited) {
    const reset = Number(headers.get('x-ratelimit-reset'));
    const retry = Number(headers.get('retry-after'));
    let when = 'Wait a few minutes and try again.';
    if (retry > 0) when = `Try again in ${retry} seconds.`;
    else if (reset > 0) when = `Try again after ${new Date(reset * 1000).toISOString()}.`;
    return new GitHubError('rate_limit', `GitHub rate limit reached. ${when}`, status);
  }
  if (status === 403) return new GitHubError('forbidden', 'The token is not allowed to read this (403).', status);
  if (status === 404) return new GitHubError('not_found', 'Not found, or the token cannot see it (404).', status);
  return new GitHubError('api', `GitHub returned an error (${status}).`, status);
}

function nextLink(res) {
  const match = /<([^>]+)>\s*;\s*rel="next"/.exec(res.headers.get('link') ?? '');
  if (!match) return null;
  // Never send the token to another host.
  if (new URL(match[1]).origin !== API) throw new GitHubError('api', 'GitHub sent a page link to another host.');
  return match[1];
}

export function createClient({ token, fetch = globalThis.fetch, sleep = wait }) {
  async function request(method, path, { body, accept = 'application/vnd.github+json' } = {}) {
    const url = path.startsWith(API) ? path : API + path;
    // Only reads are retried. Sending a write twice could open two issues.
    const tries = method === 'GET' ? TRIES : 1;
    for (let attempt = 1; ; attempt++) {
      let error;
      try {
        const res = await fetch(url, {
          method,
          headers: {
            accept,
            authorization: `Bearer ${token}`,
            'user-agent': 'stalecron',
            'x-github-api-version': API_VERSION,
          },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
        if (res.ok) {
          // Read the body here so a dropped connection is retried too.
          return { res, text: await res.text() };
        }
        error = await toError(res);
      } catch {
        error = new GitHubError('network', 'Could not reach GitHub.');
      }
      const temporary = error.kind === 'network' || error.status >= 500;
      if (!temporary || attempt >= tries) throw error;
      await sleep(500 * 2 ** (attempt - 1));
    }
  }

  function parse(text) {
    try {
      return JSON.parse(text);
    } catch {
      throw new GitHubError('api', 'GitHub sent a reply that is not JSON.');
    }
  }

  return {
    get: async (path) => parse((await request('GET', path)).text),
    getRaw: async (path) => (await request('GET', path, { accept: 'application/vnd.github.raw+json' })).text,
    post: async (path, body) => parse((await request('POST', path, { body })).text),
    patch: async (path, body) => parse((await request('PATCH', path, { body })).text),

    // Yields items across pages. `key` names the array when the reply wraps it in an object.
    async *paginate(path, key) {
      for (let url = path; url; ) {
        const { res, text } = await request('GET', url);
        const data = parse(text);
        const items = key ? data?.[key] : data;
        if (!Array.isArray(items)) throw new GitHubError('api', 'GitHub sent a list in an unknown shape.');
        yield* items;
        url = nextLink(res);
      }
    },
  };
}
