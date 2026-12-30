import os,sys,json,hashlib,subprocess,tempfile
from pathlib import Path
from PIL import Image
base=Path(__file__).resolve().parent
_default_dir=base.parents[1]/'release_portable'
exe=(Path(sys.argv[1]) if len(sys.argv)>1 else next((_default_dir/n for n in ('veriplot.exe','veriplot','画个图吧.exe') if (_default_dir/n).exists()), _default_dir/'veriplot')).resolve(strict=True)
out=Path(tempfile.mkdtemp(prefix='agent-'))
os.chdir(out)
tests=[]
def check(name,ok):
 print(name,ok,flush=True)
 tests.append(dict(name=name,passed=bool(ok)))
 Path('agent.json').write_text(json.dumps(dict(exe=str(exe),sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),tests=tests),indent=2))
 assert ok
def run(*args,data=None):
 return subprocess.run([exe,*args],input=data,capture_output=True,timeout=40,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def rpc(n,tool='quick_plot',fail=False,**args):
 if tool=='quick_plot':args['out']=n+'.png'
 msgs=[dict(id=1,method='initialize',params=dict(protocolVersion='2024-11-05',capabilities={},clientInfo=dict(name='test',version='1'))),dict(method='notifications/initialized',params={}),dict(id=2,method='tools/call',params=dict(name=tool,arguments=args))]
 r=json.loads(run('--mcp',data=''.join(json.dumps(dict(jsonrpc='2.0',**m))+'\n' for m in msgs).encode()).stdout.splitlines()[-1])['result']
 s=r['content'][0]['text']
 Path(n+'.json').write_text(s,encoding='utf8')
 assert r.get('isError',False)==fail,(n,s[:300])
 return json.loads(s)
Path('wide.csv').write_text(','.join('signal_'+str(i) for i in range(1024))+'\n'+('0,'*1023+'1\n')*10)
a=rpc('page','inspect_data',path='wide.csv',sampleRows=1)
check('page',a['nextOffset']==16 and len(a['columns'])==16 and a['columnCount']==1024)
b=rpc('next','inspect_data',path='wide.csv',offset=16)
check('next page',b['columns'][0]['index']==16)
b=rpc('lookup','inspect_data',path='wide.csv',columnFilter='signal_1023')
check('lookup',len(b['columns'])==1 and b['columns'][0]['index']==1023)
b=rpc('ambiguous',fail=True,task='linear_fit',file='wide.csv')
check('short ambiguity',len(json.dumps(b))<3000 and b['code']=='AMBIGUOUS_COLUMN')
f='signal.csv'
Path(f).write_text('time,A,B\n'+''.join(f'{i},{i*2},{i+1}\n' for i in range(10000)))
a=rpc('retry',file=f,task='linear_fit',y='B',downsample=800)['report']['series'][0]
check('retry and downsample',a['analysisPoints']==10000 and a['renderedPoints']<=800)
for name,opts in [('wrongY',dict(task='waveform',y='B')),('typo',dict(task='waveform',width_mm=89)),('type',dict(task='waveform',downsample='200')),('same',dict(task='linear_fit',x='A',y='A')),('bins',dict(task='histogram',bins=-1,col=1))]:
 e=rpc(name,file=f,fail=True,**opts)
 check(name,e['code'] and not Path(name+'.png').exists())
Path('dup.csv').write_text('t,Y,Y\n1,10,20\n')
check('dup samples',rpc('dup','inspect_data',path='dup.csv')['sampleRows'][0]==['1','10','20'])
Path('comment.csv').write_text('t,A,note\n0,2,ok\n1,3,ok\n')
check('comment',len(rpc('comment',file='comment.csv',task='waveform',x='t')['report']['series'])==1)
spec=dict(apiVersion='veriplot/v1',mode='2d',plot2d=dict(series=[dict(x=[1,2,3],y=[2,3,4],fit='linear')]))
Path('spec.json').write_text(json.dumps(spec))
Path('batch.json').write_text(json.dumps([dict(spec=spec,out='correct.png',widthMm=89,dpi=600,grayscale=True)]))
check('batch globals rejected',run('--batch','batch.json','--dpi','600').returncode!=0)
check('dual mode rejected',run('--validate','spec.json','--render','spec.json','--out','wrong.png').returncode!=0)
assert run('--batch','batch.json','--strict').returncode==0
im=Image.open('correct.png')
check('89mm grayscale',im.width==2102 and im.mode=='L' and abs(im.info['dpi'][0]-600)<0.1)
