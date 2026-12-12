import { buildAiScenarioContext, type AiContextStats, type AiScenario } from './aiContext';
import { buildProposal, validateRawProposalOperations, type Proposal, type ProposalOp } from './aiTools';
import type { HttpPort, IdGenerator } from './ports';
import type { AppState } from './types';

export type AiProvider = 'openai-compatible' | 'anthropic' | 'gemini';

export interface AiEndpointConfig {
  enabled: boolean;
  provider: AiProvider;
  baseUrl: string;
  model: string;
}

export const DEFAULT_AI_BASE_URLS: Readonly<Record<AiProvider, string>> = {
  'openai-compatible': 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
};

export interface RunAiScenarioInput {
  config: AiEndpointConfig;
  apiKey: string;
  state: AppState;
  scenario: AiScenario;
  userPrompt: string;
  targetTaskId?: string | null;
  todayYmd: string;
  nowLocalIso: string;
  nowIso: string;
  nextId: IdGenerator;
  http: HttpPort;
}

export type RunAiScenarioResult =
  | {
      ok: true;
      answer: string;
      proposal: Proposal | null;
      proposalErrors: string[];
      contextStats: AiContextStats;
    }
  | {
      ok: false;
      message: string;
      contextStats?: AiContextStats;
    };

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function redactSecret(text: string, apiKey: string): string {
  const secret = apiKey.trim();
  if (!secret) return text;
  return text.split(secret).join('[REDACTED]');
}

/** Accept an endpoint base only, not credentials, query keys or fragments. */
export function isValidAiBaseUrl(raw: string): boolean {
  const url = raw.trim();
  if (!/^https?:\/\/[^/]/i.test(url) || /[\s\\?#]/.test(url)) return false;
  const g: unknown = globalThis;
  if (!g || typeof g !== 'object' || !('URL' in g) || typeof g.URL !== 'function') return false;
  try {
    const parsed = Reflect.construct(g.URL, [url]) as { hostname: string; username: string; password: string };
    return Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function validateConfig(config: AiEndpointConfig, apiKey: string): string | null {
  if (!isValidAiBaseUrl(config.baseUrl)) {
    return '请填写有效的 http(s) 服务地址，不要包含用户凭据、查询参数或片段。';
  }
  if (!config.model.trim()) {
    return '请填写模型 ID。';
  }
  if (!apiKey.trim()) {
    return '请先填写或解锁 API Key。';
  }
  return null;
}

export function buildProviderRequest(
  config: AiEndpointConfig,
  apiKey: string,
  systemPrompt: string,
  userMessage: string,
  maxTokens = 2048,
): { url: string; headers: Record<string, string>; body: string } {
  const base = trimSlash(config.baseUrl);
  const model = config.model.trim();
  const key = apiKey.trim();

  if (config.provider === 'openai-compatible') {
    const url = /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMessage },
        ],
      }),
    };
  }

  if (config.provider === 'anthropic') {
    const url = /\/v1\/messages$/i.test(base)
      ? base
      : /\/v1$/i.test(base)
        ? `${base}/messages`
        : `${base}/v1/messages`;
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature: 0.2,
        system: systemPrompt,
        messages: [{ role: 'user', content: userMessage }],
      }),
    };
  }

  // Gemini: pass API key in x-goog-api-key header so secrets never appear in URLs or proxy logs.
  const encodedModel = encodeURIComponent(model);
  const url = /\/v1beta$/i.test(base)
    ? `${base}/models/${encodedModel}:generateContent`
    : `${base}/v1beta/models/${encodedModel}:generateContent`;
  return {
    url,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': key,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userMessage }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: maxTokens,
        responseMimeType: 'application/json',
      },
    }),
  };
}

export function extractProviderText(provider: AiProvider, rawBody: string): { ok: true; text: string } | { ok: false; message: string } {
  let data: unknown;
  try {
    data = JSON.parse(rawBody);
  } catch {
    return { ok: false, message: '模型端点返回了非 JSON 响应。' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, message: '模型端点未返回有效的 JSON 对象。' };
  }
  const obj = data as Record<string, unknown>;

  if (provider === 'openai-compatible') {
    const choices = Array.isArray(obj.choices) ? obj.choices : [];
    const first = choices[0] as Record<string, unknown> | undefined;
    const message = first?.message as Record<string, unknown> | undefined;
    const content = message?.content;
    if (typeof content === 'string' && content.trim()) return { ok: true, text: content };
    if (Array.isArray(content)) {
      const joined = content
        .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : ''))
        .join('');
      if (joined.trim()) return { ok: true, text: joined };
    }
    return { ok: false, message: 'OpenAI 兼容响应缺少 choices[0].message.content。' };
  }

  if (provider === 'anthropic') {
    const content = Array.isArray(obj.content) ? obj.content : [];
    const joined = content
      .filter((b): b is { type: string; text: string } => Boolean(b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'))
      .map((b) => b.text)
      .join('');
    if (joined.trim()) return { ok: true, text: joined };
    return { ok: false, message: 'Anthropic 响应缺少文本内容块。' };
  }

  const candidates = Array.isArray(obj.candidates) ? obj.candidates : [];
  const first = candidates[0] as Record<string, unknown> | undefined;
  const content = first?.content as Record<string, unknown> | undefined;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const joined = parts
    .map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string'
      ? (p as { text: string }).text
      : ''))
    .join('');
  if (joined.trim()) return { ok: true, text: joined };
  return { ok: false, message: 'Gemini 响应缺少 candidates[0].content.parts 文本。' };
}

function tryParseJsonEnvelope(rawText: string, apiKey: string): { answer: string; summary: string; operations: unknown } | null {
  const trimmed = rawText.trim();
  // Never promote a quoted example, nested object or partial reply into a write proposal.
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  if (!candidate.startsWith('{') && !fenced) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate, (_field, value: unknown) => {
      // Check decoded values, not the raw JSON syntax. This also catches Unicode escapes.
      if (typeof value === 'string' && (value === apiKey || (apiKey.length >= 4 && value.includes(apiKey)))) {
        throw new Error('Unexpected credential in model response.');
      }
      return value;
    });
  } catch {
    return { answer: '', summary: '', operations: null };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { answer: '', summary: '', operations: null };
  const rec = parsed as Record<string, unknown>;
  const answer = typeof rec.answer === 'string' ? rec.answer.trim() : '';
  const summary = typeof rec.summary === 'string' ? rec.summary.trim() : '';
  const operations = rec.operations === undefined && (answer || summary) ? [] : rec.operations;
  return { answer: answer || summary, summary, operations };
}

function summarizeHttpError(status: number, body: string, apiKey: string): string {
  let detail = '';
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    if (typeof parsed.error === 'string') detail = parsed.error;
    else if (parsed.error && typeof parsed.error.message === 'string') detail = parsed.error.message;
    else if (typeof parsed.message === 'string') detail = parsed.message;
  } catch {
    detail = body.trim();
  }
  const safeDetail = redactSecret(detail, apiKey).slice(0, 180);
  return safeDetail ? `端点返回 HTTP ${status}：${safeDetail}` : `端点返回 HTTP ${status}。`;
}

/** Sends a minimal-context request to the configured custom LLM endpoint and compiles any edits into a validated Proposal. */
export async function runAiScenario(input: RunAiScenarioInput): Promise<RunAiScenarioResult> {
  if (!input.config.enabled) {
    return { ok: false, message: '应用内 AI 助手当前处于关闭状态，请先在设置中启用。' };
  }
  const configError = validateConfig(input.config, input.apiKey);
  if (configError) return { ok: false, message: configError };

  const ctx = buildAiScenarioContext({
    state: input.state,
    scenario: input.scenario,
    userPrompt: input.userPrompt,
    targetTaskId: input.targetTaskId ?? null,
    todayYmd: input.todayYmd,
    nowLocalIso: input.nowLocalIso,
  });

  const maxTokens = input.scenario === 'board-design' ? 3072 : 2048;
  const req = buildProviderRequest(input.config, input.apiKey, ctx.systemPrompt, ctx.userMessage, maxTokens);
  let res;
  try {
    res = await input.http.request({
      method: 'POST',
      url: req.url,
      headers: req.headers,
      body: req.body,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : '网络请求失败';
    return {
      ok: false,
      message: `无法连接模型端点（浏览器直连需目标服务支持 CORS）：${redactSecret(rawMsg, input.apiKey)}`,
      contextStats: ctx.stats,
    };
  }

  if (res.status < 200 || res.status >= 300) {
    return {
      ok: false,
      message: summarizeHttpError(res.status, res.body, input.apiKey),
      contextStats: ctx.stats,
    };
  }

  const extracted = extractProviderText(input.config.provider, res.body);
  if (!extracted.ok) {
    return { ok: false, message: extracted.message, contextStats: ctx.stats };
  }

  const envelope = tryParseJsonEnvelope(extracted.text, input.apiKey.trim());
  if (!envelope) {
    return {
      ok: true,
      answer: redactSecret(extracted.text.trim(), input.apiKey),
      proposal: null,
      proposalErrors: [],
      contextStats: ctx.stats,
    };
  }

  if (!Array.isArray(envelope.operations)) {
    return {
      ok: true, answer: envelope.answer, proposal: null,
      proposalErrors: ['模型响应不完整或 operations 不是数组，请重新生成。'], contextStats: ctx.stats,
    };
  }
  if (envelope.operations.length === 0) {
    if (!envelope.answer) return { ok: false, message: '模型没有给出回答或建议，请重试。', contextStats: ctx.stats };
    return {
      ok: true,
      answer: envelope.answer,
      proposal: null,
      proposalErrors: [],
      contextStats: ctx.stats,
    };
  }

  const sanitized = validateRawProposalOperations(envelope.operations);
  if (!sanitized.ok) {
    return {
      ok: true,
      answer: envelope.answer,
      proposal: null,
      proposalErrors: sanitized.errors,
      contextStats: ctx.stats,
    };
  }

  const ops: ProposalOp[] = sanitized.operations;
  const built = buildProposal(
    input.state,
    {
      summary: envelope.summary || 'AI 修改建议',
      operations: ops,
    },
    {
      nowIso: input.nowIso,
      todayYmd: input.todayYmd,
      nextId: input.nextId,
    },
  );
  if (!built.ok) {
    return {
      ok: true,
      answer: envelope.answer,
      proposal: null,
      proposalErrors: built.errors,
      contextStats: ctx.stats,
    };
  }

  return {
    ok: true,
    answer: envelope.answer,
    proposal: built.proposal,
    proposalErrors: [],
    contextStats: ctx.stats,
  };
}

/** Issues a minimal probe call to verify endpoint reachability and authentication without sending user tasks. */
export async function testAiConnection(
  config: Omit<AiEndpointConfig, 'enabled'>,
  apiKey: string,
  http: HttpPort,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const errMsg = validateConfig({ ...config, enabled: true }, apiKey);
  if (errMsg) return { ok: false, message: errMsg };
  const req = buildProviderRequest(
    { ...config, enabled: true },
    apiKey,
    'Reply with valid JSON: {"answer":"ok","summary":"","operations":[]}',
    'ping',
    64,
  );
  try {
    const res = await http.request({
      method: 'POST',
      url: req.url,
      headers: req.headers,
      body: req.body,
    });
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, message: summarizeHttpError(res.status, res.body, apiKey) };
    }
    const extracted = extractProviderText(config.provider, res.body);
    if (!extracted.ok) return { ok: false, message: extracted.message };
    return { ok: true, message: '连接成功，模型已返回有效响应。' };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : '网络请求失败';
    return {
      ok: false,
      message: `连接失败（浏览器直连需允许 CORS）：${redactSecret(rawMsg, apiKey)}`,
    };
  }
}
