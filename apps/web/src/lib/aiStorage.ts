import { DEFAULT_AI_BASE_URLS, type AiEndpointConfig, type AiProvider } from '@siutracker/core';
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
    raw?.provider && raw.provider in VALID_PROVIDERS ? raw.provider : defaults.provider;
  const rawBaseUrl = typeof raw?.baseUrl === 'string' ? raw.baseUrl.trim() : '';
  const baseUrl = rawBaseUrl || DEFAULT_AI_BASE_URLS[provider];
  const rawModel = typeof raw?.model === 'string' ? raw.model.trim() : '';
  const model = rawModel || defaults.model;
  const webLocalRiskAccepted = Boolean(raw?.webLocalRiskAccepted);

  let secretMode: AiSecretMode =
    raw?.secretMode === 'local' || raw?.secretMode === 'session'
      ? raw.secretMode
      : defaults.secretMode;
  if (!isAndroidNative() && secretMode === 'local' && !webLocalRiskAccepted) {
    secretMode = 'session';
  }

  return {
    enabled: Boolean(raw?.enabled),
    provider,
    baseUrl,
    model,
    secretMode,
    webLocalRiskAccepted,
  };
}

export function loadAiConfig(): StoredAiConfig {
  if (typeof localStorage === 'undefined') return getDefaultAiConfig();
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
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota restrictions.
    }
  }
  return normalized;
}

export function setMemoryAiSecret(apiKey: string): void {
  memoryApiKey = apiKey.trim();
}

export async function loadAiSecret(
  config: Pick<StoredAiConfig, 'secretMode' | 'webLocalRiskAccepted'>,
): Promise<string> {
  if (isAndroidNative()) {
    try {
      const res = await androidNative.loadSecrets(config.secretMode, 'ai');
      const loaded = res.found && typeof res.password === 'string' ? res.password.trim() : '';
      memoryApiKey = loaded;
      return loaded;
    } catch {
      memoryApiKey = '';
      return '';
    }
  }

  if (config.secretMode === 'session') {
    return memoryApiKey;
  }

  if (!config.webLocalRiskAccepted) {
    return memoryApiKey;
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const saved = (localStorage.getItem(AI_SECRET_STORAGE_KEY) ?? '').trim();
      if (saved) {
        memoryApiKey = saved;
        return saved;
      }
    } catch {
      // Ignore storage read restrictions.
    }
  }

  return memoryApiKey;
}

export async function saveAiSecret(
  apiKey: string,
  config: Pick<StoredAiConfig, 'secretMode' | 'webLocalRiskAccepted'>,
): Promise<void> {
  const trimmed = apiKey.trim();
  memoryApiKey = trimmed;

  if (isAndroidNative()) {
    if (!trimmed) {
      await androidNative.clearSecrets('ai');
      return;
    }
    await androidNative.saveSecrets(config.secretMode, trimmed, null, 'ai');
    return;
  }

  if (config.secretMode === 'session') {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(AI_SECRET_STORAGE_KEY);
      } catch {
        // Ignore storage removal error.
      }
    }
    return;
  }

  if (!config.webLocalRiskAccepted) {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(AI_SECRET_STORAGE_KEY);
      } catch {
        // Ignore storage removal error.
      }
    }
    throw new Error('请先确认浏览器明文存储风险提示，再保存本地密钥。');
  }

  if (typeof localStorage !== 'undefined') {
    if (trimmed) {
      localStorage.setItem(AI_SECRET_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(AI_SECRET_STORAGE_KEY);
    }
  }
}

export async function clearAiSecret(): Promise<void> {
  memoryApiKey = '';
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(AI_SECRET_STORAGE_KEY);
    } catch {
      // Ignore storage removal error.
    }
  }
  if (isAndroidNative()) {
    await androidNative.clearSecrets('ai');
  }
}
