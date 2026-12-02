// 逆向改稿:把核稿人在屏端实际字幕上的标改,连回可能的源声明和实参。
// 若一处文字由多个输入拼合,列出每条候选修改路线,并标明:
// - keepsOthers:只动这一处输出、其它已签发字幕保持不变;
// - unique:该区间是否只有一条干净的归因(拼合区间无法唯一撤回)。
import {compileProgram} from './compile.mjs';
import {alignShown, shownParts} from './align.mjs';
import {checkSpan} from './text.mjs';

export function createSession(bundle) {
  const source = bundle.source.toString('utf8');
  const data = bundle.data;
  const compiled = compileProgram(source, data);
  return {source, data, compiled};
}

// 视图当前实际显示的字幕(positions 里 rev 最大的一条)。
export function shownOf(session, view) {
  const list = (session.data.positions ?? []).filter(p => p.view === view);
  if (!list.length) return null;
  return list.reduce((a, b) => (b.rev > a.rev ? b : a));
}

export function outputOf(session, view) {
  return session.compiled.outputs.filter(o => o.view === view);
}

// 顺向+逆向:给出屏端区间,返回覆盖它的来源分段。
export function explainSpan(session, view, start, end) {
  const shown = shownOf(session, view);
  const outputs = outputOf(session, view);
  if (!shown || !outputs.length) return null;
  const output = outputs[0];
  const alignment = alignShown(output.text, shown.text);
  const parts = shownParts(output, alignment);
  const covered = parts.filter(p => p.start < end && p.end > start);
  return {shown, output, alignment, covered};
}

function targetOf(ref) {
  switch (ref.kind) {
    case 'const': return {kind: 'const', name: ref.name};
    case 'data': return {kind: 'data', path: ref.path};
    case 'phrase': return {kind: 'phrase', name: ref.name};
    case 'literal': return {kind: 'literal', span: ref.span};
    default: return null; // builtin / condition / layer 不可直接改
  }
}

export function targetId(target) {
  switch (target.kind) {
    case 'const': return `const:${target.name}`;
    case 'phrase': return `phrase:${target.name}`;
    case 'data': return `data:${target.path.join('.')}`;
    case 'literal': return `literal:${target.span.start}:${target.span.end}`;
    default: return 'unknown';
  }
}

export function overridesFor(target, newText) {
  switch (target.kind) {
    case 'const': return {consts: {[target.name]: newText}};
    case 'phrase': return {phrases: {[target.name]: newText}};
    case 'data': return {data: {[target.path.join('.')]: newText}};
    case 'literal': return {literals: {[`${target.span.start}:${target.span.end}`]: newText}};
    default: return {};
  }
}

function getPath(obj, path) {
  return path.reduce((o, k) => o?.[k], obj);
}

function findLiteral(ast, span) {
  let found = null;
  const walk = node => {
    if (!node || typeof node !== 'object' || found) return;
    if (node.type === 'str' && node.span.start === span.start && node.span.end === span.end) { found = node.value; return; }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(ast);
  return found;
}

function currentValueOf(session, target) {
  switch (target.kind) {
    case 'const': return session.compiled.consts[target.name];
    case 'phrase': return session.compiled.phrases[target.name];
    case 'data': return getPath(session.data, target.path);
    case 'literal': return findLiteral(session.compiled.ast, target.span);
    default: return undefined;
  }
}

// 用覆盖值重编译,比较每个输出,得到该修改的影响面(哪些视图/栏目会变)。
export function impactOf(session, target, newText) {
  const next = compileProgram(session.source, session.data, {overrides: overridesFor(target, newText)});
  const base = session.compiled.outputs;
  const affected = [];
  const len = Math.max(base.length, next.outputs.length);
  for (let i = 0; i < len; i++) {
    const a = base[i];
    const b = next.outputs[i];
    if (!a || !b) {
      const o = a ?? b;
      affected.push({view: o.view, instance: o.instance, id: o.id, from: a?.text ?? null, to: b?.text ?? null});
    } else if (a.text !== b.text) {
      affected.push({view: a.view, instance: a.instance, id: a.id, from: a.text, to: b.text});
    }
  }
  return affected;
}

function coversAll(spans, start, end) {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let cursor = start;
  for (const [s, e] of sorted) {
    if (s > cursor) return false;
    if (e > cursor) cursor = e;
    if (cursor >= end) return true;
  }
  return cursor >= end;
}

// 逆向一条屏端标改。edit = {view, span: [start, end), text, base}。
export function reverseEdit(session, edit) {
  const {view, span: [start, end], base} = edit;
  const shown = shownOf(session, view);
  if (!shown) return {edit, status: 'blocked', reasons: [`视图 ${view} 没有实际字幕`]};
  if (base !== shown.rev) {
    return {edit, status: 'blocked', reasons: [`基线过期:标改针对第 ${base} 版,屏幕实际是第 ${shown.rev} 版`]};
  }
  const bad = checkSpan(shown.text, start, end);
  if (bad) return {edit, status: 'blocked', reasons: [`区间无效:${bad}`]};
  const ctx = explainSpan(session, view, start, end);
  if (!ctx) return {edit, status: 'blocked', reasons: ['没有对应的生成输出']};
  const {covered, output, alignment} = ctx;
  if (!covered.length) return {edit, status: 'blocked', reasons: ['疑点未覆盖实际字幕']};
  const hasLayer = covered.some(p => p.prov.some(r => r.kind === 'layer'));
  const hasGenerated = covered.some(p => !p.prov.some(r => r.kind === 'layer'));
  if (hasLayer && hasGenerated) {
    return {edit, status: 'blocked', reasons: ['区间横跨图层边界,不能拆成对生成文字的修改']};
  }
  if (hasLayer) {
    return {edit, status: 'blocked', reasons: ['区间只覆盖端上图层,不在模板生成范围内']};
  }

  const byTarget = new Map();
  for (const p of covered) {
    for (const ref of p.prov) {
      const target = targetOf(ref);
      if (!target) continue;
      const id = targetId(target);
      if (!byTarget.has(id)) byTarget.set(id, {target, spans: []});
      byTarget.get(id).spans.push([Math.max(p.start, start), Math.min(p.end, end)]);
    }
  }
  const candidates = [];
  for (const {target, spans} of byTarget.values()) {
    const coverage = coversAll(spans, start, end) ? 'full' : 'partial';
    const impact = impactOf(session, target, edit.text);
    candidates.push({
      id: targetId(target),
      target,
      currentValue: currentValueOf(session, target),
      newValue: edit.text,
      coverage,
      impact,
      keepsOthers: impact.every(a => a.view === view && a.instance === output.instance),
      unique: false,
    });
  }
  const full = candidates.filter(c => c.coverage === 'full');
  for (const c of full) c.unique = full.length === 1;
  return {
    edit, status: 'ok',
    spanKind: full.length ? 'generated' : 'stitched',
    candidates, shown, output, alignment,
  };
}
