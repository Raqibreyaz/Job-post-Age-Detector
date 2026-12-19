import type { JobTimestampData, PlatformAdapter } from '../types';
import { MS_PER_DAY } from '../utils/date';

const MIN_EPOCH_MS = Date.UTC(2000, 0, 1);
const MAX_EPOCH_MS = Date.UTC(2100, 0, 1);
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIsoFromEpochMs(value: unknown): string | undefined {
  let num: number | undefined;
  if (typeof value === 'number' && Number.isFinite(value)) {
    num = value;
  } else if (typeof value === 'string' && /^\d{10,13}$/.test(value.trim())) {
    num = Number(value.trim());
  }

  if (num === undefined) {
    return undefined;
  }

  // Handle Unix seconds if encountered (10-digit timestamp)
  const ms = num >= 1e9 && num < 1e11 ? num * 1000 : num;
  if (ms < MIN_EPOCH_MS || ms > MAX_EPOCH_MS) {
    return undefined;
  }
  return new Date(ms).toISOString();
}

function toIsoFromDateValue(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return toIsoFromEpochMs(value);
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  if (/^\d{10,13}$/.test(trimmed)) {
    return toIsoFromEpochMs(trimmed);
  }

  if (DATE_ONLY_REGEX.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    if (year >= 2000 && year <= 2100) {
      return trimmed;
    }
    return undefined;
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs) || parsedMs < MIN_EPOCH_MS || parsedMs > MAX_EPOCH_MS) {
    return undefined;
  }
  return new Date(parsedMs).toISOString();
}

function extractNumericId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return String(Math.trunc(value));
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^\d{5,}$/.test(trimmed)) {
    return trimmed;
  }
  const urnMatch = /:\(?(\d{5,})(?:\D|$)/.exec(trimmed);
  if (urnMatch?.[1]) {
    return urnMatch[1];
  }
  const urlMatch = /(?:\/jobs\/view\/|currentJobId=|jobId=)(\d{5,})/i.exec(trimmed);
  if (urlMatch?.[1]) {
    return urlMatch[1];
  }
  return undefined;
}

function getHostname(url: string): string {
  try {
    return new URL(url, 'https://example.invalid').hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isRepostedByDelta(postedIso: string, originalIso: string | undefined): boolean {
  if (!originalIso) {
    return false;
  }
  const postedMs = Date.parse(postedIso);
  const originalMs = Date.parse(originalIso);
  if (Number.isNaN(postedMs) || Number.isNaN(originalMs)) {
    return false;
  }
  return Math.abs(postedMs - originalMs) > MS_PER_DAY;
}

function mergeRecord(existing: JobTimestampData | undefined, incoming: JobTimestampData): JobTimestampData {
  if (!existing) {
    return incoming;
  }

  const postedAt = incoming.postedAt || existing.postedAt;
  const originalPostedAt = incoming.originalPostedAt ?? existing.originalPostedAt;
  const isReposted =
    incoming.isReposted ||
    existing.isReposted ||
    isRepostedByDelta(postedAt, originalPostedAt);

  return {
    ...existing,
    ...incoming,
    postedAt,
    ...(originalPostedAt ? { originalPostedAt } : {}),
    expiresAt: incoming.expiresAt ?? existing.expiresAt,
    isReposted,
    title: incoming.title ?? existing.title,
    company: incoming.company ?? existing.company,
    url: incoming.url ?? existing.url
  };
}

function extractString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return undefined;
}

/**
 * 1. LinkedIn Voyager API Parser
 * Recursively scans Voyager JSON payloads (including normalized `included` arrays)
 * for `listedAt` and `originalListedAt` (epoch ms). Flags `isReposted = true` if they
 * differ by more than 24 hours.
 */
export function parseLinkedInPayload(payload: unknown): JobTimestampData[] {
  const byId = new Map<string, JobTimestampData>();
  const titlesById = new Map<string, string>();
  const companiesById = new Map<string, string>();
  const seen = new WeakSet<object>();

  const extractLinkedInJobId = (obj: Record<string, unknown>): string | undefined => {
    const idCandidates = [
      obj['jobPostingId'],
      obj['preDashNormalizedJobPostingUrn'],
      obj['jobPostingUrn'],
      obj['entityUrn'],
      obj['dashEntityUrn'],
      obj['trackingUrn'],
      obj['objectUrn'],
      obj['id']
    ];
    for (const candidate of idCandidates) {
      const id = extractNumericId(candidate);
      if (id) {
        return id;
      }
    }
    return undefined;
  };

  const visit = (node: unknown, depth: number): void => {
    if (depth > 16 || node === null || typeof node !== 'object') {
      return;
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, depth + 1);
      }
      return;
    }

    if (!isRecord(node)) {
      return;
    }

    const jobId = extractLinkedInJobId(node);
    const title = extractString(node, ['title', 'jobTitle']);
    const company = extractString(node, ['companyName', 'formattedCompanyName']);

    if (jobId && title && !titlesById.has(jobId)) {
      titlesById.set(jobId, title);
    }
    if (jobId && company && !companiesById.has(jobId)) {
      companiesById.set(jobId, company);
    }

    const listedAtIso = toIsoFromEpochMs(node['listedAt']);
    const originalListedAtIso = toIsoFromEpochMs(node['originalListedAt']);

    if (jobId && (listedAtIso || originalListedAtIso)) {
      const postedAt = listedAtIso ?? originalListedAtIso;
      if (postedAt) {
        const expiresAt =
          toIsoFromEpochMs(node['expireAt']) ?? toIsoFromEpochMs(node['expiresAt']);
        const reposted = isRepostedByDelta(postedAt, originalListedAtIso);
        const record: JobTimestampData = {
          jobId,
          postedAt,
          ...(originalListedAtIso ? { originalPostedAt: originalListedAtIso } : {}),
          ...(expiresAt ? { expiresAt } : {}),
          isReposted: reposted,
          source: 'voyager-api',
          platform: 'linkedin',
          ...(title ? { title } : {}),
          ...(company ? { company } : {}),
          url: `https://www.linkedin.com/jobs/view/${jobId}/`
        };
        byId.set(jobId, mergeRecord(byId.get(jobId), record));
      }
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        visit(value, depth + 1);
      }
    }
  };

  visit(payload, 0);

  // Backfill titles/companies collected from sibling normalized Voyager entities
  for (const [jobId, record] of byId.entries()) {
    const title = record.title ?? titlesById.get(jobId);
    const company = record.company ?? companiesById.get(jobId);
    if (title !== record.title || company !== record.company) {
      byId.set(jobId, {
        ...record,
        ...(title ? { title } : {}),
        ...(company ? { company } : {})
      });
    }
  }

  return Array.from(byId.values());
}

/**
 * 2. Naukri Parser
 * Extracts `createdDate` (epoch ms) and job IDs from internal job search/detail JSON payloads.
 */
export function parseNaukriPayload(payload: unknown): JobTimestampData[] {
  const byId = new Map<string, JobTimestampData>();
  const seen = new WeakSet<object>();

  const extractNaukriId = (obj: Record<string, unknown>): string | undefined => {
    const direct = obj['jobId'] ?? obj['id'];
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }
    if (typeof direct === 'number' && Number.isFinite(direct)) {
      return String(Math.trunc(direct));
    }
    const jdUrl = extractString(obj, ['jdURL', 'staticUrl', 'url']);
    if (jdUrl) {
      const match = /-(\d{6,})(?:[/?#]|$)/.exec(jdUrl);
      if (match?.[1]) {
        return match[1];
      }
    }
    return undefined;
  };

  const visit = (node: unknown, depth: number): void => {
    if (depth > 14 || node === null || typeof node !== 'object') {
      return;
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, depth + 1);
      }
      return;
    }

    if (!isRecord(node)) {
      return;
    }

    const postedAt = toIsoFromDateValue(node['createdDate']);
    const jobId = extractNaukriId(node);
    if (postedAt && jobId) {
      const expiresAt =
        toIsoFromDateValue(node['expiryDate']) ?? toIsoFromDateValue(node['validTill']);
      const title = extractString(node, ['title', 'jobTitle']);
      const company = extractString(node, ['companyName', 'company']);
      const rawUrl = extractString(node, ['jdURL', 'staticUrl', 'url']);
      const url = rawUrl
        ? rawUrl.startsWith('http')
          ? rawUrl
          : `https://www.naukri.com${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`
        : undefined;

      const record: JobTimestampData = {
        jobId,
        postedAt,
        ...(expiresAt ? { expiresAt } : {}),
        isReposted: false,
        source: 'naukri-api',
        platform: 'naukri',
        ...(title ? { title } : {}),
        ...(company ? { company } : {}),
        ...(url ? { url } : {})
      };
      byId.set(jobId, mergeRecord(byId.get(jobId), record));
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        visit(value, depth + 1);
      }
    }
  };

  visit(payload, 0);
  return Array.from(byId.values());
}

/**
 * 3. Workday Parser (*.myworkdayjobs.com)
 * Extracts ISO `startDate` and `endDate` from `/wday/cxs/...` job detail JSON responses.
 */
export function parseWorkdayPayload(payload: unknown, requestUrl?: string): JobTimestampData[] {
  const byId = new Map<string, JobTimestampData>();

  const extractWorkdayId = (obj: Record<string, unknown>, fallbackUrl?: string): string | undefined => {
    const reqId = extractString(obj, ['jobReqId', 'requisitionId', 'id']);
    if (reqId) {
      return reqId;
    }
    const path = extractString(obj, ['externalPath', 'externalUrl']) ?? fallbackUrl;
    if (path) {
      const cleaned = path.split('?')[0] ?? path;
      const tail = cleaned.split('/').filter(Boolean).pop();
      if (tail) {
        return tail;
      }
    }
    return undefined;
  };

  const handleCandidate = (obj: Record<string, unknown>, fallbackUrl?: string): void => {
    const postedAt = toIsoFromDateValue(obj['startDate']);
    if (!postedAt) {
      return;
    }
    const jobId = extractWorkdayId(obj, fallbackUrl);
    if (!jobId) {
      return;
    }
    const expiresAt = toIsoFromDateValue(obj['endDate']);
    const title = extractString(obj, ['title']);
    const url = extractString(obj, ['externalUrl']) ?? fallbackUrl;
    const hiringOrg = isRecord(obj['hiringOrganization'])
      ? extractString(obj['hiringOrganization'], ['name'])
      : undefined;

    const record: JobTimestampData = {
      jobId,
      postedAt,
      ...(expiresAt ? { expiresAt } : {}),
      isReposted: false,
      source: 'workday-cxs',
      platform: 'workday',
      ...(title ? { title } : {}),
      ...(hiringOrg ? { company: hiringOrg } : {}),
      ...(url ? { url } : {})
    };
    byId.set(jobId, mergeRecord(byId.get(jobId), record));
  };

  if (isRecord(payload)) {
    if (isRecord(payload['jobPostingInfo'])) {
      handleCandidate(payload['jobPostingInfo'], requestUrl);
    } else {
      handleCandidate(payload, requestUrl);
    }

    if (Array.isArray(payload['jobPostings'])) {
      for (const item of payload['jobPostings']) {
        if (isRecord(item)) {
          handleCandidate(item, requestUrl);
        }
      }
    }
  }

  return Array.from(byId.values());
}

/**
 * 4. Greenhouse Parser
 * Extracts `first_published` and `updated_at`. Uses `first_published` as the true
 * posted date so routine typo edits do not mask old postings.
 */
export function parseGreenhousePayload(payload: unknown): JobTimestampData[] {
  const byId = new Map<string, JobTimestampData>();
  const seen = new WeakSet<object>();

  const visit = (node: unknown, depth: number): void => {
    if (depth > 12 || node === null || typeof node !== 'object') {
      return;
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, depth + 1);
      }
      return;
    }

    if (!isRecord(node)) {
      return;
    }

    const firstPublished = toIsoFromDateValue(node['first_published']);
    const updatedAt = toIsoFromDateValue(node['updated_at']);
    const rawId = node['id'] ?? node['internal_job_id'];
    const jobId =
      typeof rawId === 'number' || (typeof rawId === 'string' && rawId.trim())
        ? String(rawId).trim()
        : undefined;

    if (jobId && (firstPublished || updatedAt)) {
      const postedAt = firstPublished ?? updatedAt;
      if (postedAt) {
        const title = extractString(node, ['title']);
        const company = extractString(node, ['company_name']);
        const url = extractString(node, ['absolute_url', 'url']);

        const record: JobTimestampData = {
          jobId,
          postedAt,
          ...(firstPublished && updatedAt && firstPublished !== updatedAt
            ? { originalPostedAt: firstPublished }
            : {}),
          isReposted: false,
          source: 'greenhouse-api',
          platform: 'greenhouse',
          ...(title ? { title } : {}),
          ...(company ? { company } : {}),
          ...(url ? { url } : {})
        };
        byId.set(jobId, mergeRecord(byId.get(jobId), record));
      }
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        visit(value, depth + 1);
      }
    }
  };

  visit(payload, 0);
  return Array.from(byId.values());
}

/**
 * 5. Lever Parser
 * Extracts `createdAt` (epoch ms) from posting arrays or single job payloads.
 */
export function parseLeverPayload(payload: unknown): JobTimestampData[] {
  const byId = new Map<string, JobTimestampData>();

  const handleItem = (item: unknown): void => {
    if (!isRecord(item)) {
      return;
    }
    const createdAt = toIsoFromEpochMs(item['createdAt']);
    const jobId = extractString(item, ['id']);
    if (!createdAt || !jobId) {
      return;
    }
    const title = extractString(item, ['text', 'title']);
    const url = extractString(item, ['hostedUrl', 'applyUrl', 'url']);
    const record: JobTimestampData = {
      jobId,
      postedAt: createdAt,
      isReposted: false,
      source: 'lever-api',
      platform: 'lever',
      ...(title ? { title } : {}),
      ...(url ? { url } : {})
    };
    byId.set(jobId, mergeRecord(byId.get(jobId), record));
  };

  if (Array.isArray(payload)) {
    payload.forEach(handleItem);
  } else if (isRecord(payload)) {
    handleItem(payload);
    if (Array.isArray(payload['postings'])) {
      payload['postings'].forEach(handleItem);
    }
  }

  return Array.from(byId.values());
}

/**
 * 6a. Ashby Parser
 * Extracts `publishedAt` / `publishedDate`.
 */
export function parseAshbyPayload(payload: unknown): JobTimestampData[] {
  const byId = new Map<string, JobTimestampData>();
  const seen = new WeakSet<object>();

  const visit = (node: unknown, depth: number): void => {
    if (depth > 12 || node === null || typeof node !== 'object') {
      return;
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, depth + 1);
      }
      return;
    }

    if (!isRecord(node)) {
      return;
    }

    const publishedAt =
      toIsoFromDateValue(node['publishedAt']) ?? toIsoFromDateValue(node['publishedDate']);
    const jobId = extractString(node, ['id', 'jobPostingId']);
    if (publishedAt && jobId) {
      const title = extractString(node, ['title']);
      const url = extractString(node, ['jobUrl', 'applyUrl', 'url']);
      const record: JobTimestampData = {
        jobId,
        postedAt: publishedAt,
        isReposted: false,
        source: 'ashby-api',
        platform: 'ashby',
        ...(title ? { title } : {}),
        ...(url ? { url } : {})
      };
      byId.set(jobId, mergeRecord(byId.get(jobId), record));
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        visit(value, depth + 1);
      }
    }
  };

  visit(payload, 0);
  return Array.from(byId.values());
}

/**
 * 6b. SmartRecruiters Parser
 * Extracts `releasedDate`.
 */
export function parseSmartRecruitersPayload(payload: unknown): JobTimestampData[] {
  const byId = new Map<string, JobTimestampData>();
  const seen = new WeakSet<object>();

  const visit = (node: unknown, depth: number): void => {
    if (depth > 12 || node === null || typeof node !== 'object') {
      return;
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, depth + 1);
      }
      return;
    }

    if (!isRecord(node)) {
      return;
    }

    const releasedDate = toIsoFromDateValue(node['releasedDate']);
    const jobId = extractString(node, ['id', 'uuid', 'refNumber']);
    if (releasedDate && jobId) {
      const title = extractString(node, ['name', 'title']);
      const company = isRecord(node['company'])
        ? extractString(node['company'], ['name'])
        : undefined;
      const url = extractString(node, ['ref', 'applyUrl', 'url']);
      const record: JobTimestampData = {
        jobId,
        postedAt: releasedDate,
        isReposted: false,
        source: 'smartrecruiters-api',
        platform: 'smartrecruiters',
        ...(title ? { title } : {}),
        ...(company ? { company } : {}),
        ...(url ? { url } : {})
      };
      byId.set(jobId, mergeRecord(byId.get(jobId), record));
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        visit(value, depth + 1);
      }
    }
  };

  visit(payload, 0);
  return Array.from(byId.values());
}

export const linkedinAdapter: PlatformAdapter = {
  platform: 'linkedin',
  matchesHost: (host) => host.includes('linkedin.com'),
  matchesUrl: (url) => {
    const lower = url.toLowerCase();
    return (
      lower.includes('linkedin.com') &&
      lower.includes('/voyager/api/') &&
      (lower.includes('job') || lower.includes('graphql') || lower.includes('search'))
    );
  },
  parsePayload: (payload) => parseLinkedInPayload(payload)
};

export const naukriAdapter: PlatformAdapter = {
  platform: 'naukri',
  matchesHost: (host) => host.includes('naukri.com'),
  matchesUrl: (url) => {
    const lower = url.toLowerCase();
    return lower.includes('naukri.com') && (lower.includes('/jobapi/') || lower.includes('/job'));
  },
  parsePayload: (payload) => parseNaukriPayload(payload)
};

export const workdayAdapter: PlatformAdapter = {
  platform: 'workday',
  matchesHost: (host) => host.includes('myworkdayjobs.com') || host.includes('myworkdaysite.com'),
  matchesUrl: (url) => {
    const lower = url.toLowerCase();
    return lower.includes('/wday/cxs/');
  },
  parsePayload: (payload, url) => parseWorkdayPayload(payload, url)
};

export const greenhouseAdapter: PlatformAdapter = {
  platform: 'greenhouse',
  matchesHost: (host) => host.includes('greenhouse.io'),
  matchesUrl: (url) => {
    const lower = url.toLowerCase();
    return lower.includes('greenhouse.io') && (lower.includes('/jobs') || lower.includes('/boards'));
  },
  parsePayload: (payload) => parseGreenhousePayload(payload)
};

export const leverAdapter: PlatformAdapter = {
  platform: 'lever',
  matchesHost: (host) => host.includes('lever.co'),
  matchesUrl: (url) => {
    const lower = url.toLowerCase();
    return lower.includes('lever.co') && lower.includes('/postings');
  },
  parsePayload: (payload) => parseLeverPayload(payload)
};

export const ashbyAdapter: PlatformAdapter = {
  platform: 'ashby',
  matchesHost: (host) => host.includes('ashbyhq.com'),
  matchesUrl: (url) => {
    const lower = url.toLowerCase();
    return (
      lower.includes('ashbyhq.com') &&
      (lower.includes('posting-api') || lower.includes('/api/') || lower.includes('graphql'))
    );
  },
  parsePayload: (payload) => parseAshbyPayload(payload)
};

export const smartRecruitersAdapter: PlatformAdapter = {
  platform: 'smartrecruiters',
  matchesHost: (host) => host.includes('smartrecruiters.com'),
  matchesUrl: (url) => {
    const lower = url.toLowerCase();
    return (
      lower.includes('smartrecruiters.com') &&
      (lower.includes('/postings') || lower.includes('/jobs') || lower.includes('api.'))
    );
  },
  parsePayload: (payload) => parseSmartRecruitersPayload(payload)
};

export const genericAdapter: PlatformAdapter = {
  platform: 'generic',
  matchesHost: () => true,
  matchesUrl: () => false,
  parsePayload: () => []
};

export const PLATFORM_ADAPTERS: readonly PlatformAdapter[] = [
  linkedinAdapter,
  naukriAdapter,
  workdayAdapter,
  greenhouseAdapter,
  leverAdapter,
  ashbyAdapter,
  smartRecruitersAdapter
];

export function getAdapterForHost(url: string): PlatformAdapter {
  const host = getHostname(url);
  for (const adapter of PLATFORM_ADAPTERS) {
    if (adapter.matchesHost(host)) {
      return adapter;
    }
  }
  return genericAdapter;
}

export function getAdapterForUrl(url: string): PlatformAdapter | undefined {
  for (const adapter of PLATFORM_ADAPTERS) {
    if (adapter.matchesUrl(url)) {
      return adapter;
    }
  }
  return undefined;
}

export function parseApiPayload(url: string, payload: unknown): JobTimestampData[] {
  const adapter = getAdapterForUrl(url);
  if (!adapter) {
    return [];
  }
  return adapter.parsePayload(payload, url);
}
