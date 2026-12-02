// 生成文本与实际屏端文本的对齐。
// 接收端可能在模板输出之外叠加自己的图层(如台标 emoji 前缀),
// 对齐后:生成部分的来源区间平移到屏端坐标,多出来的屏端区间标为 layer。
// 跨图层(层与生成文字交界)的修改不允许被拆成对生成文字的错误修改。
import {graphemeSpans} from './text.mjs';

function clusters(text) {
  return graphemeSpans(text).map(g => ({start: g.start, end: g.end, text: text.slice(g.start, g.end)}));
}

function mergeAdjacent(spans) {
  const out = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && last.end === s.start) last.end = s.end;
    else out.push({start: s.start, end: s.end});
  }
  return out;
}

// 返回 {kind, offset, segments, layers, missing}
// exact/offset:生成文本原样出现在屏端 offset 处;layers 是端上叠加的区间。
// lcs:生成与屏端有实质差异,segments 是仍能对应上的区段,missing 是生成侧对不上的区间。
export function alignShown(generated, shown) {
  if (generated === shown) return {kind: 'exact', offset: 0, segments: [], layers: [], missing: []};
  if (generated.length > 0 && shown.includes(generated)) {
    const offset = shown.indexOf(generated);
    const layers = [];
    if (offset > 0) layers.push({start: 0, end: offset});
    const tail = offset + generated.length;
    if (tail < shown.length) layers.push({start: tail, end: shown.length});
    return {kind: 'offset', offset, segments: [], layers, missing: []};
  }
  const g = clusters(generated);
  const s = clusters(shown);
  const m = g.length;
  const n = s.length;
  const dp = Array.from({length: m + 1}, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = g[i].text === s[j].text ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const segments = [];
  const layers = [];
  const missing = [];
  let i = 0;
  let j = 0;
  let seg = null;
  const flush = () => { if (seg) { segments.push(seg); seg = null; } };
  while (i < m && j < n) {
    if (g[i].text === s[j].text) {
      if (!seg) seg = {genStart: g[i].start, shownStart: s[j].start, genEnd: g[i].end, shownEnd: s[j].end};
      else { seg.genEnd = g[i].end; seg.shownEnd = s[j].end; }
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      flush();
      missing.push({start: g[i].start, end: g[i].end});
      i++;
    } else {
      flush();
      layers.push({start: s[j].start, end: s[j].end});
      j++;
    }
  }
  flush();
  while (i < m) { missing.push({start: g[i].start, end: g[i].end}); i++; }
  while (j < n) { layers.push({start: s[j].start, end: s[j].end}); j++; }
  return {kind: 'lcs', offset: null, segments, layers: mergeAdjacent(layers), missing: mergeAdjacent(missing)};
}

// 把生成侧的来源区间平移到屏端坐标;对不上屏端的段被丢弃(由 missing 另行报告)。
export function shiftParts(parts, alignment) {
  if (alignment.kind !== 'lcs') {
    const off = alignment.offset;
    return parts.map(p => ({start: p.start + off, end: p.end + off, prov: p.prov}));
  }
  const out = [];
  for (const p of parts) {
    const seg = alignment.segments.find(sgm => p.start >= sgm.genStart && p.end <= sgm.genEnd);
    if (!seg) continue;
    const delta = seg.shownStart - seg.genStart;
    out.push({start: p.start + delta, end: p.end + delta, prov: p.prov});
  }
  return out;
}

// 屏端坐标下的完整分段:生成来源段 + 图层段,按位置排序。
export function shownParts(output, alignment) {
  const layers = alignment.layers.map(l => ({start: l.start, end: l.end, prov: [{kind: 'layer'}]}));
  return [...shiftParts(output.parts, alignment), ...layers].sort((a, b) => a.start - b.start);
}
