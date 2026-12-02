import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSession, reverseEdit, explainSpan} from '../src/reverse.mjs';

const bundle = {
  source: await readFile('fixtures/program.txt'),
  data: JSON.parse(await readFile('fixtures/scenario.json', 'utf8')),
};
const session = createSession(bundle);
const [studioEdit, phoneEdit] = bundle.data.edits;

test('屏端标改连回实参:同字不同源,改的是实例字段而不是公共词条', () => {
  const r = reverseEdit(session, studioEdit);
  assert.equal(r.status, 'ok');
  assert.equal(r.candidates.length, 1);
  const c = r.candidates[0];
  assert.equal(c.id, 'data:instances.Field.place');
  assert.equal(c.coverage, 'full');
  assert.equal(c.unique, true);
  assert.equal(c.keepsOthers, true);
  assert.deepEqual(c.impact.map(a => `${a.view}/${a.id}`), ['studio/f1']);

  const p = reverseEdit(session, phoneEdit);
  assert.equal(p.candidates[0].id, 'data:instances.Web.place');
  assert.equal(p.candidates[0].keepsOthers, true);
});

test('选中引号里的地名:候选是公共常量,影响面覆盖另一路已签发字幕', () => {
  // studio 屏端 [3,5) 是 quote(place) 里的"东门"(图层 📰 占 [0,2))。
  const r = reverseEdit(session, {view: 'studio', span: [3, 5], text: '西门', base: 1});
  assert.equal(r.status, 'ok');
  const c = r.candidates.find(x => x.id === 'const:place');
  assert.equal(c.coverage, 'full');
  assert.equal(c.keepsOthers, false); // 无法只改这一处:另一路字幕也用这个常量
  assert.deepEqual(c.impact.map(a => `${a.view}/${a.id}`).sort(), ['phone/w1', 'studio/f1']);
});

test('拼合区间无法唯一撤回', () => {
  // phone [1,6) 同时覆盖常量、格式引号和实参三段来源。
  const r = reverseEdit(session, {view: 'phone', span: [1, 6], text: '快讯', base: 1});
  assert.equal(r.status, 'ok');
  assert.equal(r.spanKind, 'stitched');
  assert.equal(r.candidates.every(c => c.coverage === 'partial'), true);
  assert.equal(r.candidates.some(c => c.unique), false);
});

test('基线必须与屏幕实际版本一致', () => {
  const r = reverseEdit(session, {view: 'studio', span: [6, 8], text: '南门', base: 0});
  assert.equal(r.status, 'blocked');
  assert.match(r.reasons[0], /基线过期/);
});

test('跨图层与拆字符的标改被拦下', () => {
  // [0,4) 横跨台标图层与生成文字。
  const cross = reverseEdit(session, {view: 'studio', span: [0, 4], text: 'x', base: 1});
  assert.equal(cross.status, 'blocked');
  assert.match(cross.reasons[0], /横跨图层/);
  // [1,3) 把 📰 代理对拆开。
  const split = reverseEdit(session, {view: 'studio', span: [1, 3], text: 'x', base: 1});
  assert.equal(split.status, 'blocked');
  assert.match(split.reasons[0], /拆分/);
  // 只覆盖图层的区间不在模板生成范围内。
  const layerOnly = reverseEdit(session, {view: 'studio', span: [0, 2], text: 'x', base: 1});
  assert.equal(layerOnly.status, 'blocked');
  assert.match(layerOnly.reasons[0], /图层/);
});

test('explainSpan:顺向解释屏端每个位置的信号来源', () => {
  const ctx = explainSpan(session, 'studio', 0, 8);
  const layer = ctx.covered.find(p => p.prov[0].kind === 'layer');
  assert.deepEqual([layer.start, layer.end], [0, 2]); // 台标是端上图层
  const constPart = ctx.covered.find(p => p.prov[0].kind === 'const');
  assert.deepEqual([constPart.start, constPart.end], [3, 5]);
  const dataPart = ctx.covered.find(p => p.prov[0].kind === 'data');
  assert.deepEqual([dataPart.start, dataPart.end], [6, 8]);
});
