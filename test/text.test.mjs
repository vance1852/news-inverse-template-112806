import test from 'node:test';
import assert from 'node:assert/strict';
import {displayWidth, charWidth, graphemeSpans, checkSpan, utf16ToColumn, columnToUtf16} from '../src/text.mjs';

const SHOWN = '📰“东门”东门'; // 台标图层 + 生成文字

test('显示宽度:中文与 emoji 占两列,英文引号占一列', () => {
  assert.equal(charWidth('东'), 2);
  assert.equal(charWidth('A'), 1);
  assert.equal(charWidth('“'), 1);
  assert.equal(charWidth('📰'), 2);
  assert.equal(displayWidth(SHOWN), 12);
});

test('UTF-16 偏移与屏端列是两种坐标,可显式互转', () => {
  // 📰 占 2 个 UTF-16 单元;第二个"东门"在偏移 [6,8),却在列 [8,12)。
  assert.equal(utf16ToColumn(SHOWN, 6), 8);
  assert.equal(columnToUtf16(SHOWN, 8), 6);
  assert.equal(columnToUtf16(SHOWN, 12), 8);
});

test('列落在宽字符内部时报错,不产生错误修改', () => {
  assert.throws(() => columnToUtf16(SHOWN, 1), /宽字符/); // 📰 占列 0–2
  assert.throws(() => columnToUtf16(SHOWN, 9), /宽字符/); // 第二个"东"占列 8–10
});

test('字素边界:代理对不可拆分', () => {
  assert.deepEqual(graphemeSpans(SHOWN)[0], {start: 0, end: 2});
  assert.equal(checkSpan(SHOWN, 6, 8), null);
  assert.match(checkSpan(SHOWN, 1, 3), /拆分/);
  assert.match(checkSpan(SHOWN, 0, 1), /拆分/);
  assert.match(checkSpan(SHOWN, 6, 99), /越界/);
  assert.match(checkSpan(SHOWN, 4, 4), /越界或为空/);
});
