import test from 'node:test';
import assert from 'node:assert/strict';
import {createSession, reverseEdit} from '../src/reverse.mjs';
import {buildPlan, sentItemsOf} from '../src/plan.mjs';
import {seedEndpoints, sendPatch, audit} from '../src/endpoint.mjs';

// 合成节目:新模板用上条件与公共短语,解释 phone 第 3 版"快讯 "前缀的来源。
const SOURCE = [
  'let place = "东门"',
  'phrase lead for phone = "快讯 "',
  'block tag(c) {',
  '  if c.urgent then lead() + quote(place) + c.place else quote(place) + c.place',
  '}',
  'emit tag(Field) to studio',
  'emit tag(Web) to phone',
].join('\n');

const DATA = {
  place: '东门',
  instances: {
    Field: {place: '东门', id: 'f1', urgent: false},
    Web: {place: '东门', id: 'w1', urgent: true},
  },
  positions: [
    {text: '“东门”东门', view: 'studio', rev: 1},
    {text: '快讯 “东门”东门', view: 'phone', rev: 3},
  ],
  targets: {studio: 'partial', phone: 'group'},
};

function synth(overrides = {}) {
  return createSession({source: SOURCE, data: {...DATA, ...overrides}});
}

test('新模板继续核对:条件与公共短语生成,来源可顺向解释', () => {
  const s = synth();
  assert.deepEqual(s.compiled.diagnostics, []);
  const phone = s.compiled.outputs.find(o => o.view === 'phone');
  assert.equal(phone.text, '快讯 “东门”东门'); // 与签发记录里的 phone 第 3 版一致
  const lead = phone.parts[0];
  assert.equal(phone.text.slice(lead.start, lead.end), '快讯 ');
  assert.deepEqual(lead.prov.map(r => r.kind), ['phrase', 'condition']);
  const studio = s.compiled.outputs.find(o => o.view === 'studio');
  assert.equal(studio.text, '“东门”东门');
});

test('完整演练循环:生成 → 逆向校订 → 核准 → 发送 → 回执 → 查生效', () => {
  const s = synth();
  // 核稿员在 phone 第 3 版上把引号里的"东门"标成"西门"(命中公共常量)。
  const edit = {view: 'phone', span: [4, 6], text: '西门', base: 3};
  const r = reverseEdit(s, edit);
  const cand = r.candidates.find(c => c.id === 'const:place');
  assert.equal(cand.keepsOthers, false); // studio 的签发稿也用这个常量

  // 未核准:挂起;核准后:整组替换(phone 只支持 group)。
  const held = buildPlan(s, [edit]);
  assert.equal(held.items[0].status, 'held');
  const plan = buildPlan(s, [edit], {approve: ['item-0']});
  assert.equal(plan.items[0].status, 'ready');
  assert.deepEqual(plan.items[0].patch, {type: 'group', view: 'phone', base: 3, rev: 4, text: '快讯 “西门”东门'});

  // 发送到合成接收端并查回执。
  const endpoints = seedEndpoints(DATA.positions, DATA.targets);
  const receipt = sendPatch(endpoints.get('phone'), plan.items[0].patch);
  assert.deepEqual(receipt, {view: 'phone', rev: 4, status: 'shown'});
  const results = audit(sentItemsOf(plan), [[receipt.view, receipt.rev, receipt.status]],
    [{view: 'phone', rev: 4, instance: 'w1', shownText: endpoints.get('phone').text}]);
  assert.equal(results[0].verdict, 'effective');
});

test('局部参数只影响本栏目:改 urgent 不动另一路输出', () => {
  const s = synth();
  // 在 studio 屏端 [0,6) 上无法选中 urgent(它不是文字);
  // 改 phone 的实参字段只影响 w1。
  const edit = {view: 'phone', span: [7, 9], text: '北门', base: 3};
  const r = reverseEdit(s, edit);
  const cand = r.candidates.find(c => c.id === 'data:instances.Web.place');
  assert.equal(cand.keepsOthers, true);
  assert.deepEqual(cand.impact.map(a => a.id), ['w1']);
});

test('公共短语越界:Field 打开 urgent 后 studio 编译出诊断', () => {
  const s = synth({instances: {...DATA.instances, Field: {place: '东门', id: 'f1', urgent: true}}});
  assert.equal(s.compiled.diagnostics.length, 1);
  assert.match(s.compiled.diagnostics[0].message, /适用范围是 phone,不能用于 studio/);
  // studio 输出被跳过,phone 不受影响。
  assert.equal(s.compiled.outputs.length, 1);
  assert.equal(s.compiled.outputs[0].view, 'phone');
});
