import type { FreshnessTier, UserSettings } from '../types';

export const MS_PER_MINUTE = 60 * 1000;
export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
export const MS_PER_DAY = 24 * MS_PER_HOUR;

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDateOnlyIso(iso: string): boolean {
  return DATE_ONLY_PATTERN.test(iso.trim());
}

/**
 * Parses an ISO string into epoch milliseconds in a timezone-safe way.
 * Date-only values (YYYY-MM-DD) are anchored to local midnight so US/western
 * timezones do not shift the calendar day backward.
 */
export function parseTimestampMs(iso: string): number {
  const trimmed = iso.trim();
  const dateOnlyMatch = DATE_ONLY_PATTERN.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    return new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
  }
  return Date.parse(trimmed);
}

export function getAgeInDays(postedAt: string, nowMs: number = Date.now()): number {
  const postedMs = parseTimestampMs(postedAt);
  if (Number.isNaN(postedMs)) {
    return 0;
  }
  return Math.max(0, (nowMs - postedMs) / MS_PER_DAY);
}

export function formatRelativeAge(postedAt: string, nowMs: number = Date.now()): string {
  const postedMs = parseTimestampMs(postedAt);
  if (Number.isNaN(postedMs)) {
    return 'unknown';
  }

  const diffMs = Math.max(0, nowMs - postedMs);
  if (diffMs < MS_PER_MINUTE) {
    return 'just now';
  }
  if (diffMs < MS_PER_HOUR) {
    const mins = Math.floor(diffMs / MS_PER_MINUTE);
    return `${mins}m ago`;
  }
  if (diffMs < MS_PER_DAY) {
    const hours = Math.floor(diffMs / MS_PER_HOUR);
    return `${hours}h ago`;
  }
  const days = Math.floor(diffMs / MS_PER_DAY);
  return `${days}d ago`;
}

export function formatAbsoluteDate(
  postedAt: string,
  options: { includeTime?: boolean; nowMs?: number; timeZone?: string } = {}
): string {
  const { includeTime = true, nowMs = Date.now(), timeZone } = options;
  const dateOnly = isDateOnlyIso(postedAt);
  const postedMs = parseTimestampMs(postedAt);
  if (Number.isNaN(postedMs)) {
    return postedAt;
  }

  const date = new Date(postedMs);
  const nowYear = new Date(nowMs).getFullYear();
  const dateYear = date.getFullYear();
  const showYear = dateYear !== nowYear;

  const datePart = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(showYear ? { year: 'numeric' } : {}),
    ...(timeZone && !dateOnly ? { timeZone } : {})
  }).format(date);

  if (!includeTime || dateOnly) {
    return datePart;
  }

  const timePart = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {})
  }).format(date);

  return `${datePart}, ${timePart}`;
}

export function formatPostedLabel(
  postedAt: string,
  nowMs: number = Date.now(),
  timeZone?: string
): string {
  const abs = formatAbsoluteDate(postedAt, { includeTime: true, nowMs, timeZone });
  const rel = formatRelativeAge(postedAt, nowMs);
  return `Posted ${abs} • ${rel}`;
}

export function formatOriginalDateTooltip(
  originalPostedAt: string,
  nowMs: number = Date.now(),
  timeZone?: string
): string {
  const shortDate = formatAbsoluteDate(originalPostedAt, {
    includeTime: false,
    nowMs,
    timeZone
  });
  return `Reposted • Orig: ${shortDate}`;
}

export function classifyFreshness(
  ageDays: number,
  settings: Pick<UserSettings, 'freshMaxDays' | 'staleMinDays'>
): FreshnessTier {
  if (ageDays <= settings.freshMaxDays) {
    return 'fresh';
  }
  if (ageDays > settings.staleMinDays) {
    return 'stale';
  }
  return 'aging';
}
