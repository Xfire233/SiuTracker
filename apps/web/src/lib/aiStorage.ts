import { DEFAULT_AI_BASE_URLS, isValidAiBaseUrl, type AiEndpointConfig, type AiProvider } from '@siutracker/core';
import { androidNative, isAndroidNative } from './androidBridge';

export type AiSecretMode = 'session' | 'local';

export interface StoredAiConfig extends AiEndpointConfig {
  secretMode: AiSecretMode;
  webLocalRiskAccepted: boolean;
}

export const AI_CONFIG_STORAGE_KEY = 'siutracker.ai.config.v1';
export const AI_SECRET_STORAGE_KEY = 'siutracker.ai.secret.v1';

const VALID_PROVIDERS: Record<AiProvider, true> = {
  'openai-compatible': true,
  anthropic: true,
  gemini: true,
};

let memoryApiKey = '';

export function getDefaultAiConfig(): StoredAiConfig {
  return {
    enabled: false,
    provider: 'openai-compatible',
    baseUrl: DEFAULT_AI_BASE_URLS['openai-compatible'],
    model: 'gpt-4o-mini',
    secretMode: isAndroidNative() ? 'local' : 'session',
    webLocalRiskAccepted: false,
  };
}

function normalizeConfig(raw: Partial<StoredAiConfig> | null | undefined): StoredAiConfig {
  const defaults = getDefaultAiConfig();
  const provider: AiProvider =
    typeof raw?.provider === 'string' && Object.hasOwn(VALID_PROVIDERS, raw.provider) ? raw.provider : defaults.provider;
  const rawBaseUrl = typeof raw?.baseUrl === 'string' ? raw.baseUrl.trim() : '';
  const baseUrl = rawBaseUrl || DEFAULT_AI_BASE_URLS[provider];
  const rawModel = typeof raw?.model === 'string' ? raw.model.trim() : '';
  const model = rawModel || defaults.model;
  const webLocalRiskAccepted = raw?.webLocalRiskAccepted === true;

  let secretMode: AiSecretMode =
    raw?.secretMode === 'local' || raw?.secretMode === 'session'
      ? raw.secretMode
      : defaults.secretMode;
  if (!isAndroidNative() && secretMode === 'local' && !webLocalRiskAccepted) {
    secretMode = 'session';
  }

  return {
    enabled: raw?.enabled === true && raw.provider === provider && Boolean(rawModel) && isValidAiBaseUrl(rawBaseUrl),
    provider,
    baseUrl,
    model,
    secretMode,
    webLocalRiskAccepted,
  };
}

export function loadAiConfig(): StoredAiConfig {
  try {
    const raw = localStorage.getItem(AI_CONFIG_STORAGE_KEY);
    if (!raw) return getDefaultAiConfig();
    const parsed = JSON.parse(raw) as Partial<StoredAiConfig>;
    return normalizeConfig(parsed);
  } catch {
    return getDefaultAiConfig();
  }
}

export function saveAiConfig(config: StoredAiConfig): StoredAiConfig {
  const normalized = normalizeConfig(config);
  localStorage.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

export function setMemoryAiSecret(apiKey: string): void {
  memoryApiKey = apiKey.trim();
}

export async function loadAiSecret(
  config: Pick<StoredAiConfig, 'secretMode' | 'webLocalRiskAccepted'>,
): Promise<string> {
  if (isAndroidNative()) {
    const res = await androidNative.loadSecrets(config.secretMode, 'ai');
    memoryApiKey = res.found && typeof res.password === 'string' ? res.password.trim() : '';
  } else if (config.secretMode === 'local' && config.webLocalRiskAccepted) {
    memoryApiKey = (localStorage.getItem(AI_SECRET_STORAGE_KEY) ?? '').trim();
  }
  return memoryApiKey;
}

export async function saveAiSecret(
  apiKey: string,
  config: Pick<StoredAiConfig, 'secretMode' | 'webLocalRiskAccepted'>,
): Promise<void> {
  const trimmed = apiKey.trim();
  if (isAndroidNative()) {
    if (trimmed) await androidNative.saveSecrets(config.secretMode, trimmed, null, 'ai');
    else await androidNative.clearSecrets('ai');
  } else if (config.secretMode === 'session' || !trimmed) {
    localStorage.removeItem(AI_SECRET_STORAGE_KEY);
  } else {
    if (!config.webLocalRiskAccepted) throw new Error('请先确认浏览器明文存储风险提示，再保存本地密钥。');
    localStorage.setItem(AI_SECRET_STORAGE_KEY, trimmed);
  }
  memoryApiKey = trimmed;
}

export async function clearAiSecret(): Promise<void> {
  if (isAndroidNative()) await androidNative.clearSecrets('ai');
  else localStorage.removeItem(AI_SECRET_STORAGE_KEY);
  memoryApiKey = '';
}
