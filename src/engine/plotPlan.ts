import type { PlotConfig, Viewport } from '../types';
import { computeLayoutMetrics, hasRightYAxis, mapXToScreen, mapYToScreen, polarRadius,
  type ComputedEntry, type PlotRect } from './plotLayout';
import { estimateMathSvgWidth, parseLatexMath, parseMixedLatex } from './latexPlot';

interface Box { x:number; y:number; w:number; h:number }
type Sample = { x:number; y:number; pad:number; weight:number };

function formulaRows({curve,fit}: ComputedEntry) {
  if (!curve.visible || !curve.showFormula || !fit.formulaLatex) return [];
  const cases = /^\\begin\{cases\}([\s\S]*)\\end\{cases\}$/.exec(fit.formulaLatex);
  const lines = (cases?.[1] ?? fit.formulaLatex).split('\\\\');
  if (fit.r2 != null) {
    const rounded = fit.r2.toFixed(4);
    lines[lines.length-1] += ',\\; R^{2} = ' + (rounded === '1.0000' && fit.r2 < 1 ? fit.r2.toPrecision(9) : rounded);
  }
  return lines.map((line,i) => ({
    nodes: parseLatexMath(line.replace(/&=/g,'=')), color:curve.color,
    indent: cases ? 1 : 0, brace: cases && i === 0 ? lines.length : 0
  }));
}

// Bound the cost of layout even when a series contains millions of points.
function obstacles(entries: ComputedEntry[], c: PlotConfig, vp: Viewport, main: PlotRect) {
  const points: Sample[] = [];
  const logX = c.coordMode === 'log-x' || c.coordMode === 'log-xy';
  const logY = c.coordMode === 'log-y' || c.coordMode === 'log-xy';
  const right = {...vp, yMin:vp.y2Min ?? 0, yMax:vp.y2Max ?? 10};
  const sx = (x:number) => mapXToScreen(x,main,vp,logX,!!c.invertX);
  const sy = (y:number,r:boolean) => mapYToScreen(y,main,r ? right : vp,!r && logY,!!(r ? c.invertY2 : c.invertY));
  for (const {curve,fit} of entries) {
    if (!curve.visible) continue;
    for (const [xs,ys] of [[fit.x,fit.y],[fit.fitX,fit.fitY]]) {
      const step = Math.max(1,Math.ceil(xs.length / 256));
      let prev: Sample | undefined;
      for (let i=0;i<xs.length;i+=step) {
        const x=xs[i], y=ys[i];
        if (!Number.isFinite(x+y)) {prev=undefined; continue;}
        const r=polarRadius(y,c) * Math.min(main.width,main.height) * 0.42 / (vp.rMax || 1);
        const pt = c.coordMode === 'polar'
          ? {x:main.left+main.width/2+Math.cos(x)*r,y:main.top+main.height/2+6-Math.sin(x)*r,pad:4,weight:1}
          : {x:sx(x),y:sy(y,curve.yAxis==='right'),pad:4,weight:1};
        if (prev && curve.fitType !== 'scatter') {
          const n=Math.min(24,Math.ceil(Math.hypot(pt.x-prev.x,pt.y-prev.y)/16));
          for (let k=1;k<n;k++) points.push({...pt,x:prev.x+(pt.x-prev.x)*k/n,y:prev.y+(pt.y-prev.y)*k/n});
        }
        points.push(pt);
        prev=pt;
      }
    }
  }
  for (const a of c.annotations ?? []) {
    if (!a.label || c.coordMode==='polar') continue;
    points.push({x:a.x==null ? main.left+20 : sx(a.x), y:a.y==null ? main.top+16 : sy(a.y,a.yAxis==='right'),
      pad:Math.min(120,12+a.label.length*6),weight:500});
  }
  return points.filter(p=>p.x>=main.left && p.x<=main.right && p.y>=main.top && p.y<=main.bottom);
}

function hits(box:Box, samples:Sample[]) {
  if (!box.h) return 0;
  return samples.reduce((n,p)=> n + (p.x+p.pad>=box.x && p.x-p.pad<=box.x+box.w &&
    p.y+p.pad>=box.y && p.y-p.pad<=box.y+box.h ? p.weight : 0),0);
}
function overlaps(a:Box,b:Box) {
  return a.h>0 && b.h>0 && a.x<b.x+b.w+6 && b.x<a.x+a.w+6 && a.y<b.y+b.h+6 && b.y<a.y+a.h+6;
}

export function plotPlan(width:number,height:number,entries:ComputedEntry[],config:PlotConfig,vp:Viewport) {
  const polar=config.coordMode==='polar';
  const layout=computeLayoutMetrics(width,height,config.showResiduals,polar,config.fontScale,
    !polar && hasRightYAxis(entries),Boolean(config.title.trim()));
  const {main,residual,fonts}=layout;
  const formulas=entries.flatMap(formulaRows);
  const legend=entries.filter(e=>config.showLegend && e.curve.visible && (e.fit.x.length || e.fit.fitX.length>1));
  const formulaStep=Math.round(fonts.formula*1.65);
  const legendStep=Math.round(fonts.legend*1.6);
  const fw=formulas.reduce((w,f)=>Math.max(w,estimateMathSvgWidth(f.nodes,fonts.formula)+f.indent*fonts.formula),0)+30;
  const lw=legend.reduce((w,e)=>Math.max(w,estimateMathSvgWidth(parseMixedLatex(e.curve.name),fonts.legend)),0)+66;
  const fh=formulas.length ? formulaStep*formulas.length+14 : 0;
  const lh=legend.length ? legendStep*legend.length+14 : 0;
  const corners=['top-left','top-right','bottom-left','bottom-right'];
  const corner=(pos:string,w:number,h:number):Box=>({
    x:pos.endsWith('left') ? main.left+12 : main.right-w-12,
    y:pos.startsWith('bottom') ? main.bottom-h-12 : main.top+12,w,h
  });
  const pref=config.legendPos ?? 'top-right';
  const opposite=pref.endsWith('right') ? 'top-left' : 'top-right';
  const samples=fh || lh ? obstacles(entries,config,vp,main) : [];
  const candidates = (first:string, w:number, h:number) =>
    [...new Set([first, ...corners])].map(pos => {
      const box = corner(pos, w, h);
      return { box, score: hits(box, samples) };
    });
  const legendOptions = candidates(pref, lw, lh);
  const formulaOptions = candidates(opposite, fw, fh);
  let l = legendOptions[0].box, f = formulaOptions[0].box;
  let best = Infinity;
  for (const a of legendOptions) {
    for (const b of formulaOptions) {
      const cost = a.score + b.score + (overlaps(a.box, b.box) ? 1e6 : 0);
      if (cost < best) {
        best = cost;
        l = a.box;
        f = b.box;
      }
    }
  }
  const rail=Math.max(lh ? lw : 0,fh ? fw : 0)+26;
  const outside=best>0 && fh+lh+12<=main.height && main.width-rail>=Math.max(200,main.width*0.5);
  if (outside) {
    for (const rect of [main,residual]) if (rect) {rect.width-=rail;rect.right-=rail;}
    l={...l,x:width-rail+10,y:main.top};
    f={...f,x:l.x,y:l.y+lh+(lh?12:0)};
  }
  const clipped=[l,f].some(b=>b.h && (b.x<0 || b.x+b.w>width || b.y<0 || b.y+b.h>height));
  return {...layout, formulas,legend,formulaBox:f,legendBox:l,formulaStep,legendStep,
    axisWidth:width-(outside?rail:0),
    quality:{outside,legendOverlap:!outside && hits(l,samples)>0,formulaOverlap:!outside && hits(f,samples)>0,
      boxesOverlap:overlaps(l,f),boxClipped:clipped}};
}
