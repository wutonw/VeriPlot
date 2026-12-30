"""Python 3.10+ and Pillow. Exercise the actual Windows EXE, including failed writes."""
from pathlib import Path
from PIL import Image
import hashlib
import json
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
kit = Path(sys.argv[1] if len(sys.argv)>1 else root.parents[2]/'agent_test_kit').resolve()
exe = next((kit/n for n in ('veriplot.exe','veriplot','画个图吧.exe') if (kit/n).exists()), kit/'veriplot')
out = Path(tempfile.mkdtemp(prefix='publication-', dir=root))
print(out)
results = dict(exeSHA256=hashlib.sha256(exe.read_bytes()).hexdigest(), tests=[], figures={})

def save(name, obj):
    (out/name).write_text(json.dumps(obj,ensure_ascii=False,indent=2),encoding='utf8')

def check(name, passed):
    results['tests'].append(dict(name=name,passed=bool(passed)))
    save('results.json', results)
    assert passed, name
    print('PASS', name)

def cli(*args, data=None, fail=False):
    p = subprocess.run([exe,*args],cwd=out,input=data,capture_output=True,timeout=40,
                       creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    assert (p.returncode!=0)==fail,(args,p.returncode,p.stderr.decode(errors='replace')[:500])
    return p.stdout.decode('utf8')

def rpc(tool, args, fail=False):
    messages = [
        dict(id=1,method='initialize',params=dict(protocolVersion='2024-11-05',capabilities={},clientInfo=dict(name='review',version='2'))),
        dict(method='notifications/initialized',params={}),
        dict(id=2,method='tools/call',params=dict(name=tool,arguments=args))]
    data = ''.join(json.dumps(dict(jsonrpc='2.0',**m))+'\n' for m in messages).encode()
    response = json.loads(cli('--mcp',data=data).splitlines()[-1])['result']
    assert response.get('isError',False)==fail,str(response)[:480]
    return response['content'][0]['text']

raw = ('\ufeff# Example\n"time, s","U, V",note\n0,1,"note, one"\n'
       '1,3,"a ""quote""\n# inside a note"\n2,5,abc\n3,null,test\n4,7.2e-1x,xyz\n5,11,OK\n')
(out/'input.csv').write_text(raw,encoding='utf8')
ins = json.loads(cli('--inspect','input.csv','--sample-rows','3'))
check('multiline, escaped quote and header delimiters',ins['columnCount']==3 and ins['rowCount']==6 and
      ins['sampleRows'][1]['note']=='a "quote"\n# inside a note' and ins['skippedCommentLines']==1)
spec = dict(apiVersion='veriplot/v1',mode='2d',style='paper',title='Calibration',
            plot2d=dict(xLabel='Time (s)',yLabel='Voltage (V)',series=[
                dict(csv='input.csv',xCol='time, s',yCol='U, V',name='Sensor',fit='linear')]))
save('project.json',spec)
original = (out/'input.csv').read_bytes()
cli('--render','project.json','--out','test.png','--report','input.csv',fail=True)
check('CSV cannot be the report destination',(out/'input.csv').read_bytes()==original)
jobs = []
for name in ['color.png','color.tiff','gray.png','gray.tif']:
    jobs.append(dict(spec='project.json',out=name,report=name+'.json',widthMm=89,dpi=600,grayscale=name.startswith('gray')))
save('figures.json',jobs)
cli('--batch','figures.json','--strict')
decoded={}
for job in jobs:
    name = job['out']
    report = json.loads((out/job['report']).read_text(encoding='utf8'))
    series = report['series'][0]
    col = ins['columns'][1]
    assert [series[k] for k in ('validRows','missingRows','invalidRows')]==[col[k] for k in ('validCount','missingCount','invalidCount')]==[4,1,1]
    assert abs(series['parameters']['slope']['value']-2)<1e-12
    with Image.open(out/name) as im:
        im.load()
        color = not job['grayscale']
        kind = 'TIFF' if name.endswith(('tif','tiff')) else 'PNG'
        details = dict(pixels=im.size,dpi=list(map(float,im.info['dpi'])),mode=im.mode,format=im.format,compression=im.info.get('compression'))
        results['figures'][name]=details
        assert im.format==kind and report['outputFormat']==kind.lower() and im.width==2102
        if kind=='TIFF':
            assert im.tag_v2[259]==5 and im.tag_v2[296]==2
            assert all(int(bit)==8 for bit in im.tag_v2[258])
        assert im.mode==('RGB' if kind=='TIFF' else 'RGBA') if color else im.mode=='L'
        check(name+' decodes at 600 dpi',all(abs(x-600)<.02 for x in details['dpi']))
        decoded[name]=im.convert('RGB').tobytes()
check('lossless decoded RGB and grayscale match PNG',decoded['color.tiff']==decoded['color.png'] and decoded['gray.tif']==decoded['gray.png'])
old=(out/'project.json').read_bytes()
(out/'live.tif').write_bytes(b'previous image')
bad=dict(filePath='project.json',patch=dict(title='Never publish'),renderOut='live.tif',widthMm=99999,dpi=600)
rpc('update_plot',bad,fail=True)
check('failed update preserves both files',(out/'project.json').read_bytes()==old and (out/'live.tif').read_bytes()==b'previous image')
reply=json.loads(rpc('update_plot',dict(bad,widthMm=89,patch=dict(title='Published'),grayscale=True)))
with Image.open(out/'live.tif') as im:
    check('successful update replaces both files',reply['saved'] and im.mode=='L' and json.loads((out/'project.json').read_text(encoding='utf8'))['title']=='Published')
args=dict(file='input.csv',task='linear_fit',x='time, s',y='U, V',out='fast.tif',saveSpec='fast.json',widthMm=99999)
(out/'fast.json').write_bytes(old)
rpc('quick_plot',args,fail=True)
check('failed quick_plot preserves saveSpec',(out/'fast.json').read_bytes()==old and not (out/'fast.tif').exists())
(out/'first.svg').write_bytes(b'previous svg')
save('fail.json',[dict(spec='project.json',out='first.svg',report='first.json'),
                  dict(spec='project.json',out='fail.png',widthMm=99999)])
cli('--batch','fail.json',fail=True)
check('failure in second batch item does not publish first item',
      (out/'first.svg').read_bytes()==b'previous svg' and not (out/'first.json').exists())
check('staging files cleaned up',not list(out.glob('.veriplot-*')))


