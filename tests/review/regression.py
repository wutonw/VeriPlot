"""Run with Python 3.10+ on Windows. Optional argument: path to agent_test_kit.
Results are written to a new run-* folder beside this script. No third-party dependencies.
Exit 1 means at least one regression check failed. See results.json for details.
"""
from pathlib import Path
import hashlib, json, math, statistics, subprocess, sys, tempfile
kit = Path(sys.argv[1] if len(sys.argv)>1 else Path(__file__).resolve().parents[3]/'agent_test_kit').resolve()
data_dir = Path(__file__).resolve().parent/'data'
if not data_dir.is_dir():
    data_dir = kit/'data'
if not data_dir.is_dir():
    data_dir = Path(__file__).resolve().parents[3]/'agent_test_kit'/'data'
exe = next((kit/n for n in ('veriplot.exe','veriplot','画个图吧.exe') if (kit/n).exists()), kit/'veriplot')
out = Path(tempfile.mkdtemp(prefix='run-',dir=Path(__file__).resolve().parent))
results = dict(exe=str(exe),sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),tests=[])
def save(name,obj):
    path=out/name
    path.write_text(json.dumps(obj,ensure_ascii=False,indent=2),encoding='utf8')
    return path
def run(*args,data=None):
    return subprocess.run([exe,*args],cwd=kit,input=data,capture_output=True,timeout=30,
                          creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def record(name,passed,**details):
    results['tests'].append(dict(name=name,passed=bool(passed),**details))
    print('PASS' if passed else 'FAIL',name)
    save('results.json',results)
def render(name,series):
    p=save(name+'.json',dict(apiVersion='veriplot/v1',mode='2d',plot2d=dict(series=[series])))
    report=out/(name+'.report.json')
    r=run('--render',p,'--strict','--out',out/(name+'.svg'),'--report',report)
    if r.returncode:
        (out/(name+'.log')).write_bytes(r.stdout+r.stderr)
        return r.returncode,{}
    return 0,json.loads(report.read_text(encoding='utf-8-sig'))['series'][0]
for start in (0,1700000000):
    name='time_'+str(start)
    x=list(range(start,start+10))
    y=list(range(1,20,2))
    expected=statistics.linear_regression(x,y).slope
    rc,z=render(name,dict(x=x,y=y,fit='linear'))
    actual=((z.get('parameters') or {}).get('slope') or {}).get('value')
    record(name,actual is not None and math.isclose(actual,expected,rel_tol=1e-8)
           and math.isclose(z.get('r2') or 0,1,abs_tol=1e-10),
           expectedSlope=expected,slope=actual,r2=z.get('r2'),warning=z.get('warning'),exitCode=rc)
for name,series in [('typo',dict(x=[1,2,3],y=[1,2,3],fit='linera')),
                    ('constant_x',dict(x=[1,1,1],y=[1,2,3],fit='linear')),
                    ('too_few',dict(x=[1,2,3],y=[1,4,9],fit='poly',degree=5))]:
    rc,z=render(name,series)
    record(name,rc!=0,expected='strict should reject the request',exitCode=rc,warning=z.get('warning'))
for typ in ('linear','poly'):
    s=dict(csv=str(data_dir/'oscilloscope_5000.csv'),xCol=0,yCol=1,fit=typ)
    a=render(typ+'_full',s)[1]
    b=render(typ+'_reduced',dict(s,downsample=100))[1]
    same=all(a.get(k) is not None and a[k]==b.get(k) for k in ('parameters','r2','rmse'))
    record(typ+'_downsample',same and b.get('analysisPoints')==5000 and b.get('renderedPoints',5000)<5000,
           identicalResults=same,analysisPoints=b.get('analysisPoints'),renderedPoints=b.get('renderedPoints'))
def msg(i,method,**params):
    return json.dumps(dict(jsonrpc='2.0',method=method,params=params,**({} if i is None else dict(id=i))))
requests=[msg(1,'initialize',protocolVersion='2024-11-05',capabilities={},clientInfo=dict(name='regression',version='1')),
          msg(None,'notifications/initialized')]
for j,cols in enumerate([['time','A','B'],['time','B','A']]):
    p=out/f'order{j}.csv'
    rows=[dict(time=i,A=2*i+1,B=10-i) for i in range(5)]
    p.write_text(','.join(cols)+'\n'+'\n'.join(','.join(str(row[c]) for c in cols) for row in rows),encoding='utf8')
    requests.append(msg(j+2,'tools/call',name='quick_plot',arguments=dict(task='linear_fit',file=str(p),out=str(out/f'order{j}.svg'))))
r=run('--mcp',data=('\n'.join(requests)+'\n').encode())
responses={m.get('id'):m for m in map(json.loads,r.stdout.decode('utf-8-sig').splitlines())}
for j in (0,1):
    resp=responses[j+2]
    res=resp.get('result',{})
    text=res.get('content',[{}])[0].get('text','')
    try: body=json.loads(text)
    except ValueError: body={'message':text,'error':resp.get('error')}
    save(f'order{j}.response.json',body)
    rejected=res.get('isError') or body.get('ok') is False or 'error' in resp
    record('ambiguous_'+str(j),rejected and 'A' in str(body) and 'B' in str(body),
           expected='request an explicit column and offer A and B',ok=body.get('ok'),
           mapping=body.get('generatedSpec',{}).get('plot2d',{}).get('series'))
print(out)
sys.exit(int(any(not t['passed'] for t in results['tests'])))
