import { fetchCrossref, fetchNCBISummary, fetchArXiv, fetchOpenLibrary, fetchDataCite, fetchUnpaywall, searchNCBIPmid, searchNCBIPmc, searchCrossrefByTitle, crossrefEmailConfigured } from "./api";
import type { DataCiteResult } from "./api";
import { normalizeDate } from "./dates";
import { fixIsbn } from "./cleanup";
import { extractDoiFromUrl } from "./wikitext";

const LANGUAGE_MAP: Record<string, string> = {
  fr: "French", de: "German", es: "Spanish", it: "Italian", pt: "Portuguese",
  ru: "Russian", ja: "Japanese", zh: "Chinese", ar: "Arabic", nl: "Dutch",
  ko: "Korean", sv: "Swedish", no: "Norwegian", da: "Danish", fi: "Finnish",
  pl: "Polish", tr: "Turkish", he: "Hebrew", th: "Thai", cs: "Czech",
  hu: "Hungarian", ro: "Romanian", uk: "Ukrainian", el: "Greek", id: "Indonesian",
  ms: "Malay", vi: "Vietnamese", bn: "Bengali", ta: "Tamil", te: "Telugu",
  mr: "Marathi", hi: "Hindi",
};

function detectWikiLanguage(): string | null {
  if (typeof document === "undefined") return null;
  const htmlLang = document.documentElement.lang?.split("-")[0]?.toLowerCase();
  if (htmlLang && htmlLang !== "en") return htmlLang;
  try {
    const host = window.location.hostname;
    const subdomain = host.split(".")[0];
    if (subdomain && subdomain !== "www" && subdomain.length === 2) return subdomain;
  } catch { /* ignore */ }
  return "en";
}

function normalizeLanguageCode(lang: string): string | null {
  const lower = lang.trim().toLowerCase();
  if (lower.length === 2 && /^[a-z]{2}$/.test(lower)) return lower;
  for (const [code, name] of Object.entries(LANGUAGE_MAP)) {
    if (name.toLowerCase() === lower || name.toLowerCase().startsWith(lower)) return code;
  }
  return null;
}

export function cleanPublisher(name: string): string {
  const original = name.trim();
  if (!original) return original;
  let result = original;
  result = result.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const pressMatch = result.match(/(?:,\s*)?Press$/);
  if (pressMatch) {
    const before = result.slice(0, pressMatch.index).trimEnd();
    const lastWord = before.split(/\s+/).pop();
    if (lastWord && lastWord !== "University" && lastWord !== "Oxford") {
      result = before;
    }
  } else {
    const suffixes = ["Inc.", "Inc", "Ltd.", "Ltd", "Limited", "GmbH", "AG", "S.A.", "S.p.A.", "B.V.", "Verlag", "Publishing", "Publications"];
    for (const s of suffixes) {
      const re = new RegExp(`(?:,\\s*)?${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
      if (re.test(result)) {
        result = result.replace(re, "").trim();
        break;
      }
    }
  }
  return result || original;
}

export function cleanJournal(name: string): string {
  const original = name.trim();
  if (!original) return original;
  const result = original.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return result || original;
}

const CROSSREF_TYPE_MAP: Record<string, string> = {
  "journal-article": "cite journal",
  "journal-issue": "cite journal",
  "book-chapter": "cite book",
  "monograph": "cite book",
  "reference-book": "cite book",
  "book": "cite book",
  "book-set": "cite book",
  "edited-book": "cite book",
  "proceedings": "cite conference",
  "proceedings-article": "cite conference",
  "report": "cite report",
  "report-series": "cite report",
  "dissertation": "cite thesis",
  "posted-content": "cite web",
  "dataset": "cite web",
  "standard": "cite web",
  "peer-review": "cite journal",
  "other": "cite web",
};

function crossrefTypeToCite(type: string): string | null {
  return CROSSREF_TYPE_MAP[type] || "cite web";
}

function fmtCrossrefDate(parts: number[]): string {
  const [y, m, d] = parts;
  if (y && m && d) return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (y && m) return `${y}-${String(m).padStart(2, "0")}`;
  return String(y);
}

function fmtAuthors(authors: { given?: string; family?: string }[]): string {
  return authors.map(a => {
    const last = (a.family ?? "").trim();
    const first = (a.given ?? "").trim();
    return first ? `${last}, ${first}` : last;
  }).filter(Boolean).join("; ");
}

const CORE_FIELDS = ["title", "date", "journal", "author", "author1", "publisher", "volume", "issue", "pages", "doi", "issn"];

function hasAllCoreFields(params: Record<string, string>): boolean {
  return CORE_FIELDS.every(f => params[f]?.trim());
}

export async function expandCitation(
  citation: { template: string; params: Record<string, string>; raw: string },
  options: { templateType?: string; force?: boolean; mode?: "incremental" | "force" },
  signal?: AbortSignal
): Promise<{
  params: Record<string, string>;
  changes: string[];
  /** Author list from the Crossref/DataCite response, when present. Lets the
   *  authors stage reuse it instead of re-hitting the same Crossref URL. */
  crossrefAuthors?: [string, string][] | null;
  /** NCBI lookups already attempted here. The ids stage skips repeating them:
   *  a miss would fire the byte-identical esearch twice per citation. */
  lookedUpPmid?: boolean;
  lookedUpPmc?: boolean;
}> {
  const params = { ...citation.params };
  const changes: string[] = [];
  const force = options.force || options.mode === "force";
  const fill = (k: string) => force || !params[k]?.trim();

  if (signal?.aborted) return { params, changes };
  if (!force && hasAllCoreFields(params)) return { params, changes };

  let doi = params.doi?.trim() || null;
  if (!doi && params.url) {
    const extracted = extractDoiFromUrl(params.url);
    if (extracted) { params.doi = extracted; doi = extracted; changes.push("extracted-doi"); }
  }

  const pmid = params.pmid?.trim() || null;
  const arxiv = params.arxiv?.trim() || null;
  const rawIsbn = params.isbn?.trim() || null;
  const isbn = rawIsbn ? fixIsbn(rawIsbn) : null;

  const wikiLang = detectWikiLanguage();

  let crossrefAuthors: [string, string][] | null = null;
  let lookedUpPmid = false;
  let lookedUpPmc = false;

  if (doi) {
    // Only fire the APIs that can fill a missing field — no unconditional fanout.
    // DataCite only matters as a fallback when core fields are absent, or for
    // language detection on non-English wikis. Unpaywall requires a real email.
    const needDataCite =
      (wikiLang !== "en" && !params.language) || !params.title || !params.date || !params.publisher;
    const needPmid = !params.pmid;
    const [crossrefResult, dataCiteResult, pmidResult, unpaywallResult] = await Promise.allSettled([
      fetchCrossref(doi, signal),
      needDataCite ? fetchDataCite(doi, signal).catch(() => null) : Promise.resolve(null),
      needPmid ? searchNCBIPmid(doi, signal) : Promise.resolve(null),
      !params["url"] && !params["doi-access"] && crossrefEmailConfigured()
        ? fetchUnpaywall(doi, signal)
        : Promise.resolve(null),
    ]);

    // Process CrossRef/DataCite metadata (whichever resolved first)
    const crossrefData = crossrefResult.status === 'fulfilled' ? crossrefResult.value : null;
    const dataCiteData = dataCiteResult.status === 'fulfilled' ? dataCiteResult.value : null;
    const data = crossrefData || dataCiteData;
    if (data) {
      const extra = data as Record<string, any>;
      if (extra.title?.[0] && fill("title")) { params.title = extra.title[0]; changes.push("expanded-title"); }
      if (extra["container-title"]?.[0] && fill("journal")) { params.journal = cleanJournal(extra["container-title"][0]); changes.push("expanded-journal"); }
      const dp = extra["published-print"]?.["date-parts"]?.[0] ?? extra["published-online"]?.["date-parts"]?.[0]
        ?? (extra.publicationYear ? [extra.publicationYear] : null);
      if (dp && fill("date")) { params.date = normalizeDate(fmtCrossrefDate(dp)); changes.push("expanded-date"); }
      if (data.publisher && fill("publisher")) { params.publisher = cleanPublisher(data.publisher); changes.push("expanded-publisher"); }
      if (extra.volume && fill("volume")) { params.volume = String(extra.volume); changes.push("expanded-volume"); }
      if (extra.issue && fill("issue")) { params.issue = String(extra.issue); changes.push("expanded-issue"); }
      if (extra.page && fill("pages")) { params.pages = String(extra.page); changes.push("expanded-pages"); }
      if (extra["DOI"] && fill("doi")) { params.doi = extra["DOI"]; changes.push("expanded-doi"); }
      if (extra.ISSN?.[0] && fill("issn")) { params.issn = extra.ISSN[0]; changes.push("expanded-issn"); }
      if (extra.author?.length && fill("author1")) { const a = fmtAuthors(extra.author); if (a) { params.author1 = a; changes.push("expanded-authors"); } }
      if (extra.author?.length) {
        crossrefAuthors = extra.author.map((a: { family?: string; given?: string }) => [(a.family ?? "").trim(), (a.given ?? "").trim()] as [string, string]);
      }
      if (extra.type && fill("type")) {
        const ct = crossrefTypeToCite(extra.type);
        if (ct) { params["_template_hint"] = ct; changes.push("expanded-type"); }
      }
      if (Array.isArray(extra.subject) && extra.subject.length > 0 && fill("subject")) {
        const subs = extra.subject.slice(0, 5).join("; ");
        if (subs) { params.subject = subs; changes.push("expanded-subject"); }
      }
      const dcData = data as DataCiteResult;
      if (dcData.language && !params.language && wikiLang !== "en") {
        const normalized = normalizeLanguageCode(dcData.language);
        if (normalized && normalized !== wikiLang) {
          params.language = normalized;
          changes.push("expanded-language");
        }
      }
    }

    // Handle PMID search result (parallel, no dependency on crossref)
    if (needPmid) lookedUpPmid = true;
    if (!params.pmid && pmidResult.status === 'fulfilled' && pmidResult.value) {
      params.pmid = pmidResult.value;
      changes.push("found-pmid");
    }

    // PMC search depends on PMID — only fires when that's available
    const foundPmidValue = pmidResult.status === 'fulfilled' ? pmidResult.value : null;
    if (!params.pmc && (params.pmid || foundPmidValue) && !signal?.aborted) {
      lookedUpPmc = true;
      const pmidToUse = params.pmid || foundPmidValue!;
      const foundPmc = await searchNCBIPmc(pmidToUse, signal);
      if (foundPmc) { params.pmc = foundPmc; changes.push("found-pmc"); }
    }

    // Handle Unpaywall OA URL result (parallel, no dependency)
    if (!params["url"] && !params["doi-access"]
        && unpaywallResult.status === 'fulfilled' && unpaywallResult.value) {
      const oa = unpaywallResult.value;
      if (oa?.best_oa_location?.url && fill("url")) {
        params["url"] = oa.best_oa_location.url;
        params["url-access"] = "free";
        changes.push("expanded-oa-url");
      }
    }
  }

  if (pmid && (fill("title") || fill("date") || fill("journal") || fill("pages")) && !signal?.aborted) {
    const data = await fetchNCBISummary(pmid, signal);
    if (data) {
      if (data.title && fill("title")) { params.title = data.title; changes.push("expanded-title"); }
      if (data.source && fill("journal")) { params.journal = cleanJournal(data.source); changes.push("expanded-journal"); }
      const ext = data as Record<string, any>;
      if (ext.pubdate && fill("date")) { params.date = normalizeDate(ext.pubdate); changes.push("expanded-date"); }
      if (ext.elocationid && fill("pages")) { params.pages = ext.elocationid; changes.push("expanded-pages"); }
      if (data.lang && !params.language && wikiLang !== "en") {
        const normalized = normalizeLanguageCode(data.lang);
        if (normalized && normalized !== wikiLang) {
          params.language = normalized;
          changes.push("expanded-language");
        }
      }
    }
  }

  if (arxiv && (fill("title") || fill("date") || fill("doi")) && !signal?.aborted) {
    const data = await fetchArXiv(arxiv, signal);
    if (data) {
      if (data.title && fill("title")) { params.title = data.title; changes.push("expanded-title"); }
      if (data.doi && fill("doi")) {
        params.doi = data.doi; changes.push("expanded-doi");
        if (!params.pmid && !signal?.aborted) {
          lookedUpPmid = true;
          const foundPmid = await searchNCBIPmid(data.doi, signal);
          if (foundPmid) { params.pmid = foundPmid; changes.push("found-pmid"); }
        }
      }
      if (data.published && fill("date")) { params.date = normalizeDate(data.published); changes.push("expanded-date"); }
    }
  }

  if (isbn && (fill("title") || fill("publisher")) && !signal?.aborted) {
    const data = await fetchOpenLibrary(isbn, signal);
    if (data) {
      if (data.title && fill("title")) { params.title = data.title; changes.push("expanded-title"); }
      if (data.publishers?.length && fill("publisher")) { params.publisher = cleanPublisher(data.publishers.join(", ")); changes.push("expanded-publisher"); }
    }
  }

  if (!doi && !pmid && !arxiv && !isbn && params.title && !signal?.aborted) {
    const foundDoi = await searchCrossrefByTitle(params.title, signal);
    if (foundDoi) { params.doi = foundDoi; changes.push("found-doi-by-title"); }
  }

  return { params, changes, crossrefAuthors, lookedUpPmid, lookedUpPmc };
}
