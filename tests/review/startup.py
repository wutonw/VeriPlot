"""Process-level checks for first-use diagnostics, deterministic startup expiry and unchanged files."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

root = Path(__file__).resolve().parents[2]
_default_dir = root/'release_portable'
exe = Path(sys.argv[1] if len(sys.argv)>1 else next((_default_dir/n for n in ('veriplot.exe','veriplot','画个图吧.exe') if (_default_dir/n).exists()), _default_dir/'veriplot')).resolve(strict=True)

def run(*args, expire=False, data=None):
    env=os.environ.copy()
    env.pop('VERIPLOT_STARTUP_TIMEOUT_MS',None)
    env.pop('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS',None)
    if expire:
        env['VERIPLOT_STARTUP_TIMEOUT_MS']='1'
    t=time.monotonic()
    p=subprocess.run([exe,*args],cwd=d,env=env,capture_output=True,input=data,
                     creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),timeout=18)
    print(args[0],p.returncode,round(time.monotonic()-t,3),flush=True)
    return p

def rpc(tool,expire=True,**kwargs):
    msgs=[dict(id=1,method='initialize',params=dict(protocolVersion='2024-11-05',capabilities={},clientInfo=dict(name='probe',version='1'))),
          dict(method='notifications/initialized',params={}),dict(id=2,method='tools/call',params=dict(name=tool,arguments=kwargs))]
    data=''.join(json.dumps(dict(jsonrpc='2.0',**m))+'\n' for m in msgs).encode()
    p=run('--mcp',expire=expire,data=data)
    body=json.loads(p.stdout.splitlines()[-1])['result']
    res=json.loads(body['content'][0]['text'])
    assert body.get('isError',False)==expire, res
    if expire:
        assert res['code']=='WEBVIEW_STARTUP_TIMEOUT' and not res['retryable'],res
    else:
        assert res['ok'],res
    print(tool,res.get('code','OK'))

with tempfile.TemporaryDirectory(prefix='VeriPlot 验证 ') as directory:
    d=Path(directory)
    spec={'apiVersion':'veriplot/v1','mode':'2d','plot2d':{'series':[dict(x=[0,1,2],y=[3,5,7],fit='linear')]}}
    batch=[dict(spec='s.json',out='test.png',report='r.json')]
    originals={'s.json':json.dumps(spec),'b.json':json.dumps(batch),'r.json':'{}','test.png':'old','iv.csv':'x,y\n0,1\n1,3\n2,5\n'}
    for k,v in originals.items():(d/k).write_text(v,encoding='utf8')
    p=run('--doctor')
    assert p.returncode==0 and json.loads(p.stdout)['ok'],(p.stdout,p.stderr)
    print(p.stdout.decode())
    assert run('--inspect','iv.csv',expire=True).returncode==0
    for args in [('--doctor',),('--render','s.json','--out','test.png','--report','r.json'),('--batch','b.json')]:
        p=run(*args,expire=True)
        assert p.returncode==78,(p.returncode,p.stdout,p.stderr)
        msg=json.loads(p.stdout if args[0]=='--doctor' else p.stderr.splitlines()[-1])
        assert msg['code']=='WEBVIEW_STARTUP_TIMEOUT',msg
    rpc('check_renderer',False)
    rpc('check_renderer')
    rpc('render_plot',spec='s.json',out='test.png')
    rpc('quick_plot',file='iv.csv',out='test.png',task='linear_fit',saveSpec='s.json')
    rpc('update_plot',filePath='s.json',patch={'title':'test'},renderOut='test.png')
    rpc('batch_render_plots',items=batch)
    assert {f.name:f.read_text(encoding='utf8') for f in d.iterdir()}==originals
    print('PASS startup, diagnostics, failure handling and output protection')
