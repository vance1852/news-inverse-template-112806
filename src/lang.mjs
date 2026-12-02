// 模板语言的词法与语法分析。
// 语言特性:局部参数(版块形参)、条件(if/then/else 与 emit 的 when)、
// 格式化引号(内置 quote)、有明示适用范围的公共短语(phrase ... for ...)。
// 所有 AST 节点带 span,是源文本的 JavaScript UTF-16 偏移(左闭右开),
// 供编译诊断指回常量、调用实参或条件产生的位置。

export class CompileError extends Error {
  constructor(diagnostics) {
    super(diagnostics[0]?.message ?? '编译失败');
    this.diagnostics = diagnostics;
  }
}

const KEYWORDS = new Set([
  'let', 'phrase', 'for', 'block', 'emit', 'to', 'when',
  'if', 'then', 'else', 'and', 'or', 'not', 'true', 'false',
]);
const PUNCTS = ['==', '!=', '<=', '>=', '=', '(', ')', '{', '}', ',', '.', '+', '<', '>'];

export function lex(source) {
  const tokens = [];
  const diagnostics = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue; }
    if (ch === '/' && source[i + 1] === '/') { while (i < source.length && source[i] !== '\n') i++; continue; }
    const start = i;
    if (/[A-Za-z_]/.test(ch)) {
      i++;
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) i++;
      const word = source.slice(start, i);
      tokens.push({type: KEYWORDS.has(word) ? 'kw' : 'ident', value: word, start, end: i});
      continue;
    }
    if (/[0-9]/.test(ch)) {
      i++;
      while (i < source.length && /[0-9]/.test(source[i])) i++;
      if (source[i] === '.' && /[0-9]/.test(source[i + 1] ?? '')) {
        i++;
        while (i < source.length && /[0-9]/.test(source[i])) i++;
      }
      tokens.push({type: 'number', value: Number(source.slice(start, i)), start, end: i});
      continue;
    }
    if (ch === '"') {
      i++;
      let value = '';
      let closed = false;
      while (i < source.length) {
        const c = source[i];
        if (c === '"') { i++; closed = true; break; }
        if (c === '\n') break;
        if (c === '\\') {
          const next = source[i + 1];
          if (next === '"') value += '"';
          else if (next === '\\') value += '\\';
          else if (next === 'n') value += '\n';
          else if (next === 't') value += '\t';
          else diagnostics.push({message: `无法识别的转义 \\${next ?? ''}`, span: {start: i, end: Math.min(i + 2, source.length)}});
          i += 2;
          continue;
        }
        value += c;
        i++;
      }
      if (!closed) diagnostics.push({message: '字符串没有结束引号', span: {start, end: i}});
      tokens.push({type: 'string', value, start, end: i});
      continue;
    }
    const two = source.slice(i, i + 2);
    if (PUNCTS.includes(two)) { tokens.push({type: 'punct', value: two, start, end: i + 2}); i += 2; continue; }
    if (PUNCTS.includes(ch)) { tokens.push({type: 'punct', value: ch, start, end: i + 1}); i += 1; continue; }
    diagnostics.push({message: `无法识别的字符 ${JSON.stringify(ch)}`, span: {start, end: start + 1}});
    i++;
  }
  tokens.push({type: 'eof', value: '', start: source.length, end: source.length});
  if (diagnostics.length) throw new CompileError(diagnostics);
  return tokens;
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  peek() { return this.tokens[this.pos]; }
  advance() { return this.tokens[this.pos++]; }
  atKw(word) { const t = this.peek(); return t.type === 'kw' && t.value === word; }
  atPunct(p) { const t = this.peek(); return t.type === 'punct' && t.value === p; }

  fail(message, token = this.peek()) {
    throw new CompileError([{message, span: {start: token.start, end: token.end}}]);
  }

  expectKw(word) {
    const t = this.peek();
    if (t.type !== 'kw' || t.value !== word) this.fail(`期望 ${word},却遇到 ${t.type === 'eof' ? '文件结尾' : JSON.stringify(t.value)}`, t);
    return this.advance();
  }

  expectPunct(p) {
    const t = this.peek();
    if (t.type !== 'punct' || t.value !== p) this.fail(`期望 ${p},却遇到 ${t.type === 'eof' ? '文件结尾' : JSON.stringify(t.value)}`, t);
    return this.advance();
  }

  expectIdent(what = '名字') {
    const t = this.peek();
    if (t.type !== 'ident') this.fail(`期望${what},却遇到 ${t.type === 'eof' ? '文件结尾' : JSON.stringify(t.value)}`, t);
    return this.advance();
  }

  program() {
    const stmts = [];
    while (this.peek().type !== 'eof') stmts.push(this.stmt());
    return {type: 'program', stmts};
  }

  stmt() {
    const t = this.peek();
    if (t.type !== 'kw') this.fail('期望 let、phrase、block 或 emit', t);
    if (t.value === 'let') return this.letStmt();
    if (t.value === 'phrase') return this.phraseStmt();
    if (t.value === 'block') return this.blockStmt();
    if (t.value === 'emit') return this.emitStmt();
    this.fail('期望 let、phrase、block 或 emit', t);
  }

  letStmt() {
    const kw = this.advance();
    const name = this.expectIdent('常量名');
    this.expectPunct('=');
    const value = this.expr();
    return {type: 'let', name: name.value, nameSpan: {start: name.start, end: name.end}, value, span: {start: kw.start, end: value.span.end}};
  }

  phraseStmt() {
    const kw = this.advance();
    const name = this.expectIdent('公共短语名');
    this.expectKw('for');
    const scope = [];
    do {
      const view = this.expectIdent('适用范围(视图名)');
      scope.push({name: view.value, span: {start: view.start, end: view.end}});
    } while (this.atPunct(',') && this.advance());
    this.expectPunct('=');
    const value = this.expr();
    return {type: 'phrase', name: name.value, nameSpan: {start: name.start, end: name.end}, scope, value, span: {start: kw.start, end: value.span.end}};
  }

  blockStmt() {
    const kw = this.advance();
    const name = this.expectIdent('版块名');
    this.expectPunct('(');
    const params = [];
    if (!this.atPunct(')')) {
      do {
        const p = this.expectIdent('形参名');
        params.push({name: p.value, span: {start: p.start, end: p.end}});
      } while (this.atPunct(',') && this.advance());
    }
    this.expectPunct(')');
    this.expectPunct('{');
    const body = this.expr();
    const close = this.expectPunct('}');
    return {type: 'block', name: name.value, nameSpan: {start: name.start, end: name.end}, params, body, span: {start: kw.start, end: close.end}};
  }

  emitStmt() {
    const kw = this.advance();
    const block = this.expectIdent('版块名');
    this.expectPunct('(');
    const args = [];
    if (!this.atPunct(')')) {
      do {
        const a = this.expectIdent('实例名');
        args.push({name: a.value, span: {start: a.start, end: a.end}});
      } while (this.atPunct(',') && this.advance());
    }
    this.expectPunct(')');
    this.expectKw('to');
    const view = this.expectIdent('视图名');
    let guard = null;
    let end = view.end;
    if (this.atKw('when')) {
      this.advance();
      guard = this.expr();
      end = guard.span.end;
    }
    return {
      type: 'emit', block: block.value, blockSpan: {start: block.start, end: block.end},
      args, view: {name: view.value, span: {start: view.start, end: view.end}},
      guard, span: {start: kw.start, end},
    };
  }

  expr() {
    if (this.atKw('if')) {
      const kw = this.advance();
      const cond = this.expr();
      this.expectKw('then');
      const then = this.expr();
      this.expectKw('else');
      const els = this.expr();
      return {type: 'if', cond, then, else: els, span: {start: kw.start, end: els.span.end}};
    }
    return this.orExpr();
  }

  orExpr() {
    let left = this.andExpr();
    while (this.atKw('or')) {
      const op = this.advance();
      const right = this.andExpr();
      left = {type: 'logic', op: 'or', left, right, opSpan: {start: op.start, end: op.end}, span: {start: left.span.start, end: right.span.end}};
    }
    return left;
  }

  andExpr() {
    let left = this.eqExpr();
    while (this.atKw('and')) {
      const op = this.advance();
      const right = this.eqExpr();
      left = {type: 'logic', op: 'and', left, right, opSpan: {start: op.start, end: op.end}, span: {start: left.span.start, end: right.span.end}};
    }
    return left;
  }

  eqExpr() {
    const left = this.relExpr();
    if (this.atPunct('==') || this.atPunct('!=')) {
      const op = this.advance();
      const right = this.relExpr();
      return {type: 'cmp', op: op.value, left, right, opSpan: {start: op.start, end: op.end}, span: {start: left.span.start, end: right.span.end}};
    }
    return left;
  }

  relExpr() {
    const left = this.addExpr();
    if (this.atPunct('<') || this.atPunct('<=') || this.atPunct('>') || this.atPunct('>=')) {
      const op = this.advance();
      const right = this.addExpr();
      return {type: 'cmp', op: op.value, left, right, opSpan: {start: op.start, end: op.end}, span: {start: left.span.start, end: right.span.end}};
    }
    return left;
  }

  addExpr() {
    let left = this.unary();
    while (this.atPunct('+')) {
      const op = this.advance();
      const right = this.unary();
      left = {type: 'cat', left, right, opSpan: {start: op.start, end: op.end}, span: {start: left.span.start, end: right.span.end}};
    }
    return left;
  }

  unary() {
    if (this.atKw('not')) {
      const kw = this.advance();
      const arg = this.unary();
      return {type: 'not', arg, span: {start: kw.start, end: arg.span.end}};
    }
    return this.postfix();
  }

  postfix() {
    let node = this.primary();
    for (;;) {
      if (this.atPunct('.')) {
        this.advance();
        const prop = this.expectIdent('字段名');
        node = {type: 'get', obj: node, prop: prop.value, propSpan: {start: prop.start, end: prop.end}, span: {start: node.span.start, end: prop.end}};
      } else if (this.atPunct('(')) {
        const open = this.advance();
        const args = [];
        if (!this.atPunct(')')) {
          args.push(this.expr());
          while (this.atPunct(',')) { this.advance(); args.push(this.expr()); }
        }
        const close = this.expectPunct(')');
        node = {type: 'call', callee: node, args, parenSpan: {start: open.start, end: close.end}, span: {start: node.span.start, end: close.end}};
      } else {
        return node;
      }
    }
  }

  primary() {
    const t = this.peek();
    if (t.type === 'string') { this.advance(); return {type: 'str', value: t.value, span: {start: t.start, end: t.end}}; }
    if (t.type === 'number') { this.advance(); return {type: 'num', value: t.value, span: {start: t.start, end: t.end}}; }
    if (t.type === 'kw' && (t.value === 'true' || t.value === 'false')) { this.advance(); return {type: 'bool', value: t.value === 'true', span: {start: t.start, end: t.end}}; }
    if (t.type === 'ident') { this.advance(); return {type: 'name', name: t.value, span: {start: t.start, end: t.end}}; }
    if (this.atPunct('(')) {
      this.advance();
      const inner = this.expr();
      this.expectPunct(')');
      return inner;
    }
    this.fail('期望表达式', t);
  }
}

export function parseProgram(source) {
  return new Parser(lex(source)).program();
}
