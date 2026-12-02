#!/usr/bin/env node
// 现场字幕模板的编译、逆向改稿与回执核对工具。
// 用法:node newsroom.mjs <命令> [目录]
//   compile [dir]                  编译模板,列出诊断与各输出来源
//   explain <view> <start> <end> [dir]  查看屏端区间连回的源声明和实参
//   reverse [dir]                  对场景里的标改做逆向归因
//   plan [dir] [--approve=item-0,item-1]  出补丁计划(共享修改需核准)
//   send [dir]                     在合成接收端上演练发送,打印回执
//   audit [dir]                    对照实际回执,查出真正生效的更正
import {readBundle} from './bundle.mjs';
import {createSession, reverseEdit, explainSpan} from './src/reverse.mjs';
import {buildPlan, sentItemsOf} from './src/plan.mjs';
import {seedEndpoints, sendPatch, audit} from './src/endpoint.mjs';
import {utf16ToColumn} from './src/text.mjs';

function where(source, span) {
  if (!span) return '';
  const before = source.slice(0, span.start);
  const line = before.split('\n').length;
  const col = before.length - before.lastIndexOf('\n');
  return `第${line}行第${col}列`;
}

function describeRef(ref, source) {
  const at = where(source, ref.span);
  switch (ref.kind) {
    case 'const': return `常量 ${ref.name}(${at})`;
    case 'data': return `实参 ${ref.path.join('.')}`;
    case 'phrase': return `公共短语 ${ref.name}(${at})`;
    case 'literal': return `字面量(${at})`;
    case 'builtin': return `内置 ${ref.name} 的格式引号`;
    case 'condition': return `条件分支(${at})`;
    case 'layer': return '端上图层';
    default: return ref.kind;
  }
}

function printDiagnostics(session) {
  for (const d of session.compiled.diagnostics) {
    console.log(`  ✗ ${d.message} @${where(session.source, d.span)}`);
    for (const n of d.notes ?? []) console.log(`      ${n.message} @${where(session.source, n.span)}`);
  }
  if (!session.compiled.diagnostics.length) console.log('  (无诊断)');
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = rest.filter(a => !a.startsWith('--'));
  const flags = Object.fromEntries(rest.filter(a => a.startsWith('--')).map(a => a.slice(2).split('=')));
  const dir = command === 'explain' ? (args[3] ?? 'fixtures') : (args[0] ?? 'fixtures');
  const bundle = await readBundle(dir);
  const session = createSession(bundle);

  if (command === 'compile') {
    console.log('诊断:');
    printDiagnostics(session);
    console.log('输出:');
    for (const o of session.compiled.outputs) {
      console.log(`  [${o.view}] 栏目 ${o.id ?? o.instance} → ${JSON.stringify(o.text)}`);
      for (const p of o.parts) {
        const refs = p.prov.map(r => describeRef(r, session.source)).join(';');
        console.log(`      [${p.start}, ${p.end}) ${JSON.stringify(o.text.slice(p.start, p.end))} ← ${refs}`);
      }
    }
    for (const s of session.compiled.skipped) {
      console.log(`  [${s.view}] 跳过:${s.reason} @${where(session.source, s.span)}`);
    }
    return;
  }

  if (command === 'explain') {
    const [view, start, end] = [args[0], Number(args[1]), Number(args[2])];
    const ctx = explainSpan(session, view, start, end);
    if (!ctx) { console.log('没有对应的实际字幕或生成输出'); return; }
    console.log(`屏端 ${view} 第${ctx.shown.rev}版:${JSON.stringify(ctx.shown.text)}`);
    console.log(`区间 [${start}, ${end}) = ${JSON.stringify(ctx.shown.text.slice(start, end))}(屏端列 ${utf16ToColumn(ctx.shown.text, start)}–${utf16ToColumn(ctx.shown.text, end)})`);
    for (const p of ctx.covered) {
      const refs = p.prov.map(r => describeRef(r, session.source)).join(';');
      console.log(`  [${p.start}, ${p.end}) ${JSON.stringify(ctx.shown.text.slice(p.start, p.end))} ← ${refs}`);
    }
    return;
  }

  if (command === 'reverse') {
    for (const edit of session.data.edits ?? []) {
      const r = reverseEdit(session, edit);
      console.log(`标改 ${edit.view} [${edit.span}) → ${JSON.stringify(edit.text)}(基线第${edit.base}版)`);
      if (r.status === 'blocked') { console.log(`  受阻:${r.reasons.join(';')}`); continue; }
      for (const c of r.candidates) {
        const tag = [c.coverage === 'full' ? '完整覆盖' : '部分覆盖', c.unique ? '唯一归因' : '非唯一', c.keepsOthers ? '不影响其它输出' : '会影响其它输出'].join(',');
        console.log(`  路线 ${c.id}:${tag}`);
        console.log(`      ${JSON.stringify(c.currentValue)} → ${JSON.stringify(c.newValue)}`);
        for (const a of c.impact) console.log(`      影响 ${a.view}/${a.id ?? a.instance}:${JSON.stringify(a.from)} → ${JSON.stringify(a.to)}`);
      }
    }
    return;
  }

  if (command === 'plan' || command === 'send' || command === 'audit') {
    const approve = flags.approve ? flags.approve.split(',').filter(Boolean) : [];
    const plan = buildPlan(session, session.data.edits ?? [], {approve});
    for (const item of plan.items) {
      console.log(`${item.id} [${item.status}] ${item.edit.view} [${item.edit.span}) → ${JSON.stringify(item.edit.text)}`);
      for (const reason of item.reasons ?? []) console.log(`    ${reason}`);
      if (item.impact) for (const a of item.impact) console.log(`    影响 ${a.view}/${a.id ?? a.instance}:${JSON.stringify(a.from)} → ${JSON.stringify(a.to)}`);
      if (item.patch) console.log(`    补丁 ${JSON.stringify(item.patch)}`);
    }
    if (command === 'plan') return;

    if (command === 'send') {
      const endpoints = seedEndpoints(session.data.positions, session.data.targets);
      for (const item of plan.sendable) {
        const receipt = sendPatch(endpoints.get(item.edit.view), item.patch);
        console.log(`回执 ${receipt.view} 第${receipt.rev}版 ${receipt.status}`);
      }
      for (const ep of endpoints.values()) console.log(`  ${ep.view} 现持第${ep.rev}版:${JSON.stringify(ep.text)}`);
      return;
    }

    // audit:对照场景记录的实际回执与签发版本。
    const results = audit(sentItemsOf(plan), session.data.receipts, session.data.issuedVersions);
    for (const r of results) console.log(`${r.id} ${r.view} 第${r.rev}版 → ${r.verdict}:${r.detail}`);
    return;
  }

  console.log('命令:compile | explain <view> <start> <end> | reverse | plan | send | audit');
}

main().catch(e => { console.error(e.message); process.exitCode = 1; });
