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
