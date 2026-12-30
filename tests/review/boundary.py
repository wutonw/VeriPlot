"""Windows, Python 3.10+, no third-party modules. Test a portable build without touching the app directory."""
from pathlib import Path
import hashlib,json,math,subprocess,sys,tempfile
_default_dir=Path(__file__).resolve().parents[2]/'release_portable'
exe=(Path(sys.argv[1]) if len(sys.argv)>1 else next((_default_dir/n for n in ('veriplot.exe','veriplot','画个图吧.exe') if (_default_dir/n).exists()), _default_dir/'veriplot')).resolve(strict=True)
out=Path(tempfile.mkdtemp(prefix='veriplot-check-'))
print(exe, hashlib.sha256(exe.read_bytes()).hexdigest(),out,sep='\n')
results=[]
def test(name,ok,observed):
 results.append(dict(name=name,passed=bool(ok),observed=observed))
 print('PASS' if ok else 'FAIL',name,observed)
 (out/'checks.json').write_text(json.dumps(results,indent=2,ensure_ascii=False),encoding='utf8')
def save(name,obj):
 (out/name).write_text(obj if isinstance(obj,str) else json.dumps(obj),encoding='utf8')
def run(n,*args,data=None):
 p=subprocess.run([exe,*args],input=data,cwd=out,capture_output=True,timeout=45,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
 (out/(n+'.log')).write_bytes(p.stdout+b'\n'+p.stderr)
 return p
def read(n):
 return json.loads((out/n).read_text(encoding='utf8')) if (out/n).exists() else {}
def render(n,mode='2d',**conf):
 save(n+'.json',{'apiVersion':'veriplot/v1','mode':mode,**conf})
 p=run(n,'--render',n+'.json','--strict','--out',n+'.png','--report',n+'.report')
 return p.returncode,read(n+'.report')
def fit(n,x,y):
 rc,v=render(n,plot2d={'series':[dict(x=x,y=y,fit='linear')]})
 return v.get('series',[{}])[0]
def quick(n,task,file,**opts):
 msgs=[dict(id=1,method='initialize',params=dict(protocolVersion='2024-11-05',capabilities={},clientInfo=dict(name='check',version='1'))),dict(method='notifications/initialized',params={}),dict(id=2,method='tools/call',params=dict(name='quick_plot',arguments=dict(task=task,file=file,out=n+'.png',**opts)))]
 data=''.join(json.dumps(dict(jsonrpc='2.0',**m))+'\n' for m in msgs).encode()
 p=run(n,'--mcp',data=data)
 r=json.loads(p.stdout.splitlines()[-1])['result']
 text=r['content'][0]['text']
 try:v=json.loads(text)
 except ValueError:v={'message':text}
 return r.get('isError',False),v
x=[0,1,2,3]
for n,k in [('unit',1),('pico',1e-12)]:
 a=fit(n,x,[i*k for i in [1,3,3,1]])
 test(n+' R2 should be zero',abs(a.get('r2') if a.get('r2')!=None else 999)<1e-9,a.get('r2'))
a=fit('tiny',x,[i*1e-13 for i in x])
test('nonzero slope in formula',a.get('formulaPlain') and not a['formulaPlain'].startswith('y = 0x'),a.get('formulaPlain'))
a=fit('epoch',[1700000000000+i for i in x],[1,3,5,7])
test('epoch millisecond slope',math.isclose((a.get('parameters') or {}).get('slope',{}).get('value',0),2,rel_tol=1e-7),a.get('formulaPlain'))
a=fit('dof',[0,3],[1,4])
test('no estimated precision with zero dof',a.get('dof')==0 and a['parameters']['slope'].get('stdError') is None,a.get('paramsSummary'))
save('pie.csv','n\n2\nnull\n4\n')
rc,v=render('pie','stats',stats=dict(kind='pie',csv='pie.csv',categories=['A','B','C']))
slices={s['label']:s['value'] for s in v.get('slices',[])}
test('reject missing slice or align categories',rc!=0 or (slices.get('C')==4 and slices.get('B')!=4),[rc,slices])
for n,mode,kw in [('neg','stats',dict(stats=dict(kind='pie',values=[2,-5,3]))),('bar','stats',dict(stats=dict(kind='bar',categories=['A','B','C'],series=[dict(name='v',values=[1,'bad',3])]))),('scatter','3d',dict(field3d=dict(kind='scatter3',scatter=dict(x=[1,2,3],y=[1,None,5],z=[1,2,3]))))]:
 rc,v=render(n,mode,**kw)
 test('strict rejection '+n,rc!=0,rc)
save('small.csv','t,A,B\n0,1,101\n1,2,102\n2,3,103\n')
save('dup.csv','t,Y,Y\n0,1,101\n1,2,102\n2,3,103\n')
err,v=quick('dup','linear_fit','dup.csv',x=0,y=2)
test('duplicate columns by index',not err and v.get('report',{}).get('series',[{}])[0].get('parameters',{}).get('intercept',{}).get('value')==101,err)
for n,kw in [('y',dict(y='B')),('yCols',dict(yCols=['B']))]:
 err,v=quick(n,'waveform','small.csv',x='t',**kw)
 names=[s['name'] for s in v.get('report',{}).get('series',[])]
 test(n+' request only B', (err and n=='y') or (not err and names==['B']),names)
save('batch.json',[dict(spec='unit.json',out='b.png',report='b.report',width_mm=89,dpi=600)])
rc=run('b','--batch','batch.json','--strict').returncode
mm=read('b.report').get('export',{}).get('widthMm')
test('reject typo or honor width',rc!=0 or (mm and abs(mm-89)<0.05),mm)
with (out/'large.csv').open('w') as f:
 f.write('t,y,z\n')
 f.writelines(f'{i},{2*i+3},{i%127}\n' for i in range(200000))
for n,mode,kw in [('fitLarge','2d',dict(plot2d=dict(series=[dict(csv='large.csv',fit='linear',xCol=0,yCol=1,downsample=800)]))),('histLarge','stats',dict(stats=dict(csv='large.csv',kind='histogram',col=2,bins=25))),('scatterLarge','3d',dict(field3d=dict(kind='scatter3',scatter=dict(csv='large.csv',xCol=0,yCol=1,zCol=2))))]:
 rc,v=render(n,mode,**kw)
 ok=rc==0 and v.get('analysisOk') and (out/(n+'.png')).stat().st_size>0
 if ok and mode=='2d':
  s=v['series'][0]
  ok=s['analysisPoints']==200000 and s['renderedPoints']<=800 and math.isclose(s['parameters']['slope']['value'],2,rel_tol=1e-7)
 test('200k '+n,ok,rc)
print('Passed',sum(r['passed'] for r in results),'of',len(results))
sys.exit(int(not all(r['passed'] for r in results)))
