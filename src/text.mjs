// 屏端字符位置与 UTF-16 偏移的换算与校验。
// 合同:源偏移与编辑 span 一律是 JavaScript UTF-16 偏移(左闭右开);
// 屏端"列"是按显示宽度计算的单元格。两者是不同坐标系,不得混用,
// 跨图层的中英文占宽差异不得被拆成错误修改。

// 按合同约定的宽字符(占两列)范围:中日韩、全角、常用 emoji 区块。
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꥠ-꥿가-힣豈-﫿︰-﹏＀-｠￠-￦𛀀-𛱒\u{16FE0}-\u{16FE4}\u{17000}-\u{187F7}\u{18800}-\u{18CD5}\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u;
// 零宽:组合符、变体选择符、零宽连接符(U+200D/U+200C)。
const ZERO = /\p{M}|[\u200C\u200D]/u;

export function charWidth(ch) {
  if (!ch) return 0;
  if (ZERO.test(ch)) return 0;
  return WIDE.test(ch) ? 2 : 1;
}

export function displayWidth(text) {
  let width = 0;
  for (const ch of text) width += charWidth(ch);
  return width;
}

// 字素簇(用户可见字符)的 UTF-16 区间列表,左闭右开。
export function graphemeSpans(text) {
  const segmenter = new Intl.Segmenter('zh', {granularity: 'grapheme'});
  const spans = [];
  for (const part of segmenter.segment(text)) {
    spans.push({start: part.index, end: part.index + part.segment.length});
  }
  return spans;
}

// 校验编辑 span:必须在界内、非空,且两端都落在字素边界上
// (不允许把 📰 这类代理对或组合字符拆开)。
export function checkSpan(text, start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end)) return '区间必须是整数偏移';
  if (start < 0 || end > text.length || start >= end) return `区间 [${start}, ${end}) 越界或为空`;
  for (const g of graphemeSpans(text)) {
    if (start > g.start && start < g.end) return `起点拆分了字符 ${JSON.stringify(text.slice(g.start, g.end))}`;
    if (end > g.start && end < g.end) return `终点拆分了字符 ${JSON.stringify(text.slice(g.start, g.end))}`;
  }
  return null;
}

// UTF-16 偏移 → 屏端列。偏移必须落在字素边界上。
export function utf16ToColumn(text, offset) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) {
    throw new RangeError(`偏移 ${offset} 越界`);
  }
  for (const g of graphemeSpans(text)) {
    if (offset > g.start && offset < g.end) {
      throw new RangeError(`偏移 ${offset} 落在字符 ${JSON.stringify(text.slice(g.start, g.end))} 内部`);
    }
  }
  return displayWidth(text.slice(0, offset));
}

// 屏端列 → UTF-16 偏移。列不得落在宽字符内部。
export function columnToUtf16(text, column) {
  if (!Number.isInteger(column) || column < 0) throw new RangeError(`列 ${column} 越界`);
  let col = 0;
  for (const g of graphemeSpans(text)) {
    const width = displayWidth(text.slice(g.start, g.end));
    if (column === col) return g.start;
    if (column > col && column < col + width) {
      throw new RangeError(`列 ${column} 落在宽字符 ${JSON.stringify(text.slice(g.start, g.end))} 内部`);
    }
    col += width;
  }
  if (column === col) return text.length;
  throw new RangeError(`列 ${column} 越界`);
}
