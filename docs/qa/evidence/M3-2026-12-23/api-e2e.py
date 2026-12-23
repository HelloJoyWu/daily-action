import json,urllib.request,urllib.error,csv,io
from pathlib import Path
b='http://127.0.0.1:3103/api/v1.1'
out=Path(__file__).resolve().parent
def req(path,data=None,method=None):
 r=urllib.request.Request(b+path,json.dumps(data).encode() if data is not None else None,{'Content-Type':'application/json'},method=method)
 with urllib.request.urlopen(r) as x:
  return json.load(x) if x.status!=204 else None
def stage(name,w):
 cal=req('/calendar?month=2026-12');day=req('/daily-records?date=2026-12-23')
 detail=req('/works/'+w['id']) if name!='deleted' else None
 records=req('/works/'+w['id']+'/daily-records') if detail else None
 ids={x['id'] for x in cal['works']}
 assert (w['id'] in ids)==(name not in ['created','deleted'])
 assert round(sum(d['totalHours'] for d in cal['days']),1)==cal['totalHours']
 assert round(sum(t['hours'] for t in cal['typeHours']),1)==cal['totalHours']
 if records:
  assert detail['estimatedDurationDays']==5
  assert detail['plannedDateCount']==(0 if name=='created' else 3 if name in ['planned','recorded'] else 2)
  assert records['totalHours']==(0 if name in ['created','planned'] else 1.5)
  mine=[r for r in day['items'] if r['workId']==w['id']]
  assert sum(r['durationHours'] for r in mine)==records['totalHours']
 else:
  assert not any(r['workId']==w['id'] for r in day['items'])
 (out/('e2e-'+name+'.json')).write_text(json.dumps({'work':detail,'calendar':cal,'day':day,'records':records},ensure_ascii=False,indent=2))
 print(name+': PASS')
t=req('/work-types',{'name':'M3本機驗收','color':'#12604A'})
w=req('/works',{'workTypeId':t['id'],'title':'M3整合全流程','estimatedDurationDays':5,'outputModes':['ADD'],'startDate':'2026-12-22'})
stage('created',w)
p=req('/works/'+w['id']+'/schedule/preview',{'version':w['version'],'startDate':'2026-12-22','estimatedDurationDays':3})
s=req('/works/'+w['id']+'/schedule',{'version':w['version'],'mode':'AUTO','startDate':'2026-12-22','estimatedDurationDays':3,'dates':[{'date':d} for d in p['dates']],'calendarVersions':p['calendarVersions']},'PUT')
w=s['work'];stage('planned',w)
r=req('/daily-records',{'workId':w['id'],'date':'2026-12-23','durationHours':1.5,'content':'- 測試, "引號"\n第二行'})
stage('recorded',w)
record0=req('/works/'+w['id']+'/daily-records')
w=req('/works/'+w['id']+'/status',{'version':w['version'],'status':'COMPLETED'},'PATCH');stage('completed',w)
assert req('/works/'+w['id']+'/daily-records')==record0
w=req('/works/'+w['id']+'/status',{'version':w['version'],'status':'IN_PROGRESS'},'PATCH');stage('reopened',w)
assert req('/works/'+w['id']+'/daily-records')==record0
req('/works/'+w['id'],{'version':w['version']},'DELETE');stage('deleted',w)
# 保留兩個工作供真實瀏覽器驗收
ui=[]
for title in ['M3拖曳驗收','M3未排程驗收']:
 ui.append(req('/works',{'workTypeId':t['id'],'title':title,'estimatedDurationDays':5,'outputModes':['ADD']}))
x=ui[0]
versions=req('/holiday-calendar/coverage?years=2026')
s=req('/works/'+x['id']+'/schedule',{'version':x['version'],'mode':'MANUAL','dates':[{'date':'2026-12-23'},{'date':'2026-12-24'}],'calendarVersions':[{'year':2026,'versionId':versions[0]['versionId']}]},'PUT')
ui[0]=s['work']
for h in [0.1,0.2,0.3]:
 req('/daily-records',{'workId':x['id'],'date':'2026-12-23','durationHours':h,'content':'- CSV, "測試"\n第二行'})
(out/'ui-seed.json').write_text(json.dumps(ui,ensure_ascii=False,indent=2))
with urllib.request.urlopen(b+'/calendar/export?month=2026-12') as response:
 raw=response.read();headers=dict(response.headers)
 assert 'text/csv' in response.headers.get('Content-Type','')
 assert 'work-records-2026-12.csv' in response.headers.get('Content-Disposition','')
assert raw.startswith(b'\xef\xbb\xbf')
rows=list(csv.reader(io.StringIO(raw.decode('utf-8-sig'))))
mine=[r for r in rows if r[1]=='M3拖曳驗收']
assert len(mine)==3
assert all(r[4]=='\'- CSV, "測試"\n第二行' for r in mine)
assert not any(r[1]=='M3整合全流程' for r in rows)
(out/'work-records-2026-12.csv').write_bytes(raw)
(out/'csv-headers.json').write_text(json.dumps(headers,indent=2))
print('CSV: PASS BOM, headers, quoting, multiline, formula-prefix escaping, deleted work excluded')
print(json.dumps(ui,ensure_ascii=False))
