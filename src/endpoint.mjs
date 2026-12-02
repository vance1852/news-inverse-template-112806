// 合成接收端与回执审计。
// 接收端严格校验基线:补丁的 base 不等于本端当前版本就拒收,
// 过时的补丁不会静默套到已显示的别处。
import {checkSpan} from './text.mjs';

export function seedEndpoints(positions, targets = {}) {
  const endpoints = new Map();
  for (const pos of positions ?? []) {
    endpoints.set(pos.view, {
      view: pos.view,
      capability: targets[pos.view] ?? null,
      rev: pos.rev,
      text: pos.text,
      log: [],
    });
  }
  return endpoints;
}

function record(ep, patch, status) {
  const receipt = {view: ep.view, rev: patch.rev, status};
  ep.log.push({patch, receipt});
  return receipt;
}

export function sendPatch(ep, patch) {
  if (!ep) return {view: patch.view, rev: patch.rev, status: 'rejected-no-endpoint'};
  if (patch.rev !== patch.base + 1) return record(ep, patch, 'rejected-rev');
  if (patch.base !== ep.rev) return record(ep, patch, 'rejected-stale');
  if (patch.type === 'span') {
    const [s, e] = patch.span;
    const bad = checkSpan(ep.text, s, e);
    if (bad) return record(ep, patch, 'rejected-span');
    ep.text = ep.text.slice(0, s) + patch.text + ep.text.slice(e);
  } else if (patch.type === 'group') {
    if (typeof patch.text !== 'string') return record(ep, patch, 'rejected-span');
    ep.text = patch.text;
  } else {
    return record(ep, patch, 'rejected-type');
  }
  ep.rev = patch.rev;
  return record(ep, patch, 'shown');
}

// 对照回执与已签发版本,查出真正生效的更正。
// sentItems:[{id, view, rev, mustContain}];receipts:[[view, rev, status], ...]。
export function audit(sentItems, receipts, issuedVersions = []) {
  const norm = (receipts ?? []).map(r => Array.isArray(r) ? {view: r[0], rev: r[1], status: r[2]} : r);
  const recordOf = (view, rev) => issuedVersions.find(v => v.view === view && v.rev === rev);
  return sentItems.map(item => {
    const base = {id: item.id, view: item.view, rev: item.rev};
    const mine = norm.filter(r => r.view === item.view && r.rev === item.rev);
    const shownMine = mine.find(r => r.status === 'shown');
    if (shownMine) {
      const v = recordOf(item.view, item.rev);
      if (v && item.mustContain && !v.shownText.includes(item.mustContain)) {
        return {...base, verdict: 'not-effective', detail: `第 ${item.rev} 版已上屏,但签发内容不含更正 ${JSON.stringify(item.mustContain)}`};
      }
      return {...base, verdict: 'effective', detail: `第 ${item.rev} 版已实际上屏`};
    }
    const later = norm
      .filter(r => r.view === item.view && r.rev > item.rev && r.status === 'shown')
      .sort((a, b) => a.rev - b.rev)[0];
    if (later) {
      const v = recordOf(item.view, later.rev);
      const kept = v && item.mustContain ? v.shownText.includes(item.mustContain) : false;
      return {...base, verdict: kept ? 'effective-later' : 'superseded',
        detail: kept
          ? `第 ${item.rev} 版未上屏,更正已并入第 ${later.rev} 版`
          : `第 ${item.rev} 版未上屏,第 ${later.rev} 版已上屏且不含更正,更正未生效`};
    }
    const rejected = mine.find(r => typeof r.status === 'string' && r.status.startsWith('rejected'));
    if (rejected) return {...base, verdict: 'rejected', detail: `被接收端拒收:${rejected.status}`};
    if (mine.some(r => r.status === 'queued')) return {...base, verdict: 'pending', detail: '已排队,尚未上屏'};
    return {...base, verdict: 'unknown', detail: '没有回执'};
  });
}
