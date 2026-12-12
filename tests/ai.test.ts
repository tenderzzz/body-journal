import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeAuthorization, validateCallback, type SecretStorage, type ChatGPTAuth } from '../electron/ai/auth';
import { readOpenAI, readDeepSeek, sseEvents } from '../electron/ai/transport';
import { AssistantService } from '../electron/ai/service';
import { HealthStore } from '../electron/core/store';
import { FoodCatalog } from '../electron/core/nutrition';
function response(events:unknown[],fragment=3){const text=events.map(e=>`data: ${typeof e==='string'?e:JSON.stringify(e)}\r\n\r\n`).join('');const data=new TextEncoder().encode(text);return new Response(new ReadableStream({start(controller){for(let i=0;i<data.length;i+=fragment)controller.enqueue(data.slice(i,i+fragment));controller.close();}}));}
test('OAuth uses loopback, stable host ID, unique state, PKCE, direct usage scopes',()=>{const host=`urn:uuid:${randomUUID()}`;const a=makeAuthorization(host,'http://127.0.0.1:50000/auth/callback'),b=makeAuthorization(host,'http://127.0.0.1:50001/auth/callback');const u=new URL(a.url);assert.notEqual(a.state,b.state);assert.equal(u.searchParams.get('client_id'),'dynamic_agent_client');assert.equal(u.searchParams.get('ext_agent_host_id'),host);assert.equal(u.searchParams.get('code_challenge'),createHash('sha256').update(a.verifier).digest('base64url'));assert.match(u.searchParams.get('scope')!,/chatgpt.tokens.use.direct/);const returning=new URL(makeAuthorization(host,'http://127.0.0.1:50000/auth/callback',{clientId:'oaiapp_test'}).url);assert.equal(returning.searchParams.get('client_id'),'oaiapp_test');assert.equal(returning.searchParams.has('agent_name_hint'),false);});
test('OAuth callback rejects wrong state, changed client, missing code and denied consent',()=>{const url=(query:string)=>new URL(`http://127.0.0.1:50000/auth/callback?${query}`);assert.throws(()=>validateCallback(url('state=wrong&code=x&client_id=oaiapp_a'),'right'));assert.throws(()=>validateCallback(url('state=s&code=x&client_id=oaiapp_b'),'s','oaiapp_a'));assert.throws(()=>validateCallback(url('state=s&code=x'),'s'));assert.throws(()=>validateCallback(url('state=s&error=access_denied'),'s'));assert.deepEqual(validateCallback(url('state=s&code=x&client_id=oaiapp_a'),'s'),{clientId:'oaiapp_a',code:'x'});});
test('SSE decoder handles UTF-8 split bytes and CRLF split boundaries',async()=>{const result=await readOpenAI(response([{type:'response.output_text.delta',delta:'你好，训练记录。'},{type:'response.completed',response:{usage:{input_tokens:11,output_tokens:8}}}],1),()=>{});assert.equal(result.text,'你好，训练记录。');assert.equal(result.input,11);});
test('partial output or quota error after text is never complete',async()=>{await assert.rejects(()=>readOpenAI(response([{type:'response.output_text.delta',delta:'看起来不错'}]),()=>{}),/中断/);await assert.rejects(()=>readOpenAI(response([{type:'response.output_text.delta',delta:'回答开始'},{type:'response.failed',response:{error:{code:'subscription_sharing_usage_limit_exceeded'}}}]),()=>{}),/额度不足/);});
test('DeepSeek requires stop, DONE and usage, refuses length truncation',async()=>{const r=await readDeepSeek(response([{choices:[{delta:{content:'完整回答'},finish_reason:null}]},{choices:[{delta:{},finish_reason:'stop'}]},{choices:[],usage:{prompt_tokens:3,completion_tokens:4}},'[DONE]']),()=>{});assert.equal(r.text,'完整回答');assert.equal(r.output,4);await assert.rejects(()=>readDeepSeek(response([{choices:[{delta:{content:'半句话'},finish_reason:'length'}]},'[DONE]']),()=>{}),/未正常结束/);});
test('assistant uses local context, persists citations, refuses invented evidence, never silently switches providers',async t=>{
 const dir=mkdtempSync(path.join(tmpdir(),'bodyjournal-ai-')),store=new HealthStore(dir,new FoodCatalog([]),path.join(dir,'inbox'),false);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});store.setSettings({...store.getSettings(),chatgptModel:'test-model'});const id=randomUUID();store.importEnvelope({version:1,id,kind:'body',occurredAt:new Date().toISOString(),timezone:'Asia/Shanghai',text:'晨间测量',body:{weightKg:72}});
 const memory=store.saveMemory({kind:'fact',text:'无法自己做饭',startsAt:new Date().toISOString(),expiresAt:null,sourceIds:[],active:true,confirmed:true});
 const auth={accessToken:async()=> 'test-token'} as ChatGPTAuth,secrets:SecretStorage={read:async()=>({}),write:async()=>{}};const events:unknown[]=[];const service=new AssistantService(store,auth,secrets,e=>events.push(e));
 const original=globalThis.fetch;let content='',count=0;globalThis.fetch=async(input,init)=>{count++;assert.equal(input,'https://api.openai.com/v1/responses');const body=JSON.parse(String(init?.body));assert.equal(body.store,false);assert.equal(body.stream,true);assert.equal(body.previous_response_id,undefined);content=body.input[0].content[0].text;return response([{type:'response.output_text.delta',delta:JSON.stringify({answerMarkdown:`最近记录体重 72 kg。[记录:${id}]`,memoryChanges:[]})},{type:'response.completed',response:{usage:{input_tokens:100,output_tokens:20}}}]);};t.after(()=>{globalThis.fetch=original;});
 await service.chat('最近身体怎么样？');assert.match(content,/无法自己做饭/);assert.equal(store.messages().at(-1)?.status,'complete');assert.deepEqual(store.messages().at(-1)?.sources,[{id,revision:1}]);assert.equal(count,1);
 globalThis.fetch=async()=>response([{type:'response.output_text.delta',delta:JSON.stringify({answerMarkdown:'错误来源 [记录:made-up-record]',memoryChanges:[]})},{type:'response.completed',response:{usage:{input_tokens:5,output_tokens:5}}}]);await assert.rejects(()=>service.chat('请再看一下'),/不存在/);assert.equal(store.messages().at(-1)?.status,'failed');assert.equal(store.messages().at(-1)?.text,'');
});

test('one chat request updates memory with receipt, creates no training record, and interruption never commits',async t=>{
 const dir=mkdtempSync(path.join(tmpdir(),'bodyjournal-chat-memory-')),store=new HealthStore(dir,new FoodCatalog([]),path.join(dir,'inbox'),false);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});store.setSettings({...store.getSettings(),chatgptModel:'test-model'});
 const auth={accessToken:async()=> 'test-token'} as ChatGPTAuth,secrets:SecretStorage={read:async()=>({}),write:async()=>{}};const events:any[]=[];const service=new AssistantService(store,auth,secrets,e=>events.push(e));const original=globalThis.fetch;let count=0;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async()=>{count++;return response([{type:'response.output_text.delta',delta:JSON.stringify({answerMarkdown:'后续会按这个时长安排。',memoryChanges:[{operation:'upsert',key:'training.duration',text:'每次训练最多60分钟',kind:'fact',evidenceQuote:'以后每次最多练60分钟'}]})},{type:'response.completed',response:{usage:{input_tokens:20,output_tokens:30}}}]);};
 await service.chat('以后每次最多练60分钟');assert.equal(count,1);assert.equal(store.records().length,0);assert.equal(store.memories().length,1);assert.ok(store.messages().at(-1)!.memoryReceipt);assert.ok(events.some(e=>e.type==='chat-delta'&&e.text.includes('后续会')));assert.ok(events.filter(e=>e.type==='chat-delta').every(e=>!e.text.includes('memoryChanges')));
 const before=JSON.stringify(store.memories());globalThis.fetch=async()=>response([{type:'response.output_text.delta',delta:JSON.stringify({answerMarkdown:'准备更新',memoryChanges:[{operation:'upsert',key:'training.duration',text:'45分钟',evidenceQuote:'以后改为45分钟'}]})}]);await assert.rejects(()=>service.chat('以后改为45分钟'),/中断/);assert.equal(JSON.stringify(store.memories()),before);assert.equal(store.messages().at(-1)!.status,'failed');
 globalThis.fetch=async()=>response([{type:'response.output_text.delta',delta:JSON.stringify({answerMarkdown:'这段日志可先讨论，通过记训练后入档。',memoryChanges:[]})},{type:'response.completed',response:{usage:{input_tokens:20,output_tokens:30}}}]);await service.chat('2026.10.22\n胸：\n卧推 50kg 4x8');assert.equal(store.records().length,0);assert.ok(store.messages().at(-1)!.trainingDraft);
});

test('Gemini chat saves the successful fallback model, including its archived reply', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bj-chat-model-'));
  const store = new HealthStore(path.join(dir,'vault'), new FoodCatalog([]), path.join(dir,'inbox'), false);
  t.after(() => { store.close(); rmSync(dir, { recursive:true, force:true }); });
  store.setSettings({ ...store.getSettings(), provider:'gemini', geminiModel:'gemini-missing' });
  const active = 'gemini-flash-latest';
  const service = new AssistantService(store, {} as ChatGPTAuth,
    { read:async () => ({ geminiKey:'fixture' }), write:async () => {} }, () => {}, x => x,
    async url => {
      if (String(url).includes('gemini-missing')) return new Response('not found', { status:404 });
      if (String(url).includes('models?')) return Response.json({ models:[
        { name:'models/' + active, supportedGenerationMethods:['generateContent'] },
      ] });
      assert.ok(String(url).includes(active));
      const text = JSON.stringify({ answerMarkdown:'合成回复', memoryChanges:[] });
      return response([{ candidates:[{ content:{parts:[{text}]}, finishReason:'STOP' }] }]);
    });
  await service.chat('你好');
  assert.equal(store.messages().at(-1)?.modelRun?.model, active);
  const backup = path.join(dir,'chat.bodyjournal');
  store.backup(backup);
  store.restoreFile(backup);
  assert.equal(store.messages().at(-1)?.modelRun?.model, active);
});
