import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compileProgram} from '../src/compile.mjs';

const source = await readFile('fixtures/program.txt', 'utf8');
const data = JSON.parse(await readFile('fixtures/scenario.json', 'utf8'));

test('编译交接模板:两个视图各自带来源', () => {
  const {diagnostics, outputs} = compileProgram(source, data);
  assert.deepEqual(diagnostics, []);
  assert.equal(outputs.length, 2);
  const studio = outputs.find(o => o.view === 'studio');
  assert.equal(studio.text, '“东门”东门');
  assert.equal(studio.id, 'f1');
  // 引号来自内置 quote;前"东门"来自常量 place;后"东门"来自实参 Field.place。
  const kinds = studio.parts.map(p => p.prov[0].kind);
  assert.deepEqual(kinds, ['builtin', 'const', 'builtin', 'data']);
  const constPart = studio.parts[1];
  assert.equal(source.slice(constPart.prov[0].span.start, constPart.prov[0].span.end), '"东门"');
  const dataPart = studio.parts[3];
  assert.deepEqual(dataPart.prov[0].path, ['instances', 'Field', 'place']);
  // 实参来源同时指回调用处(emit 语句里的 Field)。
  assert.equal(source.slice(dataPart.prov[0].argSpan.start, dataPart.prov[0].argSpan.end), 'Field');
});

test('诊断指回常量、实参或条件产生的位置', () => {
  const src = [
    'let place = "东门"',
    'block tag(c) { if c.urgent then quote(place) + c.place else c.place }',
    'emit tag(Field) to studio',
  ].join('\n');
  // Field 没有 urgent 字段:诊断落在条件里的字段访问处,并附实参位置。
  const r = compileProgram(src, {instances: {Field: {place: '东门', id: 'f1'}}});
  assert.equal(r.diagnostics.length, 1);
  assert.match(r.diagnostics[0].message, /没有字段 urgent/);
  assert.equal(src.slice(r.diagnostics[0].span.start, r.diagnostics[0].span.end), 'urgent');
  assert.equal(src.slice(r.diagnostics[0].notes[0].span.start, r.diagnostics[0].notes[0].span.end), 'Field');
});

test('公共短语的适用范围越界时报诊断并指回声明', () => {
  const src = [
    'phrase lead for phone = "快讯 "',
    'block tag(c) { lead() + c.place }',
    'emit tag(Field) to studio',
  ].join('\n');
  const r = compileProgram(src, {instances: {Field: {place: '东门', id: 'f1'}}});
  assert.equal(r.diagnostics.length, 1);
  assert.match(r.diagnostics[0].message, /适用范围是 phone,不能用于 studio/);
  assert.equal(src.slice(r.diagnostics[0].span.start, r.diagnostics[0].span.end), 'lead');
  assert.equal(src.slice(r.diagnostics[0].notes[0].span.start, r.diagnostics[0].notes[0].span.end), 'lead');
});

test('条件不是布尔值时诊断落在条件位置', () => {
  const src = 'block tag(c) { if "x" then c.place else c.place }\nemit tag(Field) to studio';
  const r = compileProgram(src, {instances: {Field: {place: '东门', id: 'f1'}}});
  assert.equal(r.diagnostics.length, 1);
  assert.match(r.diagnostics[0].message, /条件不是布尔值/);
  assert.equal(src.slice(r.diagnostics[0].span.start, r.diagnostics[0].span.end), '"x"');
});

test('emit 的 when 条件不成立时跳过该路输出', () => {
  const src = [
    'let place = "东门"',
    'block tag(c) { c.place }',
    'emit tag(Field) to studio',
    'emit tag(Web) to phone when place == "北门"',
  ].join('\n');
  const r = compileProgram(src, {place: '东门', instances: {Field: {place: '东门', id: 'f1'}, Web: {place: '东门', id: 'w1'}}});
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.outputs.length, 1);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].view, 'phone');
});

test('未知实例与实参数目不符都是编译诊断', () => {
  const src = 'block tag(c) { c.place }\nemit tag(Ghost) to studio';
  const r1 = compileProgram(src, {instances: {}});
  assert.match(r1.diagnostics[0].message, /没有实例 Ghost/);
  const src2 = 'block tag(a, b) { a.place }\nemit tag(Field) to studio';
  const r2 = compileProgram(src2, {instances: {Field: {place: '东门'}}});
  assert.match(r2.diagnostics[0].message, /需要 2 个实参,实际 1 个/);
});
