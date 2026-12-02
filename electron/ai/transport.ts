export type InferenceResult={text:string;input:number;output:number};
export async function* sseEvents(body:ReadableStream<Uint8Array>) {
  const reader=body.getReader(),decoder=new TextDecoder();let buffer='',ended=false;
  try { while(true) {const {done,value}=await reader.read();buffer+=done?decoder.decode():decoder.decode(value,{stream:true});buffer=buffer.replace(/\r\n/g,'\n'); let boundary;while((boundary=buffer.indexOf('\n\n'))>=0){const event=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);const lines=event.split('\n').filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trimStart());if(lines.length)yield lines.join('\n');}if(done){ended=true;break;}} if(buffer.trim()) {const lines=buffer.split('\n').filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trimStart());if(lines.length)yield lines.join('\n');} }finally{
    // A terminal event ends inference even when a proxy keeps the HTTP body open.
    // Cleanup must not delay a complete result or replace it with a cleanup error.
    if(!ended){try{void reader.cancel().catch(()=>{});}catch{}}
    reader.releaseLock();
  }
}
export function providerError(code:string):Error {
  if(/402|insufficient_balance/.test(code)) return new Error('模型账户余额或额度不足。输入已保留，请查看余额或充值后重试；不会自动切换付费渠道。');
  if(/429|usage_limit|rate_limit|insufficient_quota/.test(code)) return new Error('模型额度不足或暂时受限。输入已保留，请查看用量或稍后重试；不会自动切换付费渠道。');
  if(/sharing_usage_unavailable/.test(code)) return new Error('此账号暂时无法使用共享订阅额度。可以查看 ChatGPT 用量设置或手动选择其他渠道。');
  if(/auth|token|401/.test(code)) return new Error('模型连接已失效，请在设置中重新连接。');
  return new Error('模型请求没有完成。输入已保留，请检查网络、模型权限后重试。');
}
export async function readOpenAI(response:Response,onDelta:(text:string)=>void):Promise<InferenceResult> {
  if(!response.ok) {let code=String(response.status);try{code=(await response.json() as {error?:{code?:string}}).error?.code??code;}catch{}throw providerError(code);}
  if(!response.body)throw new Error('模型未返回响应流');
  let text='',completed=false,input=0,output=0;
  for await(const data of sseEvents(response.body)) {
    if(data==='[DONE]')continue;
    let e:any;try{e=JSON.parse(data);}catch{throw new Error('回答被中断，未作为完整结论保存。请重试。');}
    if(e.type==='response.output_text.delta'){text+=e.delta??'';onDelta(text);}
    if(['response.failed','response.incomplete','error'].includes(e.type))throw providerError(e.response?.error?.code??e.error?.code??e.code??'incomplete');
    if(e.type==='response.completed'){completed=true;input=e.response?.usage?.input_tokens??0;output=e.response?.usage?.output_tokens??0;break;}
  }
  if(!completed||!text.trim())throw new Error('回答被中断，未作为完整结论保存。请重试。');return {text,input,output};
}
export async function readDeepSeek(response:Response,onDelta:(text:string)=>void):Promise<InferenceResult> {
  if(!response.ok){let code=String(response.status);try{const body=await response.json() as {error?:{code?:string;type?:string}};code=`${response.status}:${body.error?.code??body.error?.type??''}`;}catch{}throw providerError(code);}
  if(!response.body)throw new Error('模型未返回响应流');
  let text='',finished=false,done=false,input=0,output=0,usage=false;
  for await(const data of sseEvents(response.body)) {
    if(data==='[DONE]'){done=true;break;}
    let e:any;try{e=JSON.parse(data);}catch{throw new Error('回答被中断，请重试。');}
    if(e.error)throw providerError(e.error.code??'error');
    const c=e.choices?.[0];if(c?.delta?.content){text+=c.delta.content;onDelta(text);}if(c?.finish_reason){if(c.finish_reason!=='stop')throw new Error('回答未正常结束，结果没有作为完整结论保存。');finished=true;}
    if(e.usage){input=e.usage.prompt_tokens??0;output=e.usage.completion_tokens??0;usage=true;}
  }
  if(!done||!finished||!text.trim())throw new Error('回答被中断，请重试。');if(!usage)throw new Error('模型没有返回完整用量，本次预留费用暂时保留，请核对服务商账单。');return {text,input,output};
}
export function buildGeminiBody(instructions:string,text:string,images:string[]){
  const imageParts=images.map(img=>{
    const m=img.match(/^data:([^;,]+);base64,(.+)$/s);
    if(!m)throw new Error('图片格式暂不支持，请使用 PNG 或 JPEG。');
    return {inline_data:{mime_type:m[1],data:m[2].replace(/\s+/g,'')}};
  });
  return {
    ...(instructions.trim()?{system_instruction:{parts:[{text:instructions}]}}:{}),
    contents:[{role:'user',parts:[{text},...imageParts]}],
    generationConfig:{maxOutputTokens:8192},
  };
}
export async function readGemini(response:Response,onDelta:(text:string)=>void):Promise<InferenceResult> {
  if(!response.ok){
    let statusCode='',msg='';
    try{
      const raw=await response.json() as unknown;
      const errObj=(Array.isArray(raw)?raw[0]?.error:(raw as {error?:{status?:string;message?:string}})?.error)??{};
      statusCode=String(errObj.status??'');
      msg=String(errObj.message??'');
    }catch{}
    if(/location is not supported|FAILED_PRECONDITION/i.test(`${statusCode} ${msg}`))
      throw new Error('当前网络节点所在地区不受 Gemini API 支持（如香港节点），请切换到美国、日本或新加坡等支持地区的节点后重试。');
    if(response.status===401||/API_KEY_INVALID|UNAUTHENTICATED|API key not valid/i.test(`${statusCode} ${msg}`))
      throw new Error('Gemini API 密钥无效或已失效，请在设置中核对后重新保存。');
    if(response.status===429||/RESOURCE_EXHAUSTED/i.test(statusCode))
      throw providerError('429:RESOURCE_EXHAUSTED');
    if(response.status===403||/PERMISSION_DENIED/i.test(statusCode))
      throw new Error('当前账号或网络暂无法访问此 Gemini 模型（403），请检查密钥权限、所选模型或代理节点后重试。');
    throw providerError(`${response.status}:${statusCode}`);
  }
  if(!response.body)throw new Error('模型未返回响应流');
  let text='',finished=false,input=0,output=0;
  for await(const data of sseEvents(response.body)){
    if(data==='[DONE]')continue;
    let e:any;try{e=JSON.parse(data);}catch{throw new Error('回答被中断，请重试。');}
    if(e.error)throw providerError(`${e.error.code??''}:${e.error.status??'error'}`);
    if(e.promptFeedback?.blockReason)throw new Error('请求内容被模型安全策略拦截，原始记录已保留。');
    const c=e.candidates?.[0];
    if(Array.isArray(c?.content?.parts)){
      for(const part of c.content.parts){
        if(!part?.thought&&typeof part?.text==='string'&&part.text.length>0){text+=part.text;onDelta(text);}
      }
    }
    if(c?.finishReason){
      if(c.finishReason!=='STOP')throw new Error('回答未正常结束，结果没有作为完整结论保存。');
      finished=true;
    }
    if(e.usageMetadata){
      input=e.usageMetadata.promptTokenCount??input;
      output=(e.usageMetadata.candidatesTokenCount??0)+(e.usageMetadata.thoughtsTokenCount??0);
    }
  }
  if(!finished||!text.trim())throw new Error('回答被中断，请重试。');
  return {text,input,output};
}
export function parseModelJSON(text:string):unknown { const clean=text.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'');try{return JSON.parse(clean);}catch{throw new Error('模型返回的结构化结果不完整，原始记录已保留，请重新分析。');} }
