import { DEFAULT_SETTINGS, type PopupQueryMessage, type TabStatusResponse, type UserSettings } from '../types';
import { formatPostedLabel } from '../utils/date';
import { getSettings, saveSettings } from '../utils/storage';

function getElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required popup element #${id}`);
  }
  return el as T;
}

const enabledToggle = getElement<HTMLInputElement>('enabledToggle');
const freshMaxDaysInput = getElement<HTMLInputElement>('freshMaxDays');
const staleMinDaysInput = getElement<HTMLInputElement>('staleMinDays');
const autoDimToggle = getElement<HTMLInputElement>('autoDimToggle');
const floatingToggle = getElement<HTMLInputElement>('floatingToggle');
const thresholdHint = getElement<HTMLParagraphElement>('thresholdHint');
const resetBtn = getElement<HTMLButtonElement>('resetBtn');

const statusCard = getElement<HTMLElement>('statusCard');
const statusDot = getElement<HTMLSpanElement>('statusDot');
const statusLabel = getElement<HTMLSpanElement>('statusLabel');
const statusPlatform = getElement<HTMLSpanElement>('statusPlatform');
const statusDetail = getElement<HTMLParagraphElement>('statusDetail');
const statusMeta = getElement<HTMLDivElement>('statusMeta');
const statusSource = getElement<HTMLSpanElement>('statusSource');
const statusCount = getElement<HTMLSpanElement>('statusCount');

function updateThresholdHint(settings: UserSettings): void {
  const agingStart = settings.freshMaxDays + 1;
  if (agingStart > settings.staleMinDays) {
    thresholdHint.textContent = `Fresh ≤ ${settings.freshMaxDays}d • Stale > ${settings.staleMinDays}d`;
  } else if (agingStart === settings.staleMinDays) {
    thresholdHint.textContent = `Aging (yellow) applies on day ${agingStart}.`;
  } else {
    thresholdHint.textContent = `Aging (yellow) applies between ${agingStart} and ${settings.staleMinDays} days.`;
  }
}

function applySettingsToUi(settings: UserSettings): void {
  enabledToggle.checked = settings.enabled;
  freshMaxDaysInput.value = String(settings.freshMaxDays);
  staleMinDaysInput.value = String(settings.staleMinDays);
  autoDimToggle.checked = settings.autoDimStale;
  floatingToggle.checked = settings.showFloatingFallback;
  updateThresholdHint(settings);
}

function renderStatus(status: TabStatusResponse | undefined, enabled: boolean): void {
  statusCard.classList.remove('ja-status-card--detected');
  statusDot.classList.remove('ja-status-dot--active', 'ja-status-dot--disabled');

  if (!enabled) {
    statusDot.classList.add('ja-status-dot--disabled');
    statusLabel.textContent = 'JobAge is paused';
    statusPlatform.hidden = true;
    statusDetail.textContent = 'Toggle the switch above to resume tracking.';
    statusMeta.hidden = true;
    return;
  }

  if (!status || !status.detected) {
    statusLabel.textContent = 'No job timestamp detected';
    statusPlatform.hidden = true;
    statusDetail.textContent = 'Open a supported job posting or JSON-LD career page.';
    statusMeta.hidden = true;
    return;
  }

  statusCard.classList.add('ja-status-card--detected');
  statusDot.classList.add('ja-status-dot--active');
  statusLabel.textContent = 'Timestamp detected';
  statusPlatform.textContent = status.platform;
  statusPlatform.hidden = false;

  if (status.activeJob) {
    const repostSuffix = status.activeJob.isReposted ? ' • ⚠️ Reposted' : '';
    statusDetail.textContent = `${formatPostedLabel(status.activeJob.postedAt)}${repostSuffix}`;
  } else {
    statusDetail.textContent = `Captured ${status.recordCount} job timestamp(s) on this page.`;
  }

  statusMeta.hidden = false;
  statusSource.textContent = status.source ? `Source: ${status.source}` : 'Source: cached';
  statusCount.textContent =
    status.recordCount > 1 ? `${status.recordCount} jobs tracked` : '1 job tracked';
}

async function queryActiveTabStatus(): Promise<TabStatusResponse | undefined> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return undefined;
  }

  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs[0];
      if (!activeTab?.id) {
        resolve(undefined);
        return;
      }
      const message: PopupQueryMessage = { type: 'JOBAGE_GET_STATUS' };
      chrome.tabs.sendMessage(activeTab.id, message, (response: TabStatusResponse | undefined) => {
        if (chrome.runtime.lastError) {
          resolve(undefined);
          return;
        }
        resolve(response);
      });
    });
  });
}

function parseNumericInput(input: HTMLInputElement, fallback: number): number {
  const parsed = Number.parseInt(input.value, 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return parsed;
}

async function initPopup(): Promise<void> {
  const initialSettings = await getSettings();
  applySettingsToUi(initialSettings);

  const status = await queryActiveTabStatus();
  renderStatus(status, initialSettings.enabled);

  enabledToggle.addEventListener('change', async () => {
    const updated = await saveSettings({ enabled: enabledToggle.checked });
    applySettingsToUi(updated);
    const refreshedStatus = await queryActiveTabStatus();
    renderStatus(refreshedStatus, updated.enabled);
  });

  const handleThresholdUpdate = async (): Promise<void> => {
    const fresh = parseNumericInput(freshMaxDaysInput, DEFAULT_SETTINGS.freshMaxDays);
    const stale = parseNumericInput(staleMinDaysInput, DEFAULT_SETTINGS.staleMinDays);
    const updated = await saveSettings({
      freshMaxDays: fresh,
      staleMinDays: Math.max(fresh, stale)
    });
    applySettingsToUi(updated);
  };

  freshMaxDaysInput.addEventListener('change', () => {
    void handleThresholdUpdate();
  });
  staleMinDaysInput.addEventListener('change', () => {
    void handleThresholdUpdate();
  });

  autoDimToggle.addEventListener('change', async () => {
    const updated = await saveSettings({ autoDimStale: autoDimToggle.checked });
    applySettingsToUi(updated);
  });

  floatingToggle.addEventListener('change', async () => {
    const updated = await saveSettings({ showFloatingFallback: floatingToggle.checked });
    applySettingsToUi(updated);
  });

  resetBtn.addEventListener('click', async () => {
    const updated = await saveSettings({ ...DEFAULT_SETTINGS });
    applySettingsToUi(updated);
    const refreshedStatus = await queryActiveTabStatus();
    renderStatus(refreshedStatus, updated.enabled);
  });
}

void initPopup();
