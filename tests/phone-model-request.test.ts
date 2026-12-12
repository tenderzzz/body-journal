import assert from 'node:assert/strict';
import test from 'node:test';
import { MobileModels } from '../src/mobile/models';

function modelsWithFailures(codes: string[]) {
  const requests: Record<string, unknown>[] = [];
  const models = new MobileModels({ async call<T>(method: string, args: Record<string, unknown> = {}) {
    if (method === 'modelRead') return { value: 'fixture' } as T;
    assert.equal(method, 'modelFetch');
    requests.push(args);
    const code = codes.shift();
    if (code) throw Object.assign(new Error('native error'), { code });
    return { status: 200, body: JSON.stringify({ models: [{ name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] }] }) } as T;
  } });
  models.settings = () => ({ provider: 'gemini', model: '', geminiModel: 'gemini-flash-latest', models: [], geminiModels: [], usage: {}, tests: {} });
  models.configure = () => {};
  return { models, requests };
}

test('a handshake failure before upload retries once on a fresh connection to the same route', async () => {
  const { models, requests } = modelsWithFailures(['MODEL_TLS_UNSENT']);
  assert.deepEqual(await models.geminiModels(), ['gemini-flash-latest']);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], { ...requests[0], freshConnection: true });
});

test('persistent TLS, ambiguous delivery and certificate errors are actionable and bounded', async () => {
  for (const [codes, count, message] of [
    [['MODEL_TLS_UNSENT', 'MODEL_TLS_UNSENT'], 2, /安全连接.*generativelanguage\.googleapis\.com/],
    [['NSURLError:-1200'], 1, /安全连接/],
    [['NSURLError:-1202'], 1, /证书/],
  ] as const) {
    const { models, requests } = modelsWithFailures([...codes]);
    await assert.rejects(models.geminiModels(), message);
    assert.equal(requests.length, count);
  }
});

test('Gemini fallback records the successful Flash model for 404 and zero quota', async () => {
  for (const status of [404, 429]) {
    const calls: unknown[] = [];
    const initial = 'gemini-unavailable';
    const active = 'gemini-flash-lite-latest';
    const models = new MobileModels({ async call<T>(method: string, args: Record<string, unknown> = {}) {
      if (method === 'modelRead') return { value: 'fixture' } as T;
      if (args.route === 'geminiModels') return { status: 200, body: JSON.stringify({
        models: [{ name: 'models/' + active, supportedGenerationMethods: ['generateContent'] }],
      }) } as T;
      calls.push(args.model);
      if (args.model === initial) return { status, body: status === 429 ? 'limit: 0' : 'not found' } as T;
      const chunk = { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] };
      return { status: 200, body: 'data: ' + JSON.stringify(chunk) + '\n\n' } as T;
    } });
    const settings: ReturnType<MobileModels['settings']> = {
      provider: 'gemini', model: '', geminiModel: initial, models: [], geminiModels: [], usage: {}, tests: {},
    };
    models.settings = () => settings;
    models.configure = (patch) => { Object.assign(settings, patch); };
    const result = await models.infer('合成测试', '检查', []);
    assert.deepEqual(calls, [initial, active]);
    assert.equal(result.model, active);
    assert.equal(settings.geminiModel, active);
    assert.equal(settings.usage.gemini?.calls, 1);
  }
});
