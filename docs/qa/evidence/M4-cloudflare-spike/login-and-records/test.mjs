import { execSync } from 'node:child_process'; import { webcrypto as wc, createHmac, randomBytes } from 'node:crypto'; import { readFileSync } from 'node:fs';
const U='http://127.0.0.1:8799', S='spike-secret-not-real-0123456789abcdef', enc=new TextEncoder();
const kdf=async(pw,salt,it=600000)=>Buffer.from(await wc.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:Buffer.from(salt,'hex'),iterations:it},await wc.subtle.importKey('raw',enc.encode(pw),'PBKDF2',false,['deriveBits']),256)).toString('hex');
const sql=(db,q)=>execSync(`npx wrangler d1 execute ${db} --local --command "${q}"`,{stdio:'pipe'});
if(process.argv[2]==='seed'){ for(const [n,p] of [['amy','amy-password'],['ben','ben-password']]){const salt=randomBytes(16).toString('hex');const v=createHmac('sha256',S).update('v|'+await kdf(p,salt)).digest('hex');sql(n,`INSERT INTO account (id,salt,verifier) VALUES (1,'${salt}','${v}'); INSERT INTO work VALUES ('w1','工作',NULL)`);} process.exit(); }
let bad=0; const ok=(n,a,e)=>{const p=JSON.stringify(a)===JSON.stringify(e); if(!p)bad++; console.log(p?'PASS':'FAIL',n,p?'':JSON.stringify(a)+' != '+JSON.stringify(e));};
const post=(p,b,h={},m='POST')=>fetch(U+p,{method:m,headers:{'content-type':'application/json',...h},body:JSON.stringify(b)});
const key=async(c,p)=>kdf(p,(await(await fetch(U+'/login/salt?code='+c)).json()).salt);
const login=async(c,p)=>{const r=await post('/login',{code:c,key:await key(c,p)});return{s:r.status,h:{cookie:r.headers.get('set-cookie')?.split(';')[0],'x-worklog-user':c}}};
const count=(rs)=>rs.reduce((a,r)=>(a[r.status]=(a[r.status]??0)+1,a),{});
const day=async(d,h)=>(await(await fetch(U+'/api/day/'+d,{headers:h})).json());
const sum=(l)=>l.reduce((a,r)=>a+r.tenths,0);
const A=(await login('amy','amy-password')).h,B=(await login('ben','ben-password')).h;
ok('wrong password',(await login('amy','ben-password')).s,401); ok('unknown code',(await login('zoe','whatever-pw')).s,401);
ok('A session as B',(await fetch(U+'/api/day/2026-12-01',{headers:{...A,'x-worklog-user':'ben'}})).status,409);
ok('forged',(await fetch(U+'/api/day/2026-12-01',{headers:{cookie:A.cookie.replace('amy','ben'),'x-worklog-user':'ben'}})).status,401);
// 1. 60 concurrent 1h inserts
let rs=await Promise.all(Array.from({length:60},(_,i)=>post('/api/records',{date:'2026-12-01',hours:1,content:'r'+i},A))); ok('60 concurrent inserts',count(rs),{201:24,422:36}); ok('  total 24h',sum(await day('2026-12-01',A)),240); ok('  ben empty',(await day('2026-12-01',B)).length,0);
// 0.1h precision
rs=await Promise.all(Array.from({length:260},()=>post('/api/records',{date:'2026-12-02',hours:0.1,content:'x'},A))); ok('260 x 0.1h',count(rs),{201:240,422:20});
// moves into one day
for(let i=0;i<20;i++) await post('/api/records',{date:`2026-11-${String(i+1).padStart(2,'0')}`,hours:5,content:'m'},A);
let all=(await(await fetch(U+'/api/range',{headers:A})).json()).filter(r=>r.date.startsWith('2026-11')); rs=await Promise.all(all.map(r=>post('/api/records/'+r.id,{date:'2026-12-03',version:1},A,'PATCH'))); ok('20 concurrent moves of 5h',count(rs),{200:4,422:16}); ok('  total 20h',sum(await day('2026-12-03',A)),200);
// same record version
const one=(await day('2026-12-03',A))[0]; rs=await Promise.all(Array.from({length:10},()=>post('/api/records/'+one.id,{hours:4,version:one.version},A,'PATCH'))); ok('10 edits same version',count(rs),{200:1,409:9});
// delete work vs insert
rs=await Promise.all([...Array.from({length:15},()=>post('/api/records',{date:'2026-12-04',hours:1,content:'w',workId:'w1'},A)),fetch(U+'/api/works/w1',{method:'DELETE',headers:A}),...Array.from({length:15},()=>post('/api/records',{date:'2026-12-04',hours:1,content:'w',workId:'w1'},A))]);
console.log('  work deletion race',count(rs)); ok('  after delete rejected',(await post('/api/records',{date:'2026-12-04',hours:1,content:'w',workId:'w1'},A)).status,404); ok('  hidden',(await day('2026-12-04',A)).length,0);
// lock
const k=await key('ben','wrong-password-1'); rs=await Promise.all(Array.from({length:30},()=>post('/login',{code:'ben',key:k}))); ok('30 concurrent guesses',count(rs),{401:5,429:25}); ok('locked for right pw',(await login('ben','ben-password')).s,429); ok('existing session ok',(await fetch(U+'/api/day/2026-12-01',{headers:B})).status,200);
// CPU per request in the runtime
const pids=execSync('pgrep -x workerd').toString().trim().split('\n'); const cpu=()=>pids.reduce((a,p)=>{const f=readFileSync(`/proc/${p}/stat`,'utf8').split(') ')[1].split(' ');return a+(+f[11])+(+f[12])},0)*10;
const ak=await key('amy','amy-password');
for(const [n,f,N] of [['noop',()=>fetch(U+'/noop'),1000],['login (browser KDF)',()=>post('/login',{code:'amy',key:ak}),400],['save+auth',(i)=>post('/api/records',{date:`20${20+i%5}-0${1+i%9}-${10+i%18}`,hours:0.1,content:'c'},A),400],['read day',()=>fetch(U+'/api/day/2026-12-02',{headers:A}),400],['server PBKDF2 100k',()=>post('/server-kdf',{}),50]]){for(let i=0;i<20;i++)await(await f(i)).text();const t=cpu();for(let i=0;i<N;i++){const r=await f(i);await r.text();if(r.status>=300)console.log('  status',r.status)}console.log('CPU',n,((cpu()-t)/N).toFixed(2),'ms/request (runtime total, n='+N+')');}
let t=performance.now(); await kdf('amy-password','00'.repeat(16)); console.log('client KDF 600k wall',Math.round(performance.now()-t),'ms (node)');
console.log(bad?`FAILED ${bad}`:'ALL PASS'); process.exit(bad?1:0);
