"""Regression cases for the shared canvas/SVG plot planner. Python 3.10 + Pillow."""
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

from PIL import Image, ImageChops

root = Path(__file__).resolve().parents[2]
_default_dir = root/'release_portable'
exe = Path(sys.argv[1]) if len(sys.argv)>1 else next((_default_dir/n for n in ('veriplot.exe','veriplot','画个图吧.exe') if (_default_dir/n).exists()), _default_dir/'veriplot')
exe = exe.resolve(strict=True)
out = Path(tempfile.mkdtemp(prefix='layout-',dir=Path(__file__).parent))
print(out, flush=True)
specs = {}
def plot(name,series,**options):
    specs[name] = dict(mode='2d',plot2d=dict(series=series,**options))

phase = dict(name='Orbit',parametric=dict(x='4.5+2*cos(t)',y='5+2*sin(t)'),showFormula=True)
plot('cases',[phase])
plot('narrow',[dict(x=[1+i*1e-12 for i in range(4)],y=[0,1,2,3],fit='linear',showFormula=True)])
for name,policy in [('signed',{}),('clip',dict(polarNegative='clip'))]:
    plot(name,[dict(x=[0,0],y=[-2,2],fit='scatter',markerSize=6,color='#bb0033')],
         coordMode='polar',**policy)
xs = [i/10 for i in range(101)]
plot('crowded',[dict(x=xs,y=[i+math.sin(x) for x in xs],fit='line',markerSize=0,
                     name='Channel '+str(i+1)) for i in range(10)]+[phase],
     annotations=[dict(type='point',x=1,y=9,label='Peak')],legendPos='top-left')
for kind in ['surface','heatmap']:
    specs[kind] = dict(mode='3d',field3d=dict(kind=kind,expr='exp(-3*(x^2+y^2))+0.2*sin(4*x)*cos(4*y)',
                      xRange=[-2,2],yRange=[-2,2],fullBleed=True,gridN=180,showWireframe=True))
jobs = []
for name,spec in specs.items():
    spec['apiVersion']='veriplot/v1'
    for ext in ('svg','png'):
        dest=name+'.'+ext
        jobs.append(dict(spec=spec,out=dest,report=dest+'.json',width=1200,height=800,scale=1))
(out/'batch.json').write_text(json.dumps(jobs),encoding='utf8')
p=subprocess.run([exe,'--batch','batch.json','--strict'],cwd=out,capture_output=True,
                 timeout=100,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
if p.returncode: raise RuntimeError(p.stderr.decode(errors='replace')[:1000])
def report(name,ext='svg'):
    return json.loads((out/(name+'.'+ext+'.json')).read_text(encoding='utf8'))
def svg(name):
    return ET.parse(out/(name+'.svg')).getroot()
def texts(name):
    return [''.join(e.itertext()) for e in svg(name).iter() if e.tag.endswith('text')]
def rgb(name):
    with Image.open(out/(name+'.png')) as img: return img.convert('RGB')
for name in specs:
    assert report(name)['ok'] and report(name,'png')['ok']
    assert rgb(name).size==(1200,800)
    assert report(name).get('quality')==report(name,'png').get('quality')
    svg(name)
t=''.join(texts('cases'))
assert 'begincases' not in t and 'endcases' not in t and '{' in t and 'x(t)' in t and 'y(t)' in t,t
s=report('narrow')['series'][0]
assert s['warning'] and abs(s['parameters']['slope']['value']/1e12-1)<1e-5
assert 'tick' in ''.join(texts('narrow')),texts('narrow')
for name in ['signed','clip']:
    assert report(name)['polarNegative']==name
    dots=[float(e.get('cx')) for e in svg(name).iter() if e.tag.endswith('circle') and e.get('fill')=='#bb0033']
    assert len(dots)>=2 and dots[1]>600 and (dots[0]<500 if name=='signed' else abs(dots[0]-600)<1),dots
assert ImageChops.difference(rgb('signed'),rgb('clip')).getbbox()
q=report('crowded')['quality']
assert not any(q[k] for k in ('legendOverlap','formulaOverlap','boxesOverlap','boxClipped')),q
for name in ['surface','heatmap']:
    assert 'cbFade' in (out/(name+'.svg')).read_text(encoding='utf8')
    assert len(rgb(name).getcolors(100) or [])==0
# The fade must not add a dark stripe to an otherwise white background.
assert rgb('surface').crop((1040,5,1100,10)).getextrema()[0][0] > 245
result=dict(sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),renders=len(jobs),quality=q,ok=True)
(out/'results.json').write_text(json.dumps(result,indent=2),encoding='utf8')
print(result)
