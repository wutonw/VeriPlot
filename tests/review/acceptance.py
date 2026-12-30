"""Windows, Python 3.10+. Run beside checks/, figures/ and print/.
Usage: python acceptance.py [path_to_agent_test_kit]
These are proposed product acceptance criteria, not journal certifications.
Inspect the results and files after each run. Exit 1 means at least one target was missed.
"""
from pathlib import Path
import sys, subprocess, json, hashlib, tempfile, struct, re
root=Path(__file__).resolve().parent
kit=Path(sys.argv[1] if len(sys.argv)>1 else Path(__file__).resolve().parents[3]/'agent_test_kit').resolve()
exe = next((kit/n for n in ('veriplot.exe','veriplot','画个图吧.exe') if (kit/n).exists()), kit/'veriplot')
out=Path(tempfile.mkdtemp(prefix='acceptance-',dir=root))
results={'exe':str(exe),'sha256':hashlib.sha256(exe.read_bytes()).hexdigest(),'checks':[]}
def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))
def check(name,ok,**detail):
    print('PASS' if ok else 'FAIL',name)
    results['checks'].append(dict(test=name,passed=bool(ok),**detail))
    (out/'results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf8')
def test(src,name,ext='png',args=()):
    spec=read(root/(src+'.json'))
    if name=='gaps':
        spec['plot2d']['series'][0]['csv']=str(root/'checks/gaps.csv')
    path=out/(name+'.json')
    path.write_text(json.dumps(spec,ensure_ascii=False,indent=2),encoding='utf8')
    dst=out/(name+'.'+ext)
    rpt=out/(name+'.report.json')
    p=subprocess.run([exe,'--render',path,'--out',dst,'--report',rpt,'--strict',*args],capture_output=True,cwd=kit,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),timeout=30)
    msg=(p.stdout+p.stderr).decode('utf8',errors='replace')
    if msg:(out/(name+'.log')).write_text(msg,encoding='utf8')
    return p.returncode,read(rpt) if rpt.exists() else {},dst,msg
for n in ['invalidlog','rank','exp_bad','log_bad','short_err','bad_error']:
    code,report,dst,msg=test('checks/'+n,n)
    check(n,code!=0 and '"errors"' in msg,exit=code,warning=report.get('series',[{}])[0].get('warning'))
code,r,_,_=test('checks/gaps','gaps')
rows=[r['series'][0].get(key) for key in ['sourceRows','validRows','missingRows','invalidRows']]
check('source rows, valid, missing, invalid',rows==[6,4,1,1],observed=rows)
for n in ['poly0','poly1']:
    _,r,_,_=test('checks/'+n,n)
    z=r['series'][0]
    x=read(root/f'checks/{n}.json')['plot2d']['series'][0]
    c=[z['parameters'][f'c{i}']['value'] for i in (3,2,1,0)]
    def predict(t):
        return ((c[0]*t+c[1])*t+c[2])*t+c[3]
    legacy_error=max(abs(predict(a)-b) for a,b in zip(x['x'],x['y']))
    model=z.get('evaluation',{})
    def evaluate(t):
        if model.get('basis')!='centered-power': return predict(t)
        u=(t-model['xCenter'])/model['xScale']
        y=0.
        for v in reversed(model['coefficientsAscending']): y=y*u+v
        return y+model['yOffset']
    error=max(abs(evaluate(a)-b) for a,b in zip(x['x'],x['y']))
    check(n+' exported model reproduces data',error<1e-6,maxError=error,rmse=z['rmse'],
          legacyExpandedError=legacy_error,basis=model.get('basis'))
_,r,dst,_=test('figures/heat','heat','svg',['--width','1050','--height','750'])
embedded='data:image/png' in dst.read_text(encoding='utf8')
check('heatmap accurately described',not embedded or r.get('outputKind')=='hybrid',embeddedPNG=embedded,declared=r.get('outputKind'))
_,r,_,_=test('checks/crowd','crowd','png',['--width','500','--height','350','--scale','1'])
check('clipping detected or rejected',r.get('quality',{}).get('labelClipped') or not r.get('ok'),quality=r.get('quality'),note='Visually recheck crowd.png if auto-wrapping is implemented.')
def png(path):
    data=path.read_bytes()
    assert data.startswith(b'\x89PNG')
    pos=8
    info={'pixels':list(struct.unpack('>II',data[16:24])),'dpi':None,'sha256':hashlib.sha256(data).hexdigest()}
    while pos<len(data):
        length=struct.unpack('>I',data[pos:pos+4])[0]
        if data[pos+4:pos+8]==b'pHYs':
            x,y,unit=struct.unpack('>IIB',data[pos+8:pos+17])
            if unit==1:info['dpi']=[x*.0254,y*.0254]
        pos+=length+12
    return info
presets={}
for n in ['standard','square','ieee-single','ieee-double']:
    _,_,dst,_=test('print/'+n,n)
    presets[n]=png(dst)
a,b=presets['square']['pixels']
check('square',a==b,pixels=[a,b])
check('column presets distinguishable',presets['ieee-single']['sha256']!=presets['ieee-double']['sha256'],outputs=presets)
for scale in (1,2,4):
    _,_,dst,_=test('print/single300','scale'+str(scale),'png',['--width','1050','--height','750','--scale',str(scale)])
    meta=png(dst)
    check('explicit scale '+str(scale),meta['pixels']==[1050*scale,750*scale],**meta)
print(out)
sys.exit(int(any(not x['passed'] for x in results['checks'])))
