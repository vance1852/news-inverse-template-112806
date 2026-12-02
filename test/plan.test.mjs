import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSession} from '../src/reverse.mjs';
import {buildPlan, sentItemsOf, diffSpan} from '../src/plan.mjs';

const bundle = {
  source: await readFile('fixtures/program.txt'),
  data: JSON.parse(await readFile('fixtures/scenario.json', 'utf8')),
};
const session = createSession(bundle);

test('按接收端能力出补丁:studio 局部补丁,phone 整组替换', () => {
  const plan = buildPlan(session, bundle.data.edits);
  assert.equal(plan.items.length, 2);
  const [a, b] = plan.items;
  assert.equal(a.status, 'ready');
  assert.equal(a.patch.type, 'span');
  assert.equal(a.patch.base, 1);
  assert.equal(a.patch.rev, 2);
  // 最小补丁:旧新文本只有"东→南"不同。
  assert.deepEqual(a.patch.span, [6, 7]);
  assert.equal(a.patch.text, '南');
  assert.equal(b.status, 'ready');
  assert.deepEqual(b.patch, {type: 'group', view: 'phone', base: 1, rev: 2, text: '“东门”北门'});
});

test('共享常量的修改未经核准就挂起,且指明受影响的独立栏目', () => {
  const edits = [{view: 'studio', span: [3, 5], text: '西门', base: 1}];
  const plan = buildPlan(session, edits);
  assert.equal(plan.items[0].status, 'held');
  assert.match(plan.items[0].reasons[0], /phone\/w1/);
  assert.equal(plan.sendable.length, 0);
  // 核准后才可发。
  const approved = buildPlan(session, edits, {approve: ['item-0']});
  assert.equal(approved.items[0].status, 'ready');
  assert.equal(approved.sendable.length, 1);
});

test('疑点项受阻不影响其它独立批准项', () => {
  const edits = [
    {view: 'studio', span: [0, 4], text: 'x', base: 1}, // 跨图层,受阻
    bundle.data.edits[1],                                // phone 独立项
  ];
  const plan = buildPlan(session, edits);
  assert.equal(plan.items[0].status, 'blocked');
  assert.equal(plan.items[1].status, 'ready');
  assert.deepEqual(sentItemsOf(plan), [{id: 'item-1', view: 'phone', rev: 2, mustContain: '北门'}]);
});

test('拼合区间需要人工指定路线', () => {
  const edits = [{view: 'phone', span: [1, 6], text: '快讯', base: 1}];
  const plan = buildPlan(session, edits);
  assert.equal(plan.items[0].status, 'needs-choice');
  assert.match(plan.items[0].reasons[0], /拼合/);
  // 指定一条部分覆盖的路线也不行:它无法复现整个替换。
  const chosen = buildPlan(session, edits, {choices: {'item-0': 'data:instances.Web.place'}});
  assert.equal(chosen.items[0].status, 'blocked');
});

test('同一视图的多条修改需分批', () => {
  const edits = [
    {view: 'studio', span: [6, 8], text: '南门', base: 1},
    {view: 'studio', span: [3, 5], text: '西门', base: 1},
  ];
  const plan = buildPlan(session, edits, {approve: ['item-1']});
  const statuses = plan.items.map(i => i.status).sort();
  assert.deepEqual(statuses, ['held', 'ready']);
});

test('diffSpan 不拆代理对', () => {
  const a = 'A📰B';
  const b = 'A📱B'; // 高代理相同、低代理不同
  const d = diffSpan(a, b);
  assert.deepEqual(d.span, [1, 3]);
  assert.equal(d.text, '📱');
  assert.equal(a.slice(0, d.span[0]) + d.text + a.slice(d.span[1]), b);
});
