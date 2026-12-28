export type SearchSource = { url: string; title?: string };
export type InferenceResult = { text: string; input: number; output: number; sources?: SearchSource[] };
export function searchOptions(domains?: string[]) {
  return domains?.length ? {
    tools: [{ type: 'web_search', filters: { allowed_domains: domains } }],
    include: ['web_search_call.action.sources'],
  } : {};
}
function collectedSources(sources: SearchSource[]) {
  const unique = new Map(sources.filter(s => typeof s.url === 'string' && s.url.startsWith('https://')).map(s => [s.url,s]));
  return unique.size ? { sources: [...unique.values()].slice(0, 80) } : {};
}
export async function* sseEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader(),
    decoder = new TextDecoder();
  let buffer = '',
    ended = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const lines = event
          .split('\n')
          .filter((s) => s.startsWith('data:'))
          .map((s) => s.slice(5).trimStart());
        if (lines.length) yield lines.join('\n');
      }
      if (done) {
        ended = true;
        break;
      }
    }
    if (buffer.trim()) {
      const lines = buffer
        .split('\n')
        .filter((s) => s.startsWith('data:'))
        .map((s) => s.slice(5).trimStart());
      if (lines.length) yield lines.join('\n');
    }
  } finally {
    // A terminal event ends inference even when a proxy keeps the HTTP body open.
    // Cleanup must not delay a complete result or replace it with a cleanup error.
    if (!ended) {
      try {
        void reader.cancel().catch(() => {});
      } catch {}
    }
    reader.releaseLock();
  }
}
export function providerError(code: string): Error {
  if (/402|insufficient_balance/.test(code))
    return new Error('模型账户余额或额度不足。输入已保留，请查看余额或充值后重试；不会自动切换付费渠道。');
  if (/429|usage_limit|rate_limit|insufficient_quota/.test(code))
    return new Error('模型额度不足或暂时受限。输入已保留，请查看用量或稍后重试；不会自动切换付费渠道。');
  if (/sharing_usage_unavailable/.test(code))
    return new Error('此账号暂时无法使用共享订阅额度。可以查看 ChatGPT 用量设置或手动选择其他渠道。');
  if (/auth|token|401/.test(code)) return new Error('模型连接已失效，请在设置中重新连接。');
  return new Error('模型请求没有完成。输入已保留，请检查网络、模型权限后重试。');
}
export async function readOpenAI(
  response: Response,
  onDelta: (text: string) => void,
): Promise<InferenceResult> {
  if (!response.ok) {
    let code = String(response.status);
    try {
      code = ((await response.json()) as { error?: { code?: string } }).error?.code ?? code;
    } catch {}
    throw providerError(code);
  }
  if (!response.body) throw new Error('模型未返回响应流');
  const sources: SearchSource[] = [];
  const citation = (a: any) => {
    if (a?.type === 'url_citation') sources.push({url:a.url, title:a.title});
  };
  let text = '',
    completed = false,
    input = 0,
    output = 0;
  for await (const data of sseEvents(response.body)) {
    if (data === '[DONE]') continue;
    let e: any;
    try {
      e = JSON.parse(data);
    } catch {
      throw new Error('回答被中断，未作为完整结论保存。请重试。');
    }
    if (e.type === 'response.output_text.delta') {
      text += e.delta ?? '';
      onDelta(text);
    }
    if (['response.failed', 'response.incomplete', 'error'].includes(e.type))
      throw providerError(e.response?.error?.code ?? e.error?.code ?? e.code ?? 'incomplete');
    if (e.type === 'response.output_text.annotation.added') citation(e.annotation);
    if (e.type === 'response.completed') {
      for (const part of e.response?.output ?? []) {
        if (part.type === 'web_search_call')
          for (const source of part.action?.sources ?? []) sources.push({url:source.url,title:source.title});
        for (const c of part.content ?? []) for (const a of c.annotations ?? []) citation(a);
      }
      completed = true;
      input = e.response?.usage?.input_tokens ?? 0;
      output = e.response?.usage?.output_tokens ?? 0;
      break;
    }
  }
  if (!completed || !text.trim()) throw new Error('回答被中断，未作为完整结论保存。请重试。');
  return { text, input, output, ...collectedSources(sources) };
}
export async function readDeepSeek(
  response: Response,
  onDelta: (text: string) => void,
): Promise<InferenceResult> {
  if (!response.ok) {
    let code = String(response.status);
    try {
      const body = (await response.json()) as { error?: { code?: string; type?: string } };
      code = `${response.status}:${body.error?.code ?? body.error?.type ?? ''}`;
    } catch {}
    throw providerError(code);
  }
  if (!response.body) throw new Error('模型未返回响应流');
  let text = '',
    finished = false,
    done = false,
    input = 0,
    output = 0,
    usage = false;
  for await (const data of sseEvents(response.body)) {
    if (data === '[DONE]') {
      done = true;
      break;
    }
    let e: any;
    try {
      e = JSON.parse(data);
    } catch {
      throw new Error('回答被中断，请重试。');
    }
    if (e.error) throw providerError(e.error.code ?? 'error');
    const c = e.choices?.[0];
    if (c?.delta?.content) {
      text += c.delta.content;
      onDelta(text);
    }
    if (c?.finish_reason) {
      if (c.finish_reason !== 'stop') throw new Error('回答未正常结束，结果没有作为完整结论保存。');
      finished = true;
    }
    if (e.usage) {
      input = e.usage.prompt_tokens ?? 0;
      output = e.usage.completion_tokens ?? 0;
      usage = true;
    }
  }
  if (!done || !finished || !text.trim()) throw new Error('回答被中断，请重试。');
  if (!usage) throw new Error('模型没有返回完整用量，本次预留费用暂时保留，请核对服务商账单。');
  return { text, input, output };
}
export function buildGeminiBody(instructions: string, text: string, images: string[], domains?: string[]) {
  const imageParts = images.map((img) => {
    const m = img.match(/^data:([^;,]+);base64,(.+)$/s);
    if (!m) throw new Error('图片格式暂不支持，请使用 PNG 或 JPEG。');
    return { inlineData: { mimeType: m[1], data: m[2].replace(/\s+/g, '') } };
  });
  return {
    ...(instructions.trim() ? { systemInstruction: { parts: [{ text: instructions }] } } : {}),
    contents: [{ role: 'user', parts: [{ text }, ...imageParts] }],
    ...(domains?.length ? { tools:[{google_search:{}}] } : {}),
    generationConfig: { maxOutputTokens: 8192 },
  };
}
function parseGeminiErrorPayload(rawText: string): { status: string; message: string } {
  const trimmed = rawText.trim();
  const candidates = [
    trimmed,
    ...trimmed
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim()),
  ];
  for (const chunk of candidates) {
    if (!chunk || chunk === '[DONE]') continue;
    try {
      const parsed = JSON.parse(chunk) as unknown;
      const errObj =
        (Array.isArray(parsed)
          ? parsed[0]?.error
          : (parsed as { error?: { status?: string; message?: string } })?.error) ?? {};
      if (errObj.status || errObj.message)
        return { status: String(errObj.status ?? ''), message: String(errObj.message ?? '') };
    } catch {}
  }
  return { status: '', message: trimmed.slice(0, 200) };
}
export async function parseGeminiModelsResponse(response: Response): Promise<string[]> {
  if (!response.ok) {
    const { status, message } = parseGeminiErrorPayload(await response.text().catch(() => ''));
    if (/location is not supported|FAILED_PRECONDITION/i.test(`${status} ${message}`))
      throw new Error(
        '当前网络节点所在地区不受 Gemini API 支持（如香港节点），请切换到美国、日本或新加坡等支持地区的节点后重试。',
      );
    if (
      response.status === 400 ||
      response.status === 401 ||
      /API_KEY_INVALID|UNAUTHENTICATED|API key not valid/i.test(`${status} ${message}`)
    )
      throw new Error('Gemini API 密钥无效或已失效，请在设置中核对后重新保存。');
    throw new Error(`无法获取 Gemini 可用模型（${response.status}${status ? ' ' + status : ''}）。`);
  }
  const body = (await response.json()) as {
    models?: { name?: string; supportedGenerationMethods?: string[] }[];
  };
  const list = (body.models ?? [])
    .filter(
      (m) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        typeof m.name === 'string',
    )
    .map((m) => m.name!.replace(/^models\//, ''))
    .filter(
      (id) =>
        /^gemini-/i.test(id) &&
        !/embedding|imagen|veo|tts|audio|robotics|aqa|computer-use|learnlm|live| transcribe/i.test(id),
    );
  const rank = (id: string) => {
    const lower = id.toLowerCase();
    if (lower === 'gemini-flash-latest') return 0;
    if (lower === 'gemini-flash-lite-latest') return 1;
    if (/flash-lite/.test(lower) && !/preview|exp/.test(lower)) return 2;
    if (/flash/.test(lower) && !/preview|exp/.test(lower)) return 3;
    if (/flash/.test(lower)) return 4;
    return 5;
  };
  return [...new Set(list)].sort((a, b) => rank(a) - rank(b) || b.localeCompare(a));
}
export async function readGemini(
  response: Response,
  onDelta: (text: string) => void,
): Promise<InferenceResult> {
  if (!response.ok) {
    const { status: statusCode, message: msg } = parseGeminiErrorPayload(
      await response.text().catch(() => ''),
    );
    if (/location is not supported|FAILED_PRECONDITION/i.test(`${statusCode} ${msg}`))
      throw new Error(
        '当前网络节点所在地区不受 Gemini API 支持（如香港节点），请切换到美国、日本或新加坡等支持地区的节点后重试。',
      );
    if (
      response.status === 401 ||
      /API_KEY_INVALID|UNAUTHENTICATED|API key not valid/i.test(`${statusCode} ${msg}`)
    )
      throw new Error('Gemini API 密钥无效或已失效，请在设置中核对后重新保存。');
    if (response.status === 404 || /NOT_FOUND|not found for API version/i.test(`${statusCode} ${msg}`))
      throw new Error(
        '当前所选 Gemini 模型已更新或不可用（404），请在设置中点击「刷新模型」选择最新 Flash 模型。',
      );
    if (response.status === 429 || /RESOURCE_EXHAUSTED/i.test(statusCode)) {
      if (/limit:\s*0\b/i.test(msg))
        throw new Error(
          '当前所选 Gemini 模型未开放免绑卡免费额度（limit: 0），请在设置中切换其他 Flash / Flash-Lite 模型后重试。',
        );
      throw providerError('429:RESOURCE_EXHAUSTED');
    }
    if (response.status === 403 || /PERMISSION_DENIED/i.test(statusCode))
      throw new Error(
        `当前账号或网络暂无法访问此 Gemini 模型（403${msg ? '：' + msg.slice(0, 120) : ''}），请检查密钥权限、所选模型或代理节点。`,
      );
    if (msg)
      throw new Error(
        `Gemini 请求未完成（${response.status}${statusCode ? ' ' + statusCode : ''}）：${msg.slice(0, 160)}`,
      );
    throw providerError(`${response.status}:${statusCode}`);
  }
  if (!response.body) throw new Error('模型未返回响应流');
  const sources: SearchSource[] = [];
  let text = '',
    finished = false,
    input = 0,
    output = 0;
  for await (const data of sseEvents(response.body)) {
    if (data === '[DONE]') continue;
    let e: any;
    try {
      e = JSON.parse(data);
    } catch {
      throw new Error('回答被中断，请重试。');
    }
    if (e.error) throw providerError(`${e.error.code ?? ''}:${e.error.status ?? 'error'}`);
    if (e.promptFeedback?.blockReason) throw new Error('请求内容被模型安全策略拦截，原始记录已保留。');
    const c = e.candidates?.[0];
    for (const chunk of c?.groundingMetadata?.groundingChunks ?? []) {
      if (chunk?.web?.uri) sources.push({url:chunk.web.uri,title:chunk.web.title});
    }
    if (Array.isArray(c?.content?.parts)) {
      for (const part of c.content.parts) {
        if (!part?.thought && typeof part?.text === 'string' && part.text.length > 0) {
          text += part.text;
          onDelta(text);
        }
      }
    }
    if (c?.finishReason) {
      if (c.finishReason !== 'STOP') throw new Error('回答未正常结束，结果没有作为完整结论保存。');
      finished = true;
    }
    if (e.usageMetadata) {
      input = e.usageMetadata.promptTokenCount ?? input;
      output = (e.usageMetadata.candidatesTokenCount ?? 0) + (e.usageMetadata.thoughtsTokenCount ?? 0);
    }
  }
  if (!finished || !text.trim()) throw new Error('回答被中断，请重试。');
  return { text, input, output, ...collectedSources(sources) };
}
export function parseModelJSON(text: string): unknown {
  const clean = text
    .trim()
    .replace(/^```(?:json)?\s*/, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(clean);
  } catch {
    throw new Error('模型返回的结构化结果不完整，原始记录已保留，请重新分析。');
  }
}
