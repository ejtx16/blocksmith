import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from './registry.js';

const CACHE_TTL = 24 * 60 * 60 * 1000;
const RETRY = new Set([202, 429, 500, 502, 503, 504]);
/** Everyday names that Context7 lists under the full one. */
const FULL_NAMES = { rails: 'Ruby on Rails', ror: 'Ruby on Rails', spring: 'Spring Boot', tailwind: 'Tailwind CSS', dotnet: '.NET' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class DocsError extends Error {}

/**
 * Client for the Context7 REST API (https://context7.com/docs/api-guide).
 * Works without a key at a low rate limit. CONTEXT7_API_KEY raises it.
 */
export class Context7 {
  constructor({
    apiKey = process.env.CONTEXT7_API_KEY,
    baseUrl = process.env.CONTEXT7_API_URL || 'https://context7.com/api',
    cacheDir = path.join(homeDir(), 'cache'),
    maxWait = 10_000,
  } = {}) {
    Object.assign(this, { apiKey, baseUrl, cacheDir, maxWait });
  }

  /** Libraries that match a name, best match first. */
  async search(libraryName, query = 'create a new project') {
    const name = FULL_NAMES[libraryName.toLowerCase()] ?? libraryName;
    const data = await this.#get('/v2/libs/search', { libraryName: name, query });
    return rankLibraries(data.results ?? [], name);
  }

  /** Documentation snippets that answer a question about one library. */
  async docs(libraryId, query) {
    const data = await this.#get('/v2/context', { libraryId, query, type: 'json' });
    const code = (data.codeSnippets ?? []).map((s) => ({
      title: s.codeTitle,
      description: s.codeDescription ?? '',
      source: s.codeId,
      blocks: (s.codeList ?? []).map(({ language, code }) => ({ language, code })),
    }));
    const info = (data.infoSnippets ?? []).map((s) => ({
      title: s.breadcrumb || 'Documentation',
      description: s.content,
      source: s.pageId,
      blocks: [],
    }));
    return { libraryId: data.libraryId ?? libraryId, snippets: [...code, ...info] };
  }

  async #get(route, params) {
    const url = `${this.baseUrl}${route}?${new URLSearchParams(params)}`;
    const file = path.join(this.cacheDir, `${crypto.createHash('sha256').update(url).digest('hex')}.json`);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs < CACHE_TTL) return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // Not cached yet, or the cache file is damaged: fetch it again.
    }
    const data = await this.#fetch(url);
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data));
    } catch {
      // The cache only saves time.
    }
    return data;
  }

  async #fetch(url, attempt = 1) {
    let response;
    try {
      response = await fetch(url, {
        headers: this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {},
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new DocsError(`Context7 cannot be reached (${error.cause?.code ?? error.name}).`);
    }
    if (response.status === 200) return response.json();
    const wait = Number(response.headers.get('retry-after')) * 1000 || attempt * 1000;
    if (RETRY.has(response.status) && attempt < 3 && wait <= this.maxWait) {
      await sleep(wait);
      return this.#fetch(url, attempt + 1);
    }
    if (response.status === 429) {
      throw new DocsError('Context7 rate limit reached. Set CONTEXT7_API_KEY (free at context7.com/dashboard) or try later.');
    }
    if (response.status === 401) throw new DocsError('Context7 rejected CONTEXT7_API_KEY.');
    const body = await response.json().catch(() => ({}));
    throw new DocsError(`Context7 answered ${response.status}: ${body.message ?? response.statusText}`);
  }
}

const normalize = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/js$/, '');

/** Prefer an exact name, then trustworthy sources with broad coverage. */
export function rankLibraries(results, wanted) {
  const key = normalize(wanted);
  const score = (lib) => {
    const parts = lib.id.split('/').filter(Boolean).map(normalize);
    const exact = normalize(lib.title) === key ? 40 : 0;
    // "/vitejs/vite" is the project itself. "/someone/vite" is probably a fork.
    const official = parts.length >= 2 && parts[1] === key && parts[0].startsWith(key) ? 25 : 0;
    const popularity = Math.log10(Math.max(lib.stars ?? 1, 1)) * 6;
    return exact + official + popularity + (lib.trustScore ?? 0) * 2 + (lib.benchmarkScore ?? 0) * 0.3 + Math.log10((lib.totalSnippets ?? 0) + 1) * 3;
  };
  return results
    .filter((lib) => !lib.state || lib.state === 'finalized')
    .map((lib) => ({ ...lib, exact: normalize(lib.title) === key, score: score(lib) }))
    .sort((a, b) => b.score - a.score);
}

/** Docs as compact text, for the terminal and for the agent. */
export function formatDocs({ libraryId, snippets }, limit = 12) {
  const parts = snippets.slice(0, limit).map((s) => {
    const code = s.blocks.map((b) => `\`\`\`${b.language ?? ''}\n${b.code.trim()}\n\`\`\``).join('\n');
    return [`### ${s.title}`, s.description, code, `Source: ${s.source}`].filter(Boolean).join('\n');
  });
  return parts.length ? `Docs from ${libraryId}\n\n${parts.join('\n\n')}` : `No docs found in ${libraryId}.`;
}
