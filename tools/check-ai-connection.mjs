import { loadAiEnvironment, chatEndpoint } from '../backend/ai/environment.js';
import { validateContent } from '../backend/ai/validate.js';
import { writeFileSync,mkdirSync } from 'node:fs';

loadAiEnvironment();
if(!process.env.OPENAI_API_KEY||!process.env.OPENAI_MODEL)throw new Error('AI 配置缺少密钥或模型');
const input={facts:[{evidenceId:'connection-test',field:'rawText',value:'市民通连接测试：今天散步很愉快。',visibility:'public'}]};
const started=performance.now();
try {
  const response=await fetch(chatEndpoint(process.env.OPENAI_BASE_URL||'https://api.openai.com/v1'),{method:'POST',signal:AbortSignal.timeout(60000),headers:{'content-type':'application/json',authorization:`Bearer ${process.env.OPENAI_API_KEY}`},body:JSON.stringify({model:process.env.OPENAI_MODEL,max_tokens:2000,temperature:.3,response_format:{type:'json_object'},messages:[{role:'system',content:'请用中文将原文改写成一句简短微谈，不增加事实或数字。仅返回JSON对象：{body:string,mentions:[],claims:[{text:string,type:"observed",evidenceIds:["connection-test"]}],hypotheses:[]}。正文不超过30字，不输出推理过程。'},{role:'user',content:JSON.stringify(input)}]})});
  if(!response.ok)throw new Error(`AI HTTP ${response.status}`);
  const body=await response.json(),output=validateContent(JSON.parse(body.choices?.[0]?.message?.content||''),input);
  const result={at:new Date().toISOString(),ok:true,latencyMs:Math.round(performance.now()-started),model:process.env.OPENAI_MODEL,usage:body.usage,output};
  mkdirSync('artifacts/validation',{recursive:true});writeFileSync('artifacts/validation/ai-connection.json',JSON.stringify(result,null,2));
  console.log(JSON.stringify(result,null,2));
} catch(error){console.error(JSON.stringify({ok:false,error:error.message.replaceAll(process.env.OPENAI_API_KEY,'[redacted]'),latencyMs:Math.round(performance.now()-started)}));process.exitCode=1;}
