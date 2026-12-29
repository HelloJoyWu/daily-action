import { execSync } from 'node:child_process'; import { readFileSync } from 'node:fs';
const U='http://127.0.0.1:8798'; const J=(p,b,m='PUT')=>fetch(U+p,{method:m,headers:{'content-type':'application/json'},body:JSON.stringify(b)});
const st=async(i)=>(await(await fetch(U+'/state/'+i)).json()); const D=(n,o=0)=>Array.from({length:n},(_,i)=>new Date(Date.UTC(2026,0,1+i+o)).toISOString().slice(0,10));
const pids=execSync('pgrep -x workerd').toString().trim().split('\n'); const cpu=()=>pids.reduce((a,p)=>{const f=readFileSync(`/proc/${p}/stat`,'utf8').split(') ')[1].split(' ');return a+(+f[11])+(+f[12])},0)*10;
let r=await Promise.all(Array.from({length:10},(_,i)=>J('/schedule/w0?slow=1',{version:1,dates:D(20,i),calId:'c1'}))); console.log('10 concurrent saves',r.map(x=>x.status).sort().join(),'state[version,active,guard]',await st('w0'));
const p=J('/schedule/w0?slow=1',{version:2,dates:D(5),calId:'c1'}); await new Promise(r=>setTimeout(r,60)); await fetch(U+'/cal/c2',{method:'POST'}); console.log('holiday data replaced mid-save',(await p).status,await st('w0'));
r=await J('/schedule/w0',{version:2,dates:D(366),calId:'c2'}); console.log('366 dates',r.status,await st('w0'));
const cal=await(await fetch(U+'/calendar')).text(); console.log('calendar bytes',cal.length,'works',JSON.parse(cal).works.length,'days',JSON.parse(cal).days.length);
let v=3; for(const [n,f,N] of [['noop',()=>fetch(U+'/noop'),500],['calendar (429 plans, 372 records)',()=>fetch(U+'/calendar'),300],['schedule save 366 dates',(i)=>J('/schedule/w0',{version:v++,dates:D(366,i%2?400:0),calId:'c2'}),40]]){for(let i=0;i<10;i++)await(await f(i)).text();const t=cpu();for(let i=0;i<N;i++){const x=await f(i);await x.text();if(x.status!=200)console.log(x.status)}console.log('CPU',n,((cpu()-t)/N).toFixed(1),'ms');}
