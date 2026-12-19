import { performance } from 'node:perf_hooks';
import { config } from '../config.js';
import { parsePublicUrl } from '../security/url.js';
import type { SearchAttempt, SearchOptions, SearchResult, SearchResponse } from '../types.js';
import { readServiceJson } from '../util/service-json.js';

export function normalizeDomain(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.$/g, '');
}

export function allowedByDomain(url: URL, options: SearchOptions): boolean {
  const host = url.hostname.replace(/\.$/, '');
  const matches = (value: string): boolean => {
    const domain = normalizeDomain(value);
    return domain !== '' && (host === domain || host.endsWith(`.${domain}`));
  };
  if (options.includeDomains?.length && !options.includeDomains.some(matches)) return false;
  return !options.excludeDomains?.some(matches);
}

const ALLOWED_CATEGORIES = new Set(['general', 'images', 'videos', 'news', 'map', 'music', 'it', 'science', 'files', 'social media']);

function sanitizeCategories(categories: string[] | undefined): string[] | undefined {
  if (!categories?.length) return undefined;
  const filtered = categories
    .map((category) => category.trim().toLowerCase())
    .filter((category) => category && ALLOWED_CATEGORIES.has(category));
  return filtered.length ? filtered : undefined;
}

export async function searchSearxng(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
  const started = performance.now();
  const attempts: SearchAttempt[] = [];
  try {
    const endpoint = new URL('/search', config.searxngUrl);
    endpoint.searchParams.set('q', query);
    endpoint.searchParams.set('format', 'json');
    endpoint.searchParams.set('language', options.language ?? 'en');
    const categories = sanitizeCategories(options.categories);
    if (categories?.length) endpoint.searchParams.set('categories', categories.join(','));
    if (options.timeRange) endpoint.searchParams.set('time_range', options.timeRange);
    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(config.directTimeoutMs),
      headers: {
        Accept: 'application/json',
        'X-Forwarded-For': '127.0.0.1',
        'X-Real-IP': '127.0.0.1',
      },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`SearXNG returned HTTP ${response.status}`);
    }
    const payload = (await readServiceJson(response, 'SearXNG')) as { results?: Array<Record<string, unknown>> } | null;
    if (!Array.isArray(payload?.results)) throw new Error('SearXNG returned an invalid results list');
    const maxResults = Math.max(1, Math.min(options.maxResults ?? 10, 50));
    const results: SearchResult[] = [];
    const seen = new Set<string>();
    for (const item of payload.results) {
      if (results.length >= maxResults) break;
      if (!item || typeof item.url !== 'string') continue;
      try {
        const url = parsePublicUrl(item.url);
        if (!allowedByDomain(url, options) || seen.has(url.toString())) continue;
        seen.add(url.toString());
        results.push({
          title: typeof item.title === 'string' ? item.title : url.hostname,
          url: url.toString(),
          snippet: typeof item.content === 'string' ? item.content : '',
          ...(typeof item.engine === 'string' ? { engine: item.engine } : {}),
          ...(typeof item.publishedDate === 'string' ? { publishedDate: item.publishedDate } : {}),
          ...(typeof item.score === 'number' ? { score: item.score } : {}),
        });
      } catch {
        // Ignore malformed, local, or otherwise unsafe result URLs.
      }
    }
    attempts.push({ backend: 'searxng', outcome: 'success', elapsedMs: Math.round(performance.now() - started) });
    return { status: 'success', query, results, attempts };
  } catch (error) {
    attempts.push({
      backend: 'searxng',
      outcome: 'failed',
      elapsedMs: Math.round(performance.now() - started),
      reason: error instanceof Error ? error.message : String(error),
    });
    return { status: 'failed', query, results: [], attempts };
  }
}
