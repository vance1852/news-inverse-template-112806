// 出补丁计划:核稿员选定修改路线后,按接收端能力出补丁。
// - partial:只发局部 span 补丁;group:整组替换。
// - 补丁的 base 必须与接收端真实持有的版本一致,过期不发。
// - 会影响其它已签发字幕的修改,未经核准(approve)一律挂起,
//   但挂起/受阻的疑点不影响其它独立批准项继续发送。
import {compileProgram} from './compile.mjs';
import {reverseEdit, overridesFor} from './reverse.mjs';
import {graphemeSpans} from './text.mjs';

// 前后缀 diff,并对齐到字素边界(不拆代理对/组合字符)。
export function diffSpan(a, b) {
  let p = 0;
  const min = Math.min(a.length, b.length);
  while (p < min && a[p] === b[p]) p++;
  let s = 0;
  while (s < min - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  let aEnd = a.length - s;
  let bEnd = b.length - s;
  const snapDown = (spans, off) => {
    const g = spans.find(x => off > x.start && off < x.end);
    return g ? g.start : off;
  };
  const snapUp = (spans, off) => {
    const g = spans.find(x => off > x.start && off < x.end);
    return g ? g.end : off;
  };
  const ga = graphemeSpans(a);
  const gb = graphemeSpans(b);
  p = Math.min(snapDown(ga, p), snapDown(gb, p));
  aEnd = snapUp(ga, aEnd);
  bEnd = snapUp(gb, bEnd);
  return {span: [p, aEnd], text: b.slice(p, bEnd)};
}

// edits:场景里的标改列表;opts.choices:{itemId 或序号: candidateId};
// opts.approve:[itemId 或序号],用于核准会影响其它字幕的共享修改。
export function buildPlan(session, edits, opts = {}) {
  const choices = opts.choices ?? {};
  const approve = new Set(opts.approve ?? []);
  const targets = session.data.targets ?? {};
  const pick = (map, id, i) => map[id] ?? map[i];

  const items = edits.map((edit, i) => {
    const id = `item-${i}`;
    const r = reverseEdit(session, edit);
    if (r.status === 'blocked') return {id, edit, status: 'blocked', reasons: r.reasons};

    let candidate = null;
    const chosen = pick(choices, id, i);
    if (chosen) {
      candidate = r.candidates.find(c => c.id === chosen);
      if (!candidate) return {id, edit, status: 'blocked', reasons: [`指定的修改路线 ${chosen} 不存在`]};
      if (candidate.coverage !== 'full') {
        return {id, edit, status: 'blocked', candidate,
          reasons: [`路线 ${chosen} 只覆盖标改区间的一部分,无法复现整段替换,不能唯一撤回`]};
      }
    } else {
      const full = r.candidates.filter(c => c.coverage === 'full');
      if (full.length === 1) candidate = full[0];
      else if (full.length === 0) {
        return {id, edit, status: 'needs-choice', candidates: r.candidates,
          reasons: ['区间由多个来源拼合,无法唯一撤回,需人工指定修改路线']};
      } else {
        return {id, edit, status: 'needs-choice', candidates: r.candidates,
          reasons: ['存在多条修改路线,需人工选择']};
      }
    }

    const approved = approve.has(id) || approve.has(i);
    if (!candidate.keepsOthers && !approved) {
      const others = candidate.impact.filter(a => !(a.view === edit.view && a.instance === r.output.instance));
      return {id, edit, status: 'held', candidate, impact: candidate.impact,
        reasons: [`会一并改动其它已签发字幕(${others.map(a => `${a.view}/${a.id ?? a.instance}`).join('、')}),未经核准不同时改动每个调用`]};
    }

    const capability = targets[edit.view];
    const shown = r.shown;
    const next = compileProgram(session.source, session.data, {overrides: overridesFor(candidate.target, candidate.newValue)});
    const out = next.outputs.find(o => o.view === edit.view && o.instance === r.output.instance);
    if (!out) return {id, edit, status: 'blocked', reasons: ['修改后该视图不再有输出']};
    if (r.alignment.kind === 'lcs' || r.alignment.missing.length) {
      return {id, edit, status: 'blocked', reasons: ['生成与屏幕实际内容不一致,需先核对模板再出补丁']};
    }
    // 端上图层原样保留,只替换生成部分。
    const prefix = shown.text.slice(0, r.alignment.offset);
    const suffix = shown.text.slice(r.alignment.offset + r.output.text.length);
    const newShown = prefix + out.text + suffix;
    if (newShown === shown.text) return {id, edit, status: 'noop', reasons: ['修改后画面不变']};

    let patch;
    if (capability === 'partial') {
      const d = diffSpan(shown.text, newShown);
      patch = {type: 'span', view: edit.view, base: shown.rev, rev: shown.rev + 1, span: d.span, text: d.text};
    } else if (capability === 'group') {
      patch = {type: 'group', view: edit.view, base: shown.rev, rev: shown.rev + 1, text: newShown};
    } else {
      return {id, edit, status: 'blocked', reasons: [`接收端 ${edit.view} 没有可用的修改路线(能力:${capability ?? '未知'})`]};
    }
    return {id, edit, status: 'ready', candidate, impact: candidate.impact, keepsOthers: candidate.keepsOthers, patch};
  });

  // 同一视图一批只发一条,避免基线相互踩踏;其余挂起等下一批。
  const seen = new Set();
  for (const item of items) {
    if (item.status !== 'ready') continue;
    if (seen.has(item.edit.view)) {
      item.status = 'held';
      item.reasons = ['同一视图的多条修改需分批发送'];
    } else {
      seen.add(item.edit.view);
    }
  }
  return {items, sendable: items.filter(x => x.status === 'ready')};
}

// 计划里实际要发的条目,带上更正内容,供回执审计比对。
export function sentItemsOf(plan) {
  return plan.sendable.map(item => ({
    id: item.id,
    view: item.edit.view,
    rev: item.patch.rev,
    mustContain: item.candidate.newValue,
  }));
}
