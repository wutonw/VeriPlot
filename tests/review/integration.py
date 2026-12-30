"""Portable CLI/MCP integration checks. Python 3.10+, no pip dependencies."""
from pathlib import Path
import base64, hashlib, json, struct, subprocess, sys, tempfile, xml.etree.ElementTree as ET, zlib
root=Path(__file__).resolve().parent
kit=Path(sys.argv[1] if len(sys.argv)>1 else Path(__file__).resolve().parents[3]/'agent_test_kit').resolve()
exe = next((kit/n for n in ('veriplot.exe','veriplot','画个图吧.exe') if (kit/n).exists()), kit/'veriplot')
out=Path(tempfile.mkdtemp(prefix='integration-',dir=root))
print(out)
def invoke(*args,data=None,fail=False):
    p=subprocess.run([exe,*args],cwd=out,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),input=data,capture_output=True,timeout=35)
    if (p.returncode!=0)!=fail:raise RuntimeError((args,p.returncode,(p.stderr+p.stdout).decode(errors='replace')[:500]))
    return p.stdout.decode()
def save(name,obj):
    (out/name).write_text(json.dumps(obj,ensure_ascii=False,indent=2),encoding='utf8')
def png(path):
    data=path.read_bytes()
    assert data[:8]==b'\x89PNG\r\n\x1a\n'
    pixels=struct.unpack('>II',data[16:24])
    offset=8
    dpi=[]
    while offset<len(data):
        n=int.from_bytes(data[offset:offset+4],'big')
        chunk=data[offset+4:offset+8+n]
        assert zlib.crc32(chunk)==int.from_bytes(data[offset+8+n:offset+12+n],'big')
        if chunk[:4]==b'pHYs':
            x,y,u=struct.unpack('>IIB',chunk[4:])
            assert x==y and u==1
            dpi.append(x*.0254)
        offset+=12+n
    return list(pixels),dpi
(out/'wave.tsv').write_text('t\tA\tE\n\t200\t1\n0\t1\t0.2\n1\t3\t0.3\n2\t5\t0.4\n',encoding='utf8')
row=dict(csv='wave.tsv',xCol='t',yCol='A',errCol='E',fit='linear')
spec=dict(apiVersion='veriplot/v1',mode='2d',plot2d=dict(series=[row]))
save('spec.json',spec)
src=(out/'spec.json').read_bytes()
invoke('--render','spec.json','--out','x.png','--report','./spec.json',fail=True)
assert src==(out/'spec.json').read_bytes()
invoke('--render','spec.json','--out','x.png','--width-mm','89','--scale','1',fail=True)
invoke('--render','spec.json','--out','print.png','--width-mm','89','--dpi','600','--report','print.json','--strict')
pixels,dpi=png(out/'print.png')
assert pixels[0]==2102 and len(dpi)==1 and abs(dpi[0]-600)<.02
z=json.loads((out/'print.json').read_text(encoding='utf8'))['series'][0]
assert (z['sourceRows'],z['validRows'],z['missingRows'])==(4,3,1) and z['parameters']['slope']['value']==2
(out/'invalid.csv').write_text('t,A,E\n0,2,0.1\n1,3,-0.2\n')
bad=json.loads(json.dumps(spec))
bad['plot2d']['series'][0]['csv']='invalid.csv'
save('bad.json',bad)
assert 'INVALID_ERROR_BAR' in invoke('--validate','bad.json','--strict',fail=True)
def msg(i,m,**params):return json.dumps(dict(jsonrpc='2.0',method=m,params=params,**({} if i==0 else dict(id=i))))
req=[msg(1,'initialize',protocolVersion='2024-11-05',capabilities={},clientInfo=dict(name='audit',version='1')),msg(0,'notifications/initialized'),msg(2,'tools/list')]
for tool,args in [('render_plot',dict(spec=spec,out='inline.svg',widthMm=89,dpi=600,strict=True)),('batch_render_plots',dict(items=[dict(spec=spec,out='batch.png',widthMm=89,dpi=600,report='batch.json'),dict(spec='spec.json',out='file.svg')],strict=True)),('quick_plot',dict(task='linear_fit',file='wave.tsv',x='t',y='A',error='E',out='quick.png',saveSpec='quick.json',exportPreset='ieee-single',dpi=600))]:
    req.append(msg(len(req),'tools/call',name=tool,arguments=args))
answers=[json.loads(l) for l in invoke('--mcp',data=('\n'.join(req)+'\n').encode()).splitlines()]
save('rpc.json',answers)
assert len(answers)==5
for m in answers[2:]:
    assert not m['result'].get('isError') and json.loads(m['result']['content'][0]['text'])['ok'],str(m)[:500]
assert float(ET.parse(out/'inline.svg').getroot().get('width').removesuffix('mm'))==89
assert png(out/'batch.png')==(pixels,dpi) and (out/'file.svg').exists() and (out/'batch.json').exists()
assert png(out/'quick.png')[0]==[2100,1500] and (out/'quick.json').exists()
jobs=[]
for name in 'resonance decay rheology spectra antenna heat helix saddle bar'.split():
    for ext in ['png','svg']:
        jobs.append(dict(spec=str(root/'figures'/(name+'.json')),out=name+'.'+ext,report=name+'.'+ext+'.json',width=1050,height=750,scale=1))
save('manifest.json',jobs)
invoke('--batch','manifest.json','--strict')
for job in jobs:
    assert json.loads((out/job['report']).read_text(encoding='utf8'))['ok']
    p=out/job['out']
    if p.suffix=='.svg': ET.parse(p)
    else: assert png(p)[0]==[1050,750]
save('results.json',dict(ok=True,exeSha256=hashlib.sha256(exe.read_bytes()).hexdigest(),pngPixels=pixels,pngDpi=dpi,svgWidthMm=89,renderCount=len(jobs),tsvValidRows=z['validRows'],mcp=['render_plot','batch_render_plots','quick_plot']))
print('PASS')
