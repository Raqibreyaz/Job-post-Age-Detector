import type { JobTimestampData, Platform } from '../types';

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MIN_VALID_YEAR = 2000;
const MAX_VALID_YEAR = 2100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function detectPlatformFromUrl(url: string | undefined): Platform {
  if (!url) {
    return 'generic';
  }
  let host = '';
  try {
    host = new URL(url, 'https://example.invalid').hostname.toLowerCase();
  } catch {
    host = url.toLowerCase();
  }

  if (host.includes('linkedin.com')) return 'linkedin';
  if (host.includes('naukri.com')) return 'naukri';
  if (host.includes('myworkdayjobs.com') || host.includes('myworkdaysite.com')) return 'workday';
  if (host.includes('greenhouse.io')) return 'greenhouse';
  if (host.includes('lever.co')) return 'lever';
  if (host.includes('ashbyhq.com')) return 'ashby';
  if (host.includes('smartrecruiters.com')) return 'smartrecruiters';
  return 'generic';
}

function normalizeDateString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  if (DATE_ONLY_REGEX.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    if (year >= MIN_VALID_YEAR && year <= MAX_VALID_YEAR) {
      return trimmed;
    }
    return undefined;
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) {
    return undefined;
  }
  const year = new Date(parsedMs).getUTCFullYear();
  if (year < MIN_VALID_YEAR || year > MAX_VALID_YEAR) {
    return undefined;
  }
  return new Date(parsedMs).toISOString();
}

function isJobPostingType(typeValue: unknown): boolean {
  const checkSingle = (val: unknown): boolean => {
    if (typeof val !== 'string') return false;
    const normalized = val.toLowerCase();
    return (
      normalized === 'jobposting' ||
      normalized.endsWith(':jobposting') ||
      normalized.endsWith('/jobposting')
    );
  };

  if (Array.isArray(typeValue)) {
    return typeValue.some(checkSingle);
  }
  return checkSingle(typeValue);
}

function extractIdentifier(node: Record<string, unknown>, pageUrl?: string): string {
  const identifier = node['identifier'];
  if (typeof identifier === 'string' && identifier.trim()) {
    return identifier.trim();
  }
  if (typeof identifier === 'number' && Number.isFinite(identifier)) {
    return String(identifier);
  }
  if (isRecord(identifier)) {
    const val = identifier['value'] ?? identifier['name'];
    if ((typeof val === 'string' || typeof val === 'number') && String(val).trim()) {
      return String(val).trim();
    }
  }

  const idField = node['@id'] ?? node['id'];
  if (typeof idField === 'string' && idField.trim()) {
    return idField.trim();
  }

  const urlField = typeof node['url'] === 'string' ? node['url'].trim() : undefined;
  const candidateUrl = urlField || pageUrl;
  if (candidateUrl) {
    try {
      const parsed = new URL(candidateUrl, 'https://example.invalid');
      const tail = parsed.pathname.split('/').filter(Boolean).pop();
      if (tail) {
        return `url:${tail}`;
      }
      return `url:${parsed.pathname}`;
    } catch {
      return `url:${candidateUrl}`;
    }
  }

  const title = typeof node['title'] === 'string' ? node['title'].trim() : 'job';
  const datePosted = typeof node['datePosted'] === 'string' ? node['datePosted'].trim() : '';
  return `jsonld:${title}:${datePosted}`.slice(0, 120);
}

function extractCompanyName(node: Record<string, unknown>): string | undefined {
  const org = node['hiringOrganization'];
  if (typeof org === 'string' && org.trim()) {
    return org.trim();
  }
  if (isRecord(org) && typeof org['name'] === 'string' && org['name'].trim()) {
    return org['name'].trim();
  }
  return undefined;
}

/**
 * Pure parser for JSON-LD objects (supports single objects, arrays, nested @graph,
 * and mainEntity/itemListElement containers).
 */
export function parseJsonLdObject(data: unknown, pageUrl?: string): JobTimestampData[] {
  const results: JobTimestampData[] = [];
  const seenObjects = new WeakSet<object>();
  const platform = detectPlatformFromUrl(pageUrl);

  const visit = (node: unknown, depth: number): void => {
    if (depth > 12 || node === null || typeof node !== 'object') {
      return;
    }
    if (seenObjects.has(node)) {
      return;
    }
    seenObjects.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, depth + 1);
      }
      return;
    }

    if (!isRecord(node)) {
      return;
    }

    if (isJobPostingType(node['@type'])) {
      const postedAt = normalizeDateString(node['datePosted']);
      if (postedAt) {
        const expiresAt = normalizeDateString(node['validThrough']);
        const title =
          typeof node['title'] === 'string' && node['title'].trim()
            ? node['title'].trim()
            : undefined;
        const url =
          typeof node['url'] === 'string' && node['url'].trim()
            ? node['url'].trim()
            : pageUrl;
        const company = extractCompanyName(node);
        const jobId = extractIdentifier(node, pageUrl);

        results.push({
          jobId,
          postedAt,
          ...(expiresAt ? { expiresAt } : {}),
          isReposted: false,
          source: 'json-ld',
          platform,
          ...(title ? { title } : {}),
          ...(company ? { company } : {}),
          ...(url ? { url } : {})
        });
      }
    }

    if (Array.isArray(node['@graph'])) {
      visit(node['@graph'], depth + 1);
    }
    if (node['mainEntity']) {
      visit(node['mainEntity'], depth + 1);
    }
    if (Array.isArray(node['itemListElement'])) {
      visit(node['itemListElement'], depth + 1);
    }
    if (node['item'] && isRecord(node['item'])) {
      visit(node['item'], depth + 1);
    }
  };

  visit(data, 0);
  return deduplicateRecords(results);
}

function deduplicateRecords(records: JobTimestampData[]): JobTimestampData[] {
  const byId = new Map<string, JobTimestampData>();
  for (const record of records) {
    const existing = byId.get(record.jobId);
    if (!existing) {
      byId.set(record.jobId, record);
      continue;
    }
    byId.set(record.jobId, {
      ...existing,
      ...record,
      expiresAt: record.expiresAt ?? existing.expiresAt,
      title: record.title ?? existing.title,
      company: record.company ?? existing.company,
      url: record.url ?? existing.url
    });
  }
  return Array.from(byId.values());
}

/**
 * Scans all <script type="application/ld+json"> blocks in a Document.
 */
export function scanDocumentJsonLd(
  doc: Document = document,
  pageUrl: string = window.location.href
): JobTimestampData[] {
  const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
  const collected: JobTimestampData[] = [];

  scripts.forEach((script) => {
    const text = script.textContent?.trim();
    if (!text) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      collected.push(...parseJsonLdObject(parsed, pageUrl));
    } catch {
      // Ignore malformed JSON-LD blocks on host pages.
    }
  });

  return deduplicateRecords(collected);
}

function looksLikeJobPage(doc: Document, pageUrl: string, platform: Platform): boolean {
  if (platform !== 'generic') {
    return true;
  }
  const urlLower = pageUrl.toLowerCase();
  const titleLower = (doc.title || '').toLowerCase();
  const jobHintPattern =
    /(?:\/job[s]?\/|\/career[s]?\/|\/position[s]?\/|\/opening[s]?\/|\/role[s]?\/|\/opportunit|requisition|reqid|gh_jid|jobid)/i;
  if (jobHintPattern.test(urlLower)) {
    return true;
  }
  const titleHintPattern = /\b(job|careers?|hiring|engineer|developer|manager|analyst|designer|opening|position)\b/i;
  return titleHintPattern.test(titleLower);
}

const STRICT_JOB_META_SELECTORS = [
  'meta[itemprop="datePosted"]',
  'meta[name="datePosted"]',
  'meta[property="datePosted"]'
];

const GENERIC_META_SELECTORS = [
  'meta[property="article:published_time"]',
  'meta[name="article:published_time"]',
  'meta[property="og:published_time"]',
  'meta[name="publish_date"]',
  'meta[name="DC.date.issued"]'
];

/**
 * Fallback scanner for common <meta> date tags (datePosted, article:published_time).
 */
export function scanDocumentMetaTags(
  doc: Document = document,
  pageUrl: string = window.location.href
): JobTimestampData[] {
  const platform = detectPlatformFromUrl(pageUrl);

  let rawDate: string | undefined;
  for (const selector of STRICT_JOB_META_SELECTORS) {
    const content = doc.querySelector(selector)?.getAttribute('content');
    const normalized = normalizeDateString(content);
    if (normalized) {
      rawDate = normalized;
      break;
    }
  }

  if (!rawDate && looksLikeJobPage(doc, pageUrl, platform)) {
    for (const selector of GENERIC_META_SELECTORS) {
      const content = doc.querySelector(selector)?.getAttribute('content');
      const normalized = normalizeDateString(content);
      if (normalized) {
        rawDate = normalized;
        break;
      }
    }
  }

  if (!rawDate) {
    return [];
  }

  let jobId = `meta:${pageUrl}`;
  try {
    const parsed = new URL(pageUrl);
    const tail = parsed.pathname.split('/').filter(Boolean).pop();
    if (tail) {
      jobId = `meta:${tail}`;
    }
  } catch {
    // Keep fallback jobId
  }

  const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim();
  const title = ogTitle || doc.querySelector('h1')?.textContent?.trim() || undefined;

  return [
    {
      jobId,
      postedAt: rawDate,
      isReposted: false,
      source: 'meta-tag',
      platform,
      ...(title ? { title } : {}),
      url: pageUrl
    }
  ];
}
