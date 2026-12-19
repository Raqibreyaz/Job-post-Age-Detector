export type Platform =
  | 'linkedin'
  | 'naukri'
  | 'workday'
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'smartrecruiters'
  | 'generic';

export type DataSource =
  | 'voyager-api'
  | 'naukri-api'
  | 'workday-cxs'
  | 'greenhouse-api'
  | 'lever-api'
  | 'ashby-api'
  | 'smartrecruiters-api'
  | 'json-ld'
  | 'meta-tag';

export type FreshnessTier = 'fresh' | 'aging' | 'stale';

export interface JobTimestampData {
  jobId: string;
  postedAt: string;
  originalPostedAt?: string;
  expiresAt?: string;
  isReposted: boolean;
  source: DataSource;
  platform: Platform;
  title?: string;
  company?: string;
  url?: string;
}

export interface UserSettings {
  enabled: boolean;
  freshMaxDays: number;
  staleMinDays: number;
  autoDimStale: boolean;
  showFloatingFallback: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
  enabled: true,
  freshMaxDays: 3,
  staleMinDays: 10,
  autoDimStale: true,
  showFloatingFallback: true
};

export const INTERCEPTOR_SOURCE = 'JOBAGE_INTERCEPTOR' as const;

export type InterceptorMessage =
  | {
      source: typeof INTERCEPTOR_SOURCE;
      type: 'JOB_TIMESTAMPS';
      platform: Platform;
      records: JobTimestampData[];
      requestUrl: string;
    }
  | {
      source: typeof INTERCEPTOR_SOURCE;
      type: 'INTERCEPTOR_READY';
      platform: Platform;
    };

export interface PopupQueryMessage {
  type: 'JOBAGE_GET_STATUS';
}

export interface TabStatusResponse {
  detected: boolean;
  platform: Platform;
  source?: DataSource;
  recordCount: number;
  activeJob?: JobTimestampData;
  url: string;
}

export interface PlatformAdapter {
  platform: Platform;
  matchesHost(hostname: string): boolean;
  matchesUrl(url: string): boolean;
  parsePayload(payload: unknown, url?: string): JobTimestampData[];
}
