import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

function run(...args) {
  return execFileSync(process.execPath, ['newsroom.mjs', ...args], {encoding: 'utf8'});
}

test('CLI:compile 列出各输出来源', () => {
  const out = run('compile');
  assert.match(out, /\[studio\] 栏目 f1/);
  assert.match(out, /常量 place/);
  assert.match(out, /实参 instances\.Field\.place/);
});

test('CLI:audit 对照实际回执报告生效情况', () => {
  const out = run('audit');
  assert.match(out, /item-0 studio 第2版 → effective/);
  assert.match(out, /item-1 phone 第2版 → superseded/);
});

test('CLI:explain 把屏端区间连回实参', () => {
  const out = run('explain', 'phone', '4', '6');
  assert.match(out, /实参 instances\.Web\.place/);
  assert.match(out, /屏端列 6–10/);
});
