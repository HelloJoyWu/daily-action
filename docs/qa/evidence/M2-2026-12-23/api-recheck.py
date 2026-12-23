import json,urllib.request,urllib.error
from pathlib import Path
EVIDENCE=Path(__file__).resolve().parent
base='http://127.0.0.1:3102/api/v1.1'
works=json.load(open(EVIDENCE/'seed.json'))
def req(path,method='GET',data=None):
 r=urllib.request.Request(base+path,json.dumps(data).encode() if data is not None else None,{'Content-Type':'application/json'},method=method)
 try:
  with urllib.request.urlopen(r) as x:
   return x.status,json.load(x)
 except urllib.error.HTTPError as x:
  return x.code,json.load(x)
status,before=req('/daily-records?date=2026-12-22')
r=next(x for x in before['items'] if x['workId']==works[0]['id'])
checks=[('/daily-records','POST',{'workId':works[0]['id'],'date':'2026-12-24','durationHours':1,'content':'future'},422,'FUTURE_DATE_NOT_ALLOWED'),
('/daily-records','POST',{'workId':works[0]['id'],'date':'2026-12-22','durationHours':0.25,'content':'precision'},400,'VALIDATION_ERROR'),
('/daily-records/'+r['id'],'PATCH',{'version':r['version'],'date':'2026-12-24'},422,'FUTURE_DATE_NOT_ALLOWED'),
('/daily-records/'+r['id'],'PATCH',{'version':r['version']-1,'content':'stale'},409,'VERSION_CONFLICT')]
for path,method,data,expected,code in checks:
 status,res=req(path,method,data)
 assert status==expected and res.get('code')==code,(status,res)
 print(json.dumps({'method':method,'path':path,'request':data,'status':status,'response':res},ensure_ascii=False))
_,after=req('/daily-records?date=2026-12-22')
assert before==after
print('PASS: all rejected requests left the day snapshot unchanged')
for date in ['2026-12-22','2026-12-23']:
 _,day=req('/daily-records?date='+date)
 open(EVIDENCE/('day-'+date+'.json'),'w').write(json.dumps(day,ensure_ascii=False,indent=2))
for i,w in enumerate(works):
 _,actual=req('/works/'+w['id'])
 assert actual==w
print('PASS: both Work DTOs unchanged after record creation and editing')
