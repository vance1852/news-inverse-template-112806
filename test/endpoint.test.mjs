import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSession} from '../src/reverse.mjs';
import {buildPlan, sentItemsOf} from '../src/plan.mjs';
import {seedEndpoints, sendPatch, audit} from '../src/endpoint.mjs';

const bundle = {
  source: await readFile('fixtures/program.txt'),
  data: JSON.parse(await readFile('fixtures/scenario.json', 'utf8')),
};
const session = createSession(bundle);
const plan = buildPlan(session, bundle.data.edits);

test('合成接收端:两条补丁都上屏,版本递增', () => {
  const endpoints = seedEndpoints(bundle.data.positions, bundle.data.targets);
  const receipts = plan.sendable.map(item => sendPatch(endpoints.get(item.edit.view), item.patch));
  assert.deepEqual(receipts.map(r => [r.view, r.rev, r.status]), [['studio', 2, 'shown'], ['phone', 2, 'shown']]);
  assert.equal(endpoints.get('studio').text, '📰“东门”南门');
  assert.equal(endpoints.get('phone').text, '“东门”北门');
  assert.equal(endpoints.get('studio').rev, 2);
});

test('过时的补丁被接收端拒收,不静默套到已显示的别处', () => {
  const endpoints = seedEndpoints(bundle.data.positions, bundle.data.targets);
  const ep = endpoints.get('studio');
  sendPatch(ep, plan.items[0].patch); // rev 1 → 2
  const again = sendPatch(ep, plan.items[0].patch); // 基线仍是 1,已过期
  assert.equal(again.status, 'rejected-stale');
  assert.equal(ep.text, '📰“东门”南门'); // 内容没有被二次套用
  assert.equal(ep.rev, 2);
});

test('局部补丁在接收端重新校验字素边界', () => {
  const endpoints = seedEndpoints(bundle.data.positions, bundle.data.targets);
  const ep = endpoints.get('studio');
  const bad = sendPatch(ep, {type: 'span', view: 'studio', base: 1, rev: 2, span: [1, 3], text: 'x'});
  assert.equal(bad.status, 'rejected-span');
  assert.equal(ep.text, '📰“东门”东门');
});

test('审计演练记录:studio 生效,phone 被后续版本盖掉', () => {
  const results = audit(sentItemsOf(plan), bundle.data.receipts, bundle.data.issuedVersions);
  assert.equal(results.length, 2);
  assert.equal(results[0].verdict, 'effective');
  assert.equal(results[1].verdict, 'superseded');
  assert.match(results[1].detail, /第 3 版/);
});

test('审计:排队未上屏与无回执分开报告', () => {
  const items = [{id: 'x', view: 'phone', rev: 2, mustContain: '北门'}, {id: 'y', view: 'phone', rev: 5, mustContain: '南门'}];
  const results = audit(items, [['phone', 2, 'queued']], []);
  assert.equal(results[0].verdict, 'pending');
  assert.equal(results[1].verdict, 'unknown');
});
