import {
  DEFAULT_SETTINGS,
  INTERCEPTOR_SOURCE,
  type InterceptorMessage,
  type JobTimestampData,
  type Platform,
  type PopupQueryMessage,
  type TabStatusResponse,
  type UserSettings
} from './types';
import {
  detectPlatformFromUrl,
  scanDocumentJsonLd,
  scanDocumentMetaTags
} from './parsers/jsonld';
import {
  classifyFreshness,
  formatAbsoluteDate,
  formatOriginalDateTooltip,
  formatPostedLabel,
  getAgeInDays
} from './utils/date';
import { getSettings, onSettingsChange } from './utils/storage';

const BADGE_ATTR = 'data-jobage-injected';
const CARD_DIM_CLASS = 'jobage-card-dimmed';
const BADGE_CLASS = 'jobage-badge';
const FLOATING_CLASS = 'jobage-floating';

const cache = new Map<string, JobTimestampData>();
let settings: UserSettings = { ...DEFAULT_SETTINGS };
let lastUrl = window.location.href;
let floatingDismissed = false;
let renderTimer: number | undefined;
let mutationObserver: MutationObserver | undefined;
let urlPollInterval: number | undefined;
let isApplyingDomChanges = false;

function isInterceptorMessage(data: unknown): data is InterceptorMessage {
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const rec = data as Record<string, unknown>;
  return (
    rec['source'] === INTERCEPTOR_SOURCE &&
    (rec['type'] === 'JOB_TIMESTAMPS' || rec['type'] === 'INTERCEPTOR_READY')
  );
}

function mergeIntoCache(incoming: JobTimestampData): void {
  const existing = cache.get(incoming.jobId);
  if (!existing) {
    cache.set(incoming.jobId, incoming);
    return;
  }

  // Prefer API timestamps over meta-tag fallback while keeping richest metadata.
  const incomingIsStronger =
    existing.source === 'meta-tag' && incoming.source !== 'meta-tag';
  const postedAt = incomingIsStronger ? incoming.postedAt : existing.postedAt || incoming.postedAt;
  const originalPostedAt = incoming.originalPostedAt ?? existing.originalPostedAt;
  const isReposted = incoming.isReposted || existing.isReposted;

  cache.set(incoming.jobId, {
    ...existing,
    ...incoming,
    postedAt,
    ...(originalPostedAt ? { originalPostedAt } : {}),
    expiresAt: incoming.expiresAt ?? existing.expiresAt,
    isReposted,
    source: incomingIsStronger ? incoming.source : existing.source,
    title: incoming.title ?? existing.title,
    company: incoming.company ?? existing.company,
    url: incoming.url ?? existing.url
  });
}

function extractActiveJobIdFromUrl(url: string, platform: Platform): string | undefined {
  try {
    const parsed = new URL(url);

    if (platform === 'linkedin') {
      const currentParam = parsed.searchParams.get('currentJobId');
      if (currentParam && /^\d+$/.test(currentParam)) {
        return currentParam;
      }
      const viewMatch = /\/jobs\/view\/(?:[^/]*-)?(\d{5,})/.exec(parsed.pathname);
      if (viewMatch?.[1]) {
        return viewMatch[1];
      }
    }

    if (platform === 'naukri') {
      const match = /-(\d{6,})(?:[/?#]|$)/.exec(parsed.pathname);
      if (match?.[1]) {
        return match[1];
      }
      const param = parsed.searchParams.get('jobId');
      if (param) {
        return param;
      }
    }

    if (platform === 'workday') {
      const tail = parsed.pathname.split('/').filter(Boolean).pop();
      if (tail) {
        return tail;
      }
    }

    if (platform === 'greenhouse') {
      const ghJid = parsed.searchParams.get('gh_jid');
      if (ghJid) {
        return ghJid;
      }
      const match = /\/jobs\/(\d+)/.exec(parsed.pathname);
      if (match?.[1]) {
        return match[1];
      }
    }

    if (platform === 'lever' || platform === 'ashby') {
      const parts = parsed.pathname.split('/').filter(Boolean);
      const last = parts[parts.length - 1];
      if (last && last !== 'apply') {
        return last;
      }
      if (parts.length >= 2) {
        return parts[parts.length - 2];
      }
    }

    if (platform === 'smartrecruiters') {
      const match = /\/(\d{6,}-[a-z0-9-]+|[a-f0-9-]{8,})/i.exec(parsed.pathname);
      if (match?.[1]) {
        return match[1];
      }
    }
  } catch {
    // Ignore malformed URLs.
  }

  return undefined;
}

function findActiveJobRecord(url: string = window.location.href): JobTimestampData | undefined {
  if (cache.size === 0) {
    return undefined;
  }

  const platform = detectPlatformFromUrl(url);
  const activeId = extractActiveJobIdFromUrl(url, platform);

  if (activeId) {
    const exact = cache.get(activeId);
    if (exact) {
      return exact;
    }

    for (const [key, record] of cache.entries()) {
      if (
        activeId.includes(key) ||
        key.includes(activeId) ||
        (record.url && record.url.includes(activeId))
      ) {
        return record;
      }
    }
  }

  // Fallback: match by current page URL or single JSON-LD / meta record
  const normalizedUrl = url.split('#')[0] ?? url;
  for (const record of cache.values()) {
    if (record.url) {
      const recNormalized = record.url.split('#')[0] ?? record.url;
      if (recNormalized === normalizedUrl) {
        return record;
      }
    }
  }

  const jsonLdRecords = Array.from(cache.values()).filter((r) => r.source === 'json-ld');
  if (jsonLdRecords.length === 1) {
    return jsonLdRecords[0];
  }

  const metaRecords = Array.from(cache.values()).filter((r) => r.source === 'meta-tag');
  if (metaRecords.length === 1) {
    return metaRecords[0];
  }

  if (cache.size === 1) {
    return Array.from(cache.values())[0];
  }

  // On Workday/Greenhouse/Lever/Ashby detail pages with a single platform API hit matching path
  const platformMatches = Array.from(cache.values()).filter(
    (r) => r.platform === platform && platform !== 'linkedin' && platform !== 'naukri'
  );
  if (platformMatches.length === 1) {
    return platformMatches[0];
  }

  return undefined;
}

function createBadgeElement(record: JobTimestampData, compact: boolean): HTMLElement {
  const nowMs = Date.now();
  const ageDays = getAgeInDays(record.postedAt, nowMs);
  const tier = classifyFreshness(ageDays, settings);

  const badge = document.createElement('span');
  badge.className = `${BADGE_CLASS} ${BADGE_CLASS}--${tier}${compact ? ` ${BADGE_CLASS}--compact` : ''}`;
  badge.setAttribute(BADGE_ATTR, buildSignature(record, tier, compact));
  badge.setAttribute('data-jobage-job-id', record.jobId);
  badge.setAttribute('data-jobage-source', record.source);

  const dot = document.createElement('span');
  dot.className = 'jobage-dot';
  dot.setAttribute('aria-hidden', 'true');
  badge.appendChild(dot);

  const label = document.createElement('span');
  label.className = 'jobage-label';
  label.textContent = formatPostedLabel(record.postedAt, nowMs);
  badge.appendChild(label);

  if (record.isReposted) {
    const repost = document.createElement('span');
    repost.className = 'jobage-repost-tag';
    if (record.originalPostedAt) {
      const tooltipText = formatOriginalDateTooltip(record.originalPostedAt, nowMs);
      const fullOriginal = formatAbsoluteDate(record.originalPostedAt, { includeTime: true, nowMs });
      repost.textContent = `⚠️ ${tooltipText}`;
      repost.title = `Originally posted ${fullOriginal}`;
      repost.setAttribute('aria-label', `Reposted job. Originally posted ${fullOriginal}`);
    } else {
      repost.textContent = '⚠️ Reposted';
      repost.title = 'This job posting was reposted.';
    }
    badge.appendChild(repost);
  }

  return badge;
}

function buildSignature(
  record: JobTimestampData,
  tier: string,
  compact: boolean
): string {
  return [
    record.jobId,
    record.postedAt,
    record.originalPostedAt ?? '',
    record.isReposted ? '1' : '0',
    tier,
    compact ? 'c' : 'd'
  ].join('|');
}

function isVisibleElement(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement)) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findDetailTitleAnchor(platform: Platform): HTMLElement | undefined {
  const selectorsByPlatform: Record<Platform, string[]> = {
    linkedin: [
      '.job-details-jobs-unified-top-card__job-title',
      'h1.t-24',
      '.jobs-unified-top-card__job-title',
      'h1'
    ],
    naukri: [
      'h1.styles_jd-header-title__rZwM1',
      '.styles_jd-header-title__rZwM1',
      '[class*="jd-header-title"]',
      'h1'
    ],
    workday: ['[data-automation-id="jobPostingHeader"]', 'h2[data-automation-id="jobPostingHeader"]', 'h1'],
    greenhouse: ['h1.app-title', '.job__title h1', 'h1'],
    lever: ['.posting-headline h2', '.posting-headline', 'h1'],
    ashby: ['h1[class*="title"]', 'h1'],
    smartrecruiters: ['h1.job-title', 'h1'],
    generic: ['h1']
  };

  const candidates = selectorsByPlatform[platform] ?? ['h1'];
  for (const selector of candidates) {
    const elements = document.querySelectorAll(selector);
    for (const el of elements) {
      if (isVisibleElement(el) && (el.textContent?.trim().length ?? 0) > 0) {
        return el;
      }
    }
  }
  return undefined;
}

function extractCardJobId(card: Element, platform: Platform): string | undefined {
  const attrCandidates = ['data-job-id', 'data-occludable-job-id', 'data-entity-urn'];
  for (const attr of attrCandidates) {
    const val = card.getAttribute(attr);
    if (!val) continue;
    const digits = /(\d{5,})/.exec(val);
    if (digits?.[1]) {
      return digits[1];
    }
    return val.trim();
  }

  const link = card.querySelector('a[href]');
  if (link) {
    const href = link.getAttribute('href') ?? '';
    const extracted = extractActiveJobIdFromUrl(
      new URL(href, window.location.origin).href,
      platform
    );
    if (extracted) {
      return extracted;
    }
  }

  return undefined;
}

function getCardSelectors(platform: Platform): string[] {
  switch (platform) {
    case 'linkedin':
      return [
        '[data-occludable-job-id]',
        '.job-card-container[data-job-id]',
        'li.jobs-search-results__list-item',
        '.job-card-list__entity-lockup'
      ];
    case 'naukri':
      return ['[data-job-id]', '.srp-jobtuple-wrapper', 'article.jobTuple'];
    case 'workday':
      return ['li[data-automation-id="jobFound"]', '[data-automation-id="jobPostingItem"]'];
    case 'greenhouse':
      return ['.opening', 'tr.job-post'];
    case 'lever':
      return ['.posting'];
    case 'ashby':
      return ['[class*="jobPosting"]', '[class*="JobPosting"]', 'a[href*="-"]'];
    case 'smartrecruiters':
      return ['li.opening-job'];
    default:
      return [];
  }
}

function lookupRecordByCardId(cardId: string): JobTimestampData | undefined {
  const exact = cache.get(cardId);
  if (exact) {
    return exact;
  }
  if (cardId.length < 5) {
    return undefined;
  }
  for (const [key, record] of cache.entries()) {
    if (key.length < 5) {
      continue;
    }
    if (cardId.includes(key) || key.includes(cardId)) {
      return record;
    }
  }
  return undefined;
}

function clearInjectedUi(): void {
  document.querySelectorAll(`[${BADGE_ATTR}], .${FLOATING_CLASS}`).forEach((node) => node.remove());
  document.querySelectorAll(`.${CARD_DIM_CLASS}`).forEach((el) => {
    el.classList.remove(CARD_DIM_CLASS);
  });
}

function renderDetailBadge(platform: Platform, activeRecord: JobTimestampData | undefined): boolean {
  const existingDetail = document.querySelector<HTMLElement>(
    `[${BADGE_ATTR}][data-jobage-placement="detail"]`
  );

  if (!activeRecord) {
    existingDetail?.remove();
    return false;
  }

  const anchor = findDetailTitleAnchor(platform);
  if (!anchor || !anchor.parentElement) {
    existingDetail?.remove();
    return false;
  }

  const tier = classifyFreshness(getAgeInDays(activeRecord.postedAt), settings);
  const signature = buildSignature(activeRecord, tier, false);

  if (
    existingDetail &&
    existingDetail.getAttribute(BADGE_ATTR) === signature &&
    existingDetail.parentElement === anchor.parentElement
  ) {
    return true;
  }

  existingDetail?.remove();

  const wrapper = document.createElement('div');
  wrapper.className = 'jobage-detail-row';
  wrapper.setAttribute('data-jobage-placement', 'detail');
  wrapper.setAttribute(BADGE_ATTR, signature);

  const badge = createBadgeElement(activeRecord, false);
  wrapper.appendChild(badge);

  anchor.insertAdjacentElement('afterend', wrapper);
  return true;
}

function renderCardBadges(platform: Platform): void {
  const selectors = getCardSelectors(platform);
  if (selectors.length === 0) {
    return;
  }

  const processedCards = new Set<Element>();
  for (const selector of selectors) {
    document.querySelectorAll(selector).forEach((card) => {
      if (processedCards.has(card)) {
        return;
      }
      processedCards.add(card);

      const cardId = extractCardJobId(card, platform);
      if (!cardId) {
        return;
      }

      const record = lookupRecordByCardId(cardId);
      if (!record) {
        return;
      }

      const tier = classifyFreshness(getAgeInDays(record.postedAt), settings);
      const shouldDim = settings.autoDimStale && tier === 'stale';
      if (shouldDim) {
        card.classList.add(CARD_DIM_CLASS);
      } else {
        card.classList.remove(CARD_DIM_CLASS);
      }

      // Avoid double-nesting a badge inside an ancestor card when both outer/inner match
      const existing = card.querySelector<HTMLElement>(`:scope > .${BADGE_CLASS}, .jobage-card-slot > .${BADGE_CLASS}`);
      const signature = buildSignature(record, tier, true);
      if (existing && existing.getAttribute(BADGE_ATTR) === signature) {
        return;
      }

      card.querySelectorAll('.jobage-card-slot').forEach((node) => node.remove());

      const slot = document.createElement('div');
      slot.className = 'jobage-card-slot';
      slot.setAttribute(BADGE_ATTR, signature);
      slot.appendChild(createBadgeElement(record, true));
      card.appendChild(slot);
    });
  }
}

function renderFloatingFallback(
  activeRecord: JobTimestampData | undefined,
  renderedOnDetail: boolean
): void {
  const existing = document.querySelector<HTMLElement>(`.${FLOATING_CLASS}`);
  const shouldShow =
    Boolean(activeRecord) &&
    !renderedOnDetail &&
    settings.showFloatingFallback &&
    !floatingDismissed;

  if (!shouldShow || !activeRecord) {
    existing?.remove();
    return;
  }

  const tier = classifyFreshness(getAgeInDays(activeRecord.postedAt), settings);
  const signature = buildSignature(activeRecord, tier, false);
  if (existing && existing.getAttribute(BADGE_ATTR) === signature) {
    return;
  }

  existing?.remove();

  const container = document.createElement('div');
  container.className = FLOATING_CLASS;
  container.setAttribute(BADGE_ATTR, signature);

  const badge = createBadgeElement(activeRecord, false);
  container.appendChild(badge);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'jobage-floating-close';
  closeBtn.title = 'Dismiss JobAge badge';
  closeBtn.setAttribute('aria-label', 'Dismiss JobAge badge');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => {
    floatingDismissed = true;
    container.remove();
  });

  container.appendChild(closeBtn);
  document.body.appendChild(container);
}

function renderAll(): void {
  if (isApplyingDomChanges) {
    return;
  }
  isApplyingDomChanges = true;
  try {
    if (!settings.enabled) {
      clearInjectedUi();
      return;
    }

    const platform = detectPlatformFromUrl(window.location.href);
    const activeRecord = findActiveJobRecord(window.location.href);
    const renderedDetail = renderDetailBadge(platform, activeRecord);
    renderCardBadges(platform);
    renderFloatingFallback(activeRecord, renderedDetail);
  } finally {
    isApplyingDomChanges = false;
  }
}

function scheduleRender(delayMs: number = 150): void {
  if (renderTimer !== undefined) {
    window.clearTimeout(renderTimer);
  }
  renderTimer = window.setTimeout(() => {
    renderTimer = undefined;
    renderAll();
  }, delayMs);
}

function runDocumentScanners(): void {
  const jsonLdRecords = scanDocumentJsonLd(document, window.location.href);
  if (jsonLdRecords.length > 0) {
    jsonLdRecords.forEach(mergeIntoCache);
  } else {
    const metaRecords = scanDocumentMetaTags(document, window.location.href);
    metaRecords.forEach(mergeIntoCache);
  }
  scheduleRender(50);
}

function handleRouteChange(): void {
  const currentUrl = window.location.href;
  if (currentUrl === lastUrl) {
    return;
  }
  lastUrl = currentUrl;
  floatingDismissed = false;
  runDocumentScanners();
}

function installNavigationListeners(): void {
  window.addEventListener('popstate', handleRouteChange);
  window.addEventListener('hashchange', handleRouteChange);

  const originalPushState = history.pushState.bind(history);
  history.pushState = function (
    data: unknown,
    unused: string,
    url?: string | URL | null
  ): void {
    originalPushState(data, unused, url);
    handleRouteChange();
  };

  const originalReplaceState = history.replaceState.bind(history);
  history.replaceState = function (
    data: unknown,
    unused: string,
    url?: string | URL | null
  ): void {
    originalReplaceState(data, unused, url);
    handleRouteChange();
  };

  // Polling fallback catches history transitions triggered from MAIN world scripts.
  urlPollInterval = window.setInterval(handleRouteChange, 1000);
}

function isJobAgeNode(node: Node): boolean {
  if (!(node instanceof Element)) {
    return false;
  }
  return (
    node.hasAttribute(BADGE_ATTR) ||
    node.classList.contains(FLOATING_CLASS) ||
    node.classList.contains('jobage-detail-row') ||
    node.classList.contains('jobage-card-slot') ||
    node.classList.contains(BADGE_CLASS)
  );
}

function installMutationObserver(): void {
  if (!document.body) {
    return;
  }
  mutationObserver = new MutationObserver((mutations) => {
    if (isApplyingDomChanges || !settings.enabled) {
      return;
    }

    let hasRelevantChange = false;
    for (const mutation of mutations) {
      if (mutation.type !== 'childList') {
        continue;
      }
      for (const node of mutation.addedNodes) {
        if (!isJobAgeNode(node)) {
          hasRelevantChange = true;
          break;
        }
      }
      if (hasRelevantChange) {
        break;
      }
    }

    if (hasRelevantChange) {
      scheduleRender(180);
    }
  });

  mutationObserver.observe(document.body, {
    childList: true,
    subtree: true
  });
}

function installMessageListeners(): void {
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source !== window) {
      return;
    }
    if (!isInterceptorMessage(event.data)) {
      return;
    }
    if (event.data.type === 'JOB_TIMESTAMPS') {
      event.data.records.forEach(mergeIntoCache);
      scheduleRender(100);
    }
  });

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(
      (
        message: PopupQueryMessage,
        _sender: chrome.runtime.MessageSender,
        sendResponse: (response: TabStatusResponse) => void
      ) => {
        if (message?.type !== 'JOBAGE_GET_STATUS') {
          return false;
        }
        const url = window.location.href;
        const platform = detectPlatformFromUrl(url);
        const activeJob = findActiveJobRecord(url);
        const response: TabStatusResponse = {
          detected: Boolean(activeJob) || cache.size > 0,
          platform: activeJob?.platform ?? platform,
          ...(activeJob?.source ? { source: activeJob.source } : {}),
          recordCount: cache.size,
          ...(activeJob ? { activeJob } : {}),
          url
        };
        sendResponse(response);
        return false;
      }
    );
  }
}

async function init(): Promise<void> {
  settings = await getSettings();
  onSettingsChange((nextSettings) => {
    settings = nextSettings;
    renderAll();
  });

  installMessageListeners();
  installNavigationListeners();
  runDocumentScanners();
  installMutationObserver();

  window.addEventListener('beforeunload', () => {
    mutationObserver?.disconnect();
    if (urlPollInterval !== undefined) {
      window.clearInterval(urlPollInterval);
    }
    if (renderTimer !== undefined) {
      window.clearTimeout(renderTimer);
    }
  });
}

void init();
