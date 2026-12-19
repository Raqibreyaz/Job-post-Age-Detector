import { DEFAULT_SETTINGS, type UserSettings } from '../types';

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function normalizeSettings(raw: Partial<UserSettings> | undefined): UserSettings {
  const freshMaxDays = clampInt(raw?.freshMaxDays, DEFAULT_SETTINGS.freshMaxDays, 0, 365);
  const rawStale = clampInt(raw?.staleMinDays, DEFAULT_SETTINGS.staleMinDays, 1, 365);
  const staleMinDays = Math.max(freshMaxDays, rawStale);

  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_SETTINGS.enabled,
    freshMaxDays,
    staleMinDays,
    autoDimStale:
      typeof raw?.autoDimStale === 'boolean' ? raw.autoDimStale : DEFAULT_SETTINGS.autoDimStale,
    showFloatingFallback:
      typeof raw?.showFloatingFallback === 'boolean'
        ? raw.showFloatingFallback
        : DEFAULT_SETTINGS.showFloatingFallback
  };
}

export async function getSettings(): Promise<UserSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
    return { ...DEFAULT_SETTINGS };
  }
  return new Promise((resolve) => {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => {
      if (chrome.runtime.lastError) {
        resolve({ ...DEFAULT_SETTINGS });
        return;
      }
      resolve(normalizeSettings(items as Partial<UserSettings>));
    });
  });
}

export async function saveSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  const current = await getSettings();
  const next = normalizeSettings({ ...current, ...patch });

  if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
    return next;
  }

  return new Promise((resolve) => {
    chrome.storage.sync.set(next, () => {
      resolve(next);
    });
  });
}

export function onSettingsChange(callback: (settings: UserSettings) => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => {};
  }

  const listener = (
    _changes: Record<string, chrome.storage.StorageChange>,
    areaName: string
  ): void => {
    if (areaName !== 'sync') {
      return;
    }
    void getSettings().then(callback);
  };

  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
