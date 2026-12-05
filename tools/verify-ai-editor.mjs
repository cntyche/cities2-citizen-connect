import { loadAiEnvironment } from '../backend/ai/environment.js';
import { createAiQueue } from '../backend/ai/queue.js';
import { openDatabase } from '../backend/db.js';
import { defaults } from '../backend/config.js';
import { mkdirSync,writeFileSync } from 'node:fs';

loadAiEnvironment();
const db=openDatabase(':memory:'),config=structuredClone(defaults);
config.ai.timeoutMs=55000;config.ai.maxAttempts=1;config.ai.maxOutputTokensPerJob=4000;
let outcomes=[];
const queue=createAiQueue(db,()=>config,(job,output,status)=>outcomes.push({type:job.type,status,output}));
try {
  for(const type of ['post','comment']) {
    queue.enqueue(type,`editor-check-${type}`,1,{timelineId:'isolated-connection-test',gameDate:'2000-01-11',kind:type==='post'?'microtalk':'comment',publishedPost:'最近犯罪案件好多，晚上都不敢出门了，就不能多安排些警察吗？',stance:'suggestion',facts:[{evidenceId:'source:crime-message',field:'rawText',type:'observed',value:'最近犯罪案件好多，晚上都不敢出门了，就不能多安排些警察吗？',visibility:'public',availability:'available'}]});
    await queue.tick();
  }
  const result={at:new Date().toISOString(),outcomes,runs:db.prepare('SELECT model,input_tokens,output_tokens,validation,error FROM ai_runs').all()};
  mkdirSync('artifacts/validation',{recursive:true});writeFileSync('artifacts/validation/ai-editor.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
  if(outcomes.length!==2||outcomes.some(v=>v.status!=='success'))process.exitCode=1;
}finally{queue.stop();db.close();}
