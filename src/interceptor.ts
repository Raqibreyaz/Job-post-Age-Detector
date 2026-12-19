import { INTERCEPTOR_SOURCE, type InterceptorMessage } from './types';
import { getAdapterForHost, getAdapterForUrl, parseApiPayload } from './parsers/platforms';

declare global {
  interface Window {
    __JOBAGE_INTERCEPTOR_INSTALLED__?: boolean;
  }
}

interface XhrMeta {
  url: string;
  shouldInspect: boolean;
}

const SKIP_EXTENSION_REGEX = /\.(?:js|mjs|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|mp4|webm|pdf)(?:[?#]|$)/i;
const SKIP_PATH_REGEX = /(?:telemetry|analytics|metrics|tracking|beacon|log(?:ging)?|sentry|doubleclick)/i;

function resolveAbsoluteUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl, window.location.href).href;
  } catch {
    return rawUrl;
  }
}

function shouldInspectUrl(url: string): boolean {
  if (!url || SKIP_EXTENSION_REGEX.test(url) || SKIP_PATH_REGEX.test(url)) {
    return false;
  }
  return getAdapterForUrl(url) !== undefined;
}

function isJsonContentType(contentType: string | null): boolean {
  if (!contentType) {
    return false;
  }
  const lower = contentType.toLowerCase();
  return lower.includes('json');
}

function dispatchMessage(message: InterceptorMessage): void {
  try {
    window.postMessage(message, window.location.origin);
  } catch {
    try {
      window.postMessage(message, '*');
    } catch {
      // Never disrupt host page execution.
    }
  }
}

function processPayload(url: string, payload: unknown): void {
  try {
    const adapter = getAdapterForUrl(url);
    if (!adapter) {
      return;
    }
    const records = parseApiPayload(url, payload);
    if (records.length === 0) {
      return;
    }
    dispatchMessage({
      source: INTERCEPTOR_SOURCE,
      type: 'JOB_TIMESTAMPS',
      platform: adapter.platform,
      records,
      requestUrl: url
    });
  } catch {
    // Swallow all parser errors to guarantee zero impact on host traffic.
  }
}

function extractFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return resolveAbsoluteUrl(input);
  }
  if (input instanceof URL) {
    return input.href;
  }
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return resolveAbsoluteUrl(input.url);
  }
  return '';
}

function installFetchInterceptor(): void {
  if (typeof window.fetch !== 'function') {
    return;
  }
  const originalFetch = window.fetch;

  const wrappedFetch: typeof window.fetch = function (
    this: Window,
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const url = extractFetchUrl(input);
    const fetchPromise = originalFetch.call(this, input, init);

    if (!shouldInspectUrl(url)) {
      return fetchPromise;
    }

    // Passively tap the resolved response without altering or delaying the caller's promise.
    fetchPromise
      .then((response) => {
        try {
          if (!response || !response.ok) {
            return;
          }
          const contentType = response.headers.get('content-type');
          if (!isJsonContentType(contentType)) {
            return;
          }
          const clone = response.clone();
          clone
            .json()
            .then((data: unknown) => {
              processPayload(url, data);
            })
            .catch(() => {
              // Ignore non-JSON or aborted clones.
            });
        } catch {
          // Ignore clone failures (e.g., locked/opaque streams).
        }
      })
      .catch(() => {
        // Never intercept or swallow original network failures.
      });

    return fetchPromise;
  };

  window.fetch = wrappedFetch;
}

function installXhrInterceptor(): void {
  if (typeof XMLHttpRequest === 'undefined') {
    return;
  }

  const xhrMeta = new WeakMap<XMLHttpRequest, XhrMeta>();
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async: boolean = true,
    username?: string | null,
    password?: string | null
  ): void {
    try {
      const resolvedUrl = resolveAbsoluteUrl(typeof url === 'string' ? url : url.href);
      xhrMeta.set(this, {
        url: resolvedUrl,
        shouldInspect: shouldInspectUrl(resolvedUrl)
      });
    } catch {
      xhrMeta.delete(this);
    }

    return originalOpen.call(this, method, url, async, username ?? null, password ?? null);
  };

  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    const meta = xhrMeta.get(this);
    if (meta?.shouldInspect) {
      const handleLoad = (): void => {
        try {
          if (this.status < 200 || this.status >= 300) {
            return;
          }
          const contentType = this.getResponseHeader('content-type');
          if (!isJsonContentType(contentType)) {
            return;
          }

          let payload: unknown;
          if (this.responseType === 'json') {
            payload = this.response;
          } else if (this.responseType === '' || this.responseType === 'text') {
            if (!this.responseText) {
              return;
            }
            payload = JSON.parse(this.responseText);
          } else {
            return;
          }

          processPayload(meta.url, payload);
        } catch {
          // Silently ignore XHR read/parse errors.
        }
      };

      this.addEventListener('load', handleLoad, { once: true });
    }

    return originalSend.call(this, body ?? null);
  };
}

function bootstrap(): void {
  if (window.__JOBAGE_INTERCEPTOR_INSTALLED__) {
    return;
  }
  window.__JOBAGE_INTERCEPTOR_INSTALLED__ = true;

  installFetchInterceptor();
  installXhrInterceptor();

  const hostAdapter = getAdapterForHost(window.location.href);
  dispatchMessage({
    source: INTERCEPTOR_SOURCE,
    type: 'INTERCEPTOR_READY',
    platform: hostAdapter.platform
  });
}

bootstrap();
