import { isValidDoi } from "../lib/wikitext";
import { PersistentCache } from "./cache";

interface CrossrefWork { DOI?: string; title?: string[]; "container-title"?: string[]; publisher?: string; "published-print"?: { "date-parts"?: number[][] }; "published-online"?: { "date-parts"?: number[][] }; author?: { given?: string; family?: string }[]; type?: string; "is-oa"?: boolean; }
interface OpenAlexWork { id?: string; ids?: { wikidata?: string }; }
interface NCBIResult { uid?: string; title?: string; source?: string; lang?: string; }
interface ArXivResult { title?: string; doi?: string; published?: string; }
interface OpenLibraryResult { title?: string; publishers?: string[]; }
interface SemanticScholarResult { externalIds?: { CorpusId?: string }; citationCount?: number; }
interface WaybackResponse { archived_snapshots?: { closest?: { url?: string; timestamp?: string; status?: string } } }
export interface DataCiteResult {
  DOI?: string;
  title?: string[];
  "container-title"?: string[];
  publisher?: string;
  publicationYear?: number;
  "published-print"?: { "date-parts"?: number[][] };
  "published-online"?: { "date-parts"?: number[][] };
  author?: { given?: string; family?: string }[];
  type?: string;
  ISSN?: string[];
  volume?: string;
  issue?: string;
  page?: string;
  language?: string;
}

/** DataCite REST API is JSON:API — everything lives under data.attributes. */
interface DataCiteAttributes {
  doi?: string;
  titles?: { title?: string }[];
  publisher?: string;
  publicationYear?: number;
  dates?: { date?: string; dateType?: string }[];
  creators?: { givenName?: string; familyName?: string; name?: string }[];
  language?: string | null;
  types?: { resourceTypeGeneral?: string };
  container?: {
    title?: string;
    volume?: string;
    issue?: string;
    firstPage?: string;
    lastPage?: string;
    identifier?: string;
    identifierType?: string;
  };
}

const DATACITE_TYPE_MAP: Record<string, string> = {
  JournalArticle: "journal-article",
  Book: "book",
  BookChapter: "book-chapter",
  Dissertation: "dissertation",
  Report: "report",
  ConferenceProceeding: "proceedings-article",
  Dataset: "dataset",
  Preprint: "posted-content",
  Text: "posted-content",
  Software: "other",
  Other: "other",
};

function mapDataCiteAttributes(a: DataCiteAttributes): DataCiteResult {
  const issued = a.dates?.find(d => d.dateType === "Issued")?.date;
  const dateParts = issued ? issued.split("-").map(Number).filter(n => !Number.isNaN(n)) : [];
  const containerTitle = a.container?.title;
  return {
    DOI: a.doi,
    title: a.titles?.map(t => t.title).filter((t): t is string => !!t),
    "container-title": containerTitle ? [containerTitle] : undefined,
    publisher: a.publisher,
    publicationYear: a.publicationYear,
    "published-online": dateParts.length > 0 ? { "date-parts": [dateParts] } : undefined,
    author: a.creators?.map(c => ({ given: c.givenName, family: c.familyName })).filter(c => c.family || c.given),
    type: a.types?.resourceTypeGeneral ? DATACITE_TYPE_MAP[a.types.resourceTypeGeneral] : undefined,
    ISSN: a.container?.identifierType === "ISSN" && a.container.identifier ? [a.container.identifier] : undefined,
    volume: a.container?.volume ? String(a.container.volume) : undefined,
    issue: a.container?.issue ? String(a.container.issue) : undefined,
    page: a.container?.firstPage
      ? `${a.container.firstPage}${a.container.lastPage ? "-" + a.container.lastPage : ""}`
      : undefined,
    language: a.language ?? undefined,
  };
}
interface UnpaywallResult { doi?: string; is_oa?: boolean; best_oa_location?: { url?: string; host_type?: string; }; }

let crossrefEmail = "";
let ncbiKey = "";
let semanticScholarKey = "";

export function setApiKeys(keys: { crossrefEmail?: string; ncbiKey?: string; semanticScholarKey?: string }): void {
  crossrefEmail = keys.crossrefEmail ?? crossrefEmail;
  ncbiKey = keys.ncbiKey ?? ncbiKey;
  semanticScholarKey = keys.semanticScholarKey ?? semanticScholarKey;
}

/** Unpaywall and the Crossref polite pool require a real contact email. */
export function crossrefEmailConfigured(): boolean {
  return crossrefEmail.length > 0 && crossrefEmail.includes("@");
}

// ── Rate limiter (per-domain) ───────────────────────────────────────────────
const domainLimiters = new Map<string, RateLimiter>();

class RateLimiter {
  private queue: (() => void)[] = [];
  private running = 0;
  private lastCall = 0;
  private retryUntil = 0;

  constructor(private maxRps: number) {}

  async add<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(async () => {
        try { resolve(await fn()); } catch (e) { reject(e); }
      });
      this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.running >= 1) return;
    if (this.queue.length === 0) return;
    const now = Date.now();

    if (now < this.retryUntil) {
      setTimeout(() => this.drain(), this.retryUntil - now);
      return;
    }

    const wait = Math.max(0, 1000 / this.maxRps - (now - this.lastCall));
    if (wait > 0) {
      setTimeout(() => this.drain(), wait);
      return;
    }

    this.running++;
    this.lastCall = Date.now();
    const task = this.queue.shift()!;
    try {
      await task();
    } finally {
      this.running--;
      this.drain();
    }
  }

  retryAfter(ms: number): void {
    this.retryUntil = Date.now() + ms;
  }
}

/** Per-hostname rate limits (requests/second). Keyed on exact hostname — no substring guessing. */
const DOMAIN_LIMITS: Record<string, number> = {
  "api.crossref.org": 50,        // polite pool when mailto set; lowered below otherwise
  "eutils.ncbi.nlm.nih.gov": 10, // NCBI best practice with api_key; lowered below otherwise
  "api.semanticscholar.org": 10,
  "export.arxiv.org": 2,
  "openlibrary.org": 2,
  "api.openalex.org": 2,
  "www.ebi.ac.uk": 2,
  "archive.org": 2,
  "api.unpaywall.org": 2,
  "api.datacite.org": 2,
};

function getRateLimiter(domain: string): RateLimiter {
  let limiter = domainLimiters.get(domain);
  if (!limiter) {
    let maxRps = DOMAIN_LIMITS[domain] ?? 2;
    if (domain === "api.crossref.org" && !crossrefEmail) maxRps = 5;
    if (domain === "eutils.ncbi.nlm.nih.gov" && !ncbiKey) maxRps = 3;
    if (domain === "api.semanticscholar.org" && !semanticScholarKey) maxRps = 1;
    limiter = new RateLimiter(maxRps);
    domainLimiters.set(domain, limiter);
  }
  return limiter;
}

// ── In-flight request dedup ──────────────────────────────────────────────────
const inflightRequests = new Map<string, Promise<unknown>>();

function dedupKey(url: string, options?: RequestInit): string {
  if (options?.method === 'POST') {
    // For POST requests, include body in the key for proper dedup
    let body: string;
    if (typeof options.body === "string") body = options.body;
    else if (options.body instanceof URLSearchParams) body = options.body.toString();
    else body = JSON.stringify(options.body);
    return `POST:${url}:${body}`;
  }
  return url;
}

const FETCH_TIMEOUT_MS = 15000;

/**
 * Fetch in the environment that can actually reach the API.
 *
 * In the extension's content script, cross-origin fetch is blocked by the PAGE's
 * Content-Security-Policy (Wikipedia's connect-src list) — host_permissions do not
 * exempt content-script requests. So when running inside the extension we route the
 * request through the background service worker (extension CSP, host permissions).
 * Outside the extension (tests, plain web) we fall back to a direct fetch.
 */
async function transportFetch(url: string, options?: RequestInit, signal?: AbortSignal): Promise<Response> {
  const rt = (globalThis as { browser?: { runtime?: { id?: string; sendMessage?: (m: unknown) => Promise<unknown> } } }).browser?.runtime;
  if (rt?.sendMessage && rt.id) {
    const id = Math.random().toString(36).slice(2);
    const sendAbort = () => {
      try { rt.sendMessage!({ type: "apiAbort", id }).catch(() => { /* background gone */ }); } catch { /* ignore */ }
    };
    if (signal) {
      if (signal.aborted) sendAbort();
      else signal.addEventListener("abort", sendAbort, { once: true });
    }
    const resp = await rt.sendMessage({
      type: "apiFetch", id, url,
      options: { ...options, signal: undefined },
    }) as { ok?: boolean; status?: number; statusText?: string; headers?: Record<string, string>; body?: string } | undefined;
    if (!resp) throw new Error("apiFetch: background returned no response");
    if (!resp.ok && resp.status === 0) throw new Error(resp.statusText || "apiFetch failed");
    const headers = new Headers(resp.headers || {});
    return new Response(resp.body ?? "", { status: resp.status ?? 500, statusText: resp.statusText, headers });
  }
  return globalThis.fetch(url, options);
}

/** Serialized, rate-limited, deduped, retrying fetch. Resolves null when the
 *  request fails after retries, is rate-limited out, or is aborted. */
async function dedupedFetch(url: string, options?: RequestInit, signal?: AbortSignal): Promise<Response | null> {
  const key = dedupKey(url, options);
  const existing = inflightRequests.get(key);
  if (existing) return existing as Promise<Response | null>;
  const promise = (async () => {
    const domain = new URL(url).hostname;
    const limiter = getRateLimiter(domain);
    return await limiter.add(async () => {
      const mergedSignal = signal || AbortSignal.timeout(FETCH_TIMEOUT_MS);
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const fetchOpts: RequestInit = { ...options, signal: mergedSignal };
        try {
          const res = await transportFetch(url, fetchOpts, mergedSignal);
          if (res.status === 429) {
            let retryAfterMs = 0;
            const retryAfter = res.headers?.get("Retry-After");
            if (retryAfter) {
              const secs = parseInt(retryAfter, 10);
              retryAfterMs = Number.isFinite(secs) ? secs * 1000 : Date.parse(retryAfter) - Date.now();
              if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) retryAfterMs = 60000;
              limiter.retryAfter(retryAfterMs);
            }
            if (attempt < maxRetries) {
              const backoff = Math.min(1000 * Math.pow(2, attempt), 30000);
              await new Promise(r => setTimeout(r, Math.max(backoff, retryAfterMs)));
              continue;
            }
            return null;
          }
          if (!res.ok) {
            if (attempt < maxRetries) {
              const backoff = Math.min(1000 * Math.pow(2, attempt), 30000);
              await new Promise(r => setTimeout(r, backoff));
              continue;
            }
            console.debug("[WikiCitationExtension] fetch failed:", url, res.status);
            return null;
          }
          return res;
        } catch (e) {
          if (mergedSignal.aborted) return null;
          if (attempt < maxRetries) {
            const backoff = Math.min(1000 * Math.pow(2, attempt), 30000);
            await new Promise(r => setTimeout(r, backoff));
            continue;
          }
          console.debug("[WikiCitationExtension] fetch error:", url, e);
          return null;
        }
      }
      return null;
    });
  })();
  inflightRequests.set(key, promise);
  try {
    return await promise;
  } finally {
    if (inflightRequests.get(key) === promise) {
      inflightRequests.delete(key);
    }
  }
}

// ── Persistent cache layer ───────────────────────────────────────────────────
const apiCache = new PersistentCache<{ data: unknown; ttl: number }>();
// ── Synchronous in-memory cache (same-run dedup) ─────────────────────────
// IndexedDB writes are async fire-and-forget, so a sequential pipeline stage
// (expand, then authors, then ids) can re-fetch a URL the previous stage just
// stored. This Map lands synchronously and closes that race. IndexedDB stays
// the cross-run layer; both are written on every fetch.
const MEM_CACHE_MAX = 500;
const memCache = new Map<string, { data: unknown; expires: number }>();
// In-flight HEAD probes (direct fetch, no shared limiter): coalesces duplicate
// URL liveness checks within the same batch. Declared here so the test hook
// below can clear it.
const headInflight = new Map<string, Promise<number | null>>();

function memGet(key: string): { data: unknown } | undefined {
  const entry = memCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expires) { memCache.delete(key); return undefined; }
  return { data: entry.data };
}

function memSet(key: string, data: unknown, ttlMs: number): void {
  if (memCache.size >= MEM_CACHE_MAX && !memCache.has(key)) {
    const oldest = memCache.keys().next();
    if (!oldest.done) memCache.delete(oldest.value);
  }
  memCache.set(key, { data, expires: Date.now() + ttlMs });
}

/** @internal test hook: drop same-run cached entries between tests. */
export function _clearMemoryCache(): void {
  memCache.clear();
  headInflight.clear();
}
let cacheTtlMs = 3600000; // 1 hour default
// No retries by default: a failed lookup resolves null immediately, so a batch
// of citations never stalls on backoff sleeps. Users on flaky networks can opt
// back into retries with max_retries in the popup (0-10).
let maxRetries = 0;
/** Failed lookups are cached briefly too, so a broken DOI doesn't re-hammer the API on every run. */
const NULL_CACHE_TTL_MS = 1800000; // 30 minutes

export function setCacheConfig(cacheTtlHours: number, retries: number): void {
  cacheTtlMs = cacheTtlHours * 3600000;
  maxRetries = retries;
}

async function fetchJson<T>(url: string, options?: RequestInit, signal?: AbortSignal): Promise<T | null> {
  const cacheKey = options?.method === 'POST' ? null : `fetch:${url}`;
  if (cacheKey && !signal?.aborted) {
    const mem = memGet(cacheKey);
    if (mem !== undefined) return mem.data as T;
    const cached = await apiCache.get(cacheKey);
    // cached may be undefined (miss) or { data: null } (negative hit) — both handled
    if (cached !== undefined) {
      // Seed the same-run layer. Remaining TTL is unknown (only the original
      // duration is stored), so cap at the duration: staleness stays bounded
      // by the TTL the entry was written with.
      memSet(cacheKey, cached.data, Math.min(cached.ttl, cacheTtlMs));
      return cached.data as T;
    }
  }
  const res = await dedupedFetch(url, options, signal);
  let result: T | null = null;
  if (res) {
    try { result = await res.json() as T; } catch { result = null; }
  }
  if (cacheKey && !signal?.aborted) {
    const ttl = result === null ? NULL_CACHE_TTL_MS : cacheTtlMs;
    memSet(cacheKey, result, ttl);
    apiCache.set(cacheKey, { data: result, ttl }, ttl).catch(() => { /* cache write failure is non-fatal */ });
  }
  return result;
}

function crossrefParams(): string {
  if (!crossrefEmail) return "";
  return "?" + new URLSearchParams({ mailto: crossrefEmail }).toString();
}

function crossrefUrl(path: string): string {
  return `https://api.crossref.org/works/${encodeURIComponent(path)}${crossrefParams()}`;
}

export async function fetchCrossref(doi: string, signal?: AbortSignal): Promise<CrossrefWork | null> {
  // Garbage input never reaches the network: one guard saves a wasted call
  // plus its negative-cache entry on every citation that carries junk.
  if (!isValidDoi(doi)) return null;
  const data = await fetchJson<{ message: CrossrefWork }>(crossrefUrl(doi), undefined, signal);
  return data?.message ?? null;
}

export async function searchCrossrefByTitle(title: string, signal?: AbortSignal): Promise<string | null> {
  const params = new URLSearchParams({ "query.title": title, rows: "1" });
  if (crossrefEmail) params.set("mailto", crossrefEmail);
  const data = await fetchJson<{ message?: { items?: { DOI?: string }[] } }>(`https://api.crossref.org/works?${params}`, undefined, signal);
  return data?.message?.items?.[0]?.DOI ?? null;
}

export async function fetchOpenAlex(doi: string, signal?: AbortSignal): Promise<OpenAlexWork | null> {
  if (!isValidDoi(doi)) return null;
  return fetchJson<OpenAlexWork>(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}`, undefined, signal);
}

function ncbiUrl(db: string, extra: Record<string, string>): string {
  const params = new URLSearchParams({ db, retmode: "json", ...extra });
  if (ncbiKey) params.set("api_key", ncbiKey);
  return `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?${params}`;
}

export async function fetchNCBISummary(pmid: string, signal?: AbortSignal): Promise<NCBIResult | null> {
  const data = await fetchJson<{ result?: Record<string, NCBIResult> }>(ncbiUrl("pubmed", { id: pmid }), undefined, signal);
  return data?.result?.[pmid] ?? null;
}

export async function searchNCBIPmid(doi: string, signal?: AbortSignal): Promise<string | null> {
  if (!isValidDoi(doi)) return null;
  if (signal?.aborted) return null;
  const params = new URLSearchParams({ db: "pubmed", retmode: "json", term: `${doi}[doi]` });
  if (ncbiKey) params.set("api_key", ncbiKey);
  const data = await fetchJson<{ esearchresult?: { idlist?: string[] } }>(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?${params}`, undefined, signal);
  return data?.esearchresult?.idlist?.[0] ?? null;
}

export async function searchNCBIPmc(pmid: string, signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted) return null;
  const params = new URLSearchParams({ db: "pmc", retmode: "json", term: `${pmid}[pmid]` });
  if (ncbiKey) params.set("api_key", ncbiKey);
  const data = await fetchJson<{ esearchresult?: { idlist?: string[] } }>(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?${params}`, undefined, signal);
  return data?.esearchresult?.idlist?.[0] ?? null;
}

export async function fetchArXiv(arxivId: string, signal?: AbortSignal): Promise<ArXivResult | null> {
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`;
  const cacheKey = `fetch:${url}`;
  if (!signal?.aborted) {
    const mem = memGet(cacheKey);
    if (mem !== undefined) return mem.data as ArXivResult | null;
    const cached = await apiCache.get(cacheKey);
    if (cached !== undefined) {
      memSet(cacheKey, cached.data, Math.min(cached.ttl, cacheTtlMs));
      return cached.data as ArXivResult | null;
    }
  }
  const res = await dedupedFetch(url, undefined, signal);
  if (!res) {
    if (!signal?.aborted) {
      memSet(cacheKey, null, NULL_CACHE_TTL_MS);
      apiCache.set(cacheKey, { data: null, ttl: NULL_CACHE_TTL_MS }, NULL_CACHE_TTL_MS).catch(() => { /* non-fatal */ });
    }
    return null;
  }
  let xml: string;
  try { xml = await res.text(); } catch { return null; }
  const titleM = xml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const doiM = xml.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/i) || xml.match(/<doi[^>]*>([\s\S]*?)<\/doi>/i);
  const publishedM = xml.match(/<published[^>]*>([\s\S]*?)<\/published>/i);
  const result: ArXivResult = {};
  if (titleM) result.title = titleM[1].trim();
  if (doiM) result.doi = doiM[1].trim();
  if (publishedM) result.published = publishedM[1].trim();
  const parsed = Object.keys(result).length > 0 ? result : null;
  if (!signal?.aborted) {
    const ttl = parsed === null ? NULL_CACHE_TTL_MS : cacheTtlMs;
    memSet(cacheKey, parsed, ttl);
    apiCache.set(cacheKey, { data: parsed, ttl }, ttl).catch(() => { /* non-fatal */ });
  }
  return parsed;
}

export async function fetchOpenLibrary(isbn: string, signal?: AbortSignal): Promise<OpenLibraryResult | null> {
  return fetchJson<OpenLibraryResult>(`https://openlibrary.org/isbn/${encodeURIComponent(isbn)}.json`, undefined, signal);
}

export async function fetchSemanticScholar(doi: string, signal?: AbortSignal): Promise<SemanticScholarResult | null> {
  if (!isValidDoi(doi)) return null;
  if (signal?.aborted) return null;
  const headers: Record<string, string> = {};
  if (semanticScholarKey) headers["x-api-key"] = semanticScholarKey;
  return fetchJson<SemanticScholarResult>(
    `https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(doi)}?fields=externalIds,citationCount`,
    { headers }, signal
  );
}

export async function headUrl(url: string, signal?: AbortSignal): Promise<number | null> {
  const cacheKey = `head:${url}`;
  if (!signal?.aborted) {
    const mem = memGet(cacheKey);
    // Only statuses are cached (never failures): a dead host may come back.
    if (mem !== undefined) return mem.data as number | null;
    const existing = headInflight.get(url);
    if (existing) return existing;
  }
  const promise = (async (): Promise<number | null> => {
    try {
      // Deliberately direct, no retry loop, no proxy: the page CSP blocks most
      // cross-origin targets instantly — retrying a blocked request costs seconds.
      // The 5s cap prevents a blackholed host from hanging the pipeline.
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      if (signal) {
        if (signal.aborted) { clearTimeout(timeout); controller.abort(); }
        else signal.addEventListener("abort", () => controller.abort(), { once: true });
      }
      try {
        const res = await globalThis.fetch(url, { method: "HEAD", signal: controller.signal });
        memSet(cacheKey, res.status, cacheTtlMs);
        return res.status;
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      return null;
    }
  })();
  if (signal?.aborted) return promise;
  headInflight.set(url, promise);
  try {
    return await promise;
  } finally {
    if (headInflight.get(url) === promise) headInflight.delete(url);
  }
}

export async function checkWayback(url: string, signal?: AbortSignal): Promise<WaybackResponse | null> {
  const params = new URLSearchParams({ url });
  return fetchJson<WaybackResponse>(`https://archive.org/wayback/available?${params}`, undefined, signal);
}

/** web.archive.org is aggressive about save bursts — serialize at 1/sec max. */
const saveLimiter = new RateLimiter(1);

export async function saveWayback(url: string, signal?: AbortSignal): Promise<boolean> {
  // Fire-and-forget callers must not queue saves after the user cancelled.
  if (signal?.aborted) return false;
  try {
    const res = await saveLimiter.add(async () => {
      const merged = signal || AbortSignal.timeout(30000);
      // web.archive.org is NOT in Wikipedia's CSP allowlist — must go through the background proxy
      return await transportFetch(`https://web.archive.org/save/${encodeURIComponent(url)}`, { method: "POST", signal: merged }, merged);
    });
    // 429 means "already saved / save queued" — treat as success for this endpoint
    return res.status === 200 || res.status === 429;
  } catch {
    return false;
  }
}

export async function fetchCrossrefAuthors(doi: string, signal?: AbortSignal): Promise<[string, string][] | null> {
  if (!isValidDoi(doi)) return null;
  const data = await fetchJson<{ message?: { author?: { given?: string; family?: string }[] } }>(crossrefUrl(doi), undefined, signal);
  const authors = data?.message?.author;
  if (!authors) return null;
  return authors.map(a => [a.family ?? "", a.given ?? ""] as [string, string]);
}

export async function fetchDataCite(doi: string, signal?: AbortSignal): Promise<DataCiteResult | null> {
  if (!isValidDoi(doi)) return null;
  const raw = await fetchJson<{ data?: { attributes?: DataCiteAttributes } }>(
    `https://api.datacite.org/dois/${encodeURIComponent(doi)}`, undefined, signal
  );
  if (!raw?.data?.attributes) return null;
  return mapDataCiteAttributes(raw.data.attributes);
}

export async function fetchUnpaywall(doi: string, signal?: AbortSignal): Promise<UnpaywallResult | null> {
  // Unpaywall requires a real contact email; a placeholder gets the IP blocked.
  // No email configured means no call, even if a caller forgets the guard.
  if (!crossrefEmailConfigured()) return null;
  if (!isValidDoi(doi)) return null;
  return fetchJson<UnpaywallResult>(`https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(crossrefEmail)}`, undefined, signal);
}

// ── MediaWiki API helpers ──────────────────────────────────────────────

export async function fetchEditToken(apiBase: string): Promise<string | null> {
  const params = new URLSearchParams({
    action: "query", format: "json", meta: "tokens", type: "csrf", origin: "*",
  });
  try {
    const res = await globalThis.fetch(`${apiBase}?${params}`);
    if (!res.ok) return null;
    const data = await res.json() as { query?: { tokens?: { csrtoken?: string } } };
    return data?.query?.tokens?.csrtoken ?? null;
  } catch {
    return null;
  }
}

export async function editPage(
  apiBase: string,
  title: string,
  text: string,
  summary: string,
  signal?: AbortSignal
): Promise<boolean> {
  const token = await fetchEditToken(apiBase);
  if (!token) return false;

  const formData = new URLSearchParams({
    action: "edit",
    format: "json",
    title,
    text,
    summary,
    token,
    origin: "*",
  });
  try {
    const res = await globalThis.fetch(apiBase, {
      method: "POST",
      body: formData,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal,
    });
    if (!res.ok) return false;
    const data = await res.json() as { edit?: { result?: string } };
    return data?.edit?.result === "Success";
  } catch {
    return false;
  }
}
