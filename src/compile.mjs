// 编译器:把模板源与场景资料求值为各视图输出,并为每段输出文字
// 记录来源(常量、字面量、实参字段、公共短语、内置格式引号、条件)。
// 诊断信息带源 span,能指回常量、调用实参或条件产生的位置。
import {parseProgram, CompileError} from './lang.mjs';

const ERROR = Symbol('compile-error');
const isStr = v => v !== null && typeof v === 'object' && typeof v.text === 'string';
const isScalar = v => v !== null && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'scalar');

export function richText(text, prov = []) {
  return {text, parts: text.length ? [{start: 0, end: text.length, prov}] : []};
}

export function concat(...values) {
  let text = '';
  const parts = [];
  for (const v of values) {
    for (const p of v.parts) parts.push({start: p.start + text.length, end: p.end + text.length, prov: p.prov});
    text += v.text;
  }
  return {text, parts};
}

function mapProv(value, fn) {
  return {text: value.text, parts: value.parts.map(p => ({...p, prov: fn(p.prov)}))};
}

// 给常量/短语的值挂上名字来源:若某段的字面量正好覆盖整个声明值,
// 用命名来源替换它(改这个常量就是改这个声明,避免同一区间出现两个等价候选)。
function rememberName(value, ref, wholeSpan) {
  if (!isStr(value)) return value;
  return mapProv(value, prov => prov.map(r =>
    r.kind === 'literal' && r.span.start === wholeSpan.start && r.span.end === wholeSpan.end ? ref : r));
}

function display(value) {
  if (isStr(value)) return value.text;
  if (isScalar(value)) return value.scalar;
  return value;
}

export function compileProgram(source, data = {}, options = {}) {
  const overrides = options.overrides ?? {};
  const diagnostics = [];
  let ast;
  try {
    ast = parseProgram(source);
  } catch (e) {
    if (e instanceof CompileError) {
      return {diagnostics: e.diagnostics, outputs: [], skipped: [], consts: {}, phrases: {}, source, ast: null};
    }
    throw e;
  }

  const constDecls = new Map();
  const phraseDecls = new Map();
  const blockDecls = new Map();
  const emitStmts = [];
  for (const stmt of ast.stmts) {
    if (stmt.type === 'let') {
      if (constDecls.has(stmt.name)) {
        diagnostics.push({message: `重复的常量 ${stmt.name}`, span: stmt.nameSpan, notes: [{message: '首次声明在此处', span: constDecls.get(stmt.name).nameSpan}]});
      } else constDecls.set(stmt.name, stmt);
    } else if (stmt.type === 'phrase') {
      if (phraseDecls.has(stmt.name)) {
        diagnostics.push({message: `重复的公共短语 ${stmt.name}`, span: stmt.nameSpan, notes: [{message: '首次声明在此处', span: phraseDecls.get(stmt.name).nameSpan}]});
      } else phraseDecls.set(stmt.name, stmt);
    } else if (stmt.type === 'block') {
      if (blockDecls.has(stmt.name)) {
        diagnostics.push({message: `重复的版块 ${stmt.name}`, span: stmt.nameSpan, notes: [{message: '首次声明在此处', span: blockDecls.get(stmt.name).nameSpan}]});
      } else blockDecls.set(stmt.name, stmt);
    } else if (stmt.type === 'emit') {
      emitStmts.push(stmt);
    }
  }

  const context = {
    view: null, allowInstances: false,
    data, overrides, diagnostics,
    constDecls, phraseDecls,
    constValues: new Map(), phraseValues: new Map(),
  };

  // 常量按声明顺序求值(可引用先前常量)。
  for (const [name, stmt] of constDecls) {
    const v = evalExpr(stmt.value, new Map(), context);
    if (v === ERROR) continue;
    context.constValues.set(name, rememberName(v, {kind: 'const', name, span: stmt.value.span}, stmt.value.span));
  }

  const outputs = [];
  const skipped = [];
  for (const stmt of emitStmts) compileEmit(stmt, context, blockDecls, outputs, skipped);

  const consts = {};
  for (const [k, v] of context.constValues) consts[k] = display(v);
  const phrases = {};
  for (const [k, v] of context.phraseValues) phrases[k] = display(v);
  return {diagnostics, outputs, skipped, consts, phrases, source, ast};
}

function compileEmit(stmt, context, blockDecls, outputs, skipped) {
  const block = blockDecls.get(stmt.block);
  if (!block) {
    context.diagnostics.push({message: `未定义的版块 ${stmt.block}`, span: stmt.blockSpan});
    return;
  }
  if (block.params.length !== stmt.args.length) {
    context.diagnostics.push({
      message: `版块 ${stmt.block} 需要 ${block.params.length} 个实参,实际 ${stmt.args.length} 个`,
      span: stmt.span, notes: [{message: '版块声明在此处', span: block.nameSpan}],
    });
    return;
  }
  const instances = [];
  for (const arg of stmt.args) {
    const inst = context.data.instances?.[arg.name];
    if (!inst) {
      context.diagnostics.push({message: `场景资料中没有实例 ${arg.name}`, span: arg.span});
      return;
    }
    instances.push({arg, inst});
  }
  const view = stmt.view.name;
  if (stmt.guard) {
    const env = new Map();
    for (const {arg, inst} of instances) {
      env.set(arg.name, {__instance: true, name: arg.name, fields: inst, argSpan: arg.span, block: null, param: null});
    }
    const g = evalExpr(stmt.guard, env, {...context, view, allowInstances: true});
    if (g === ERROR) return;
    if (!isScalar(g) || typeof g.scalar !== 'boolean') {
      context.diagnostics.push({message: 'emit 的 when 条件不是布尔值', span: stmt.guard.span});
      return;
    }
    if (!g.scalar) {
      skipped.push({view, block: stmt.block, reason: 'when 条件不成立', span: stmt.guard.span});
      return;
    }
  }
  const env = new Map();
  block.params.forEach((p, i) => {
    const {arg, inst} = instances[i];
    env.set(p.name, {__instance: true, name: arg.name, fields: inst, argSpan: arg.span, block: block.name, param: p.name});
  });
  const v = evalExpr(block.body, env, {...context, view});
  if (v === ERROR) return;
  if (!isStr(v)) {
    context.diagnostics.push({message: `版块 ${block.name} 的结果不是文字`, span: block.body.span});
    return;
  }
  outputs.push({
    view, block: block.name,
    instance: instances[0].arg.name, id: instances[0].inst.id ?? null,
    text: v.text, parts: v.parts, emitSpan: stmt.span,
  });
}

function evalPhrase(name, useSpan, context) {
  const decl = context.phraseDecls.get(name);
  const scope = decl.scope.map(s => s.name);
  if (context.view && !scope.includes(context.view)) {
    context.diagnostics.push({
      message: `公共短语 ${name} 的适用范围是 ${scope.join('、')},不能用于 ${context.view}`,
      span: useSpan, notes: [{message: '短语声明在此处', span: decl.nameSpan}],
    });
    return ERROR;
  }
  const ov = context.overrides.phrases?.[name];
  if (ov !== undefined) return richText(ov, [{kind: 'phrase', name, span: decl.value.span}]);
  if (context.phraseValues.has(name)) return context.phraseValues.get(name);
  const v = evalExpr(decl.value, new Map(), context);
  if (v === ERROR) return ERROR;
  if (!isStr(v)) {
    context.diagnostics.push({message: `公共短语 ${name} 的结果不是文字`, span: decl.value.span});
    return ERROR;
  }
  const named = rememberName(v, {kind: 'phrase', name, span: decl.value.span}, decl.value.span);
  context.phraseValues.set(name, named);
  return named;
}

function evalName(node, env, context) {
  if (env.has(node.name)) return env.get(node.name);
  if (context.constValues.has(node.name)) {
    const ov = context.overrides.consts?.[node.name];
    if (ov !== undefined) {
      return richText(ov, [{kind: 'const', name: node.name, span: context.constDecls.get(node.name).value.span}]);
    }
    return context.constValues.get(node.name);
  }
  if (context.phraseDecls.has(node.name)) return evalPhrase(node.name, node.span, context);
  if (node.name === 'quote') {
    context.diagnostics.push({message: 'quote 需要带括号调用,如 quote(x)', span: node.span});
    return ERROR;
  }
  if (context.allowInstances && context.data.instances?.[node.name]) {
    return {__instance: true, name: node.name, fields: context.data.instances[node.name], argSpan: node.span, block: null, param: null};
  }
  context.diagnostics.push({message: `未定义的名字 ${node.name}`, span: node.span});
  return ERROR;
}

function evalCall(node, env, context) {
  if (node.callee.type !== 'name') {
    context.diagnostics.push({message: '只能调用内置函数或公共短语', span: node.callee.span});
    return ERROR;
  }
  const name = node.callee.name;
  if (name === 'quote') {
    if (node.args.length !== 1) {
      context.diagnostics.push({message: `quote 需要 1 个参数,实际 ${node.args.length} 个`, span: node.parenSpan});
      return ERROR;
    }
    const v = evalExpr(node.args[0], env, context);
    if (v === ERROR) return ERROR;
    if (!isStr(v)) {
      context.diagnostics.push({
        message: 'quote 的参数必须是文字', span: node.args[0].span,
        notes: v?.origin ? [{message: '这个值来自这里', span: v.origin.span}] : [],
      });
      return ERROR;
    }
    return concat(
      richText('“', [{kind: 'builtin', name: 'quote'}]),
      v,
      richText('”', [{kind: 'builtin', name: 'quote'}]),
    );
  }
  if (context.phraseDecls.has(name)) {
    if (node.args.length !== 0) {
      context.diagnostics.push({message: `公共短语 ${name} 不接受参数`, span: node.parenSpan});
      return ERROR;
    }
    return evalPhrase(name, node.callee.span, context);
  }
  context.diagnostics.push({message: `未定义的调用 ${name}`, span: node.callee.span});
  return ERROR;
}

function evalExpr(node, env, context) {
  switch (node.type) {
    case 'str': {
      const key = `${node.span.start}:${node.span.end}`;
      const ov = context.overrides.literals?.[key];
      return richText(ov ?? node.value, [{kind: 'literal', span: node.span}]);
    }
    case 'num':
    case 'bool':
      return {scalar: node.value, origin: {span: node.span}};
    case 'name':
      return evalName(node, env, context);
    case 'get': {
      const obj = evalExpr(node.obj, env, context);
      if (obj === ERROR) return ERROR;
      if (!obj.__instance) {
        context.diagnostics.push({message: '只能读取实例的字段', span: node.propSpan});
        return ERROR;
      }
      const fields = obj.fields ?? {};
      if (!(node.prop in fields)) {
        context.diagnostics.push({
          message: `实例 ${obj.name} 没有字段 ${node.prop}`, span: node.propSpan,
          notes: obj.argSpan ? [{message: '实参在此处传入', span: obj.argSpan}] : [],
        });
        return ERROR;
      }
      const path = ['instances', obj.name, node.prop];
      const key = path.join('.');
      const raw = context.overrides.data && key in context.overrides.data ? context.overrides.data[key] : fields[node.prop];
      if (typeof raw === 'string') {
        return richText(raw, [{kind: 'data', path, argSpan: obj.argSpan, block: obj.block, param: obj.param}]);
      }
      if (typeof raw === 'boolean' || typeof raw === 'number') {
        return {scalar: raw, origin: {span: node.propSpan}};
      }
      context.diagnostics.push({message: `字段 ${node.prop} 的类型不支持(需要文字、布尔或数字)`, span: node.propSpan});
      return ERROR;
    }
    case 'call':
      return evalCall(node, env, context);
    case 'cat': {
      const a = evalExpr(node.left, env, context);
      const b = evalExpr(node.right, env, context);
      if (a === ERROR || b === ERROR) return ERROR;
      if (!isStr(a) || !isStr(b)) {
        const bad = !isStr(a) ? a : b;
        context.diagnostics.push({
          message: '+ 只能连接文字', span: node.opSpan,
          notes: bad?.origin ? [{message: '这个值来自这里', span: bad.origin.span}] : [],
        });
        return ERROR;
      }
      return concat(a, b);
    }
    case 'if': {
      const cond = evalExpr(node.cond, env, context);
      if (cond === ERROR) return ERROR;
      if (!isScalar(cond) || typeof cond.scalar !== 'boolean') {
        context.diagnostics.push({
          message: '条件不是布尔值', span: node.cond.span,
          notes: cond?.origin ? [{message: '这个值来自这里', span: cond.origin.span}] : [],
        });
        return ERROR;
      }
      const branch = evalExpr(cond.scalar ? node.then : node.else, env, context);
      if (branch === ERROR) return ERROR;
      if (isStr(branch)) return mapProv(branch, prov => [...prov, {kind: 'condition', span: node.cond.span}]);
      return branch;
    }
    case 'cmp': {
      const a = evalExpr(node.left, env, context);
      const b = evalExpr(node.right, env, context);
      if (a === ERROR || b === ERROR) return ERROR;
      const av = isStr(a) ? a.text : a.scalar;
      const bv = isStr(b) ? b.text : b.scalar;
      if (typeof av !== typeof bv) {
        context.diagnostics.push({message: '无法比较不同类型的值', span: node.opSpan});
        return ERROR;
      }
      if (['<', '<=', '>', '>='].includes(node.op) && typeof av !== 'number') {
        context.diagnostics.push({message: `${node.op} 只能用于数字`, span: node.opSpan});
        return ERROR;
      }
      let r;
      if (node.op === '==') r = av === bv;
      else if (node.op === '!=') r = av !== bv;
      else if (node.op === '<') r = av < bv;
      else if (node.op === '<=') r = av <= bv;
      else if (node.op === '>') r = av > bv;
      else r = av >= bv;
      return {scalar: r, origin: {span: node.span}};
    }
    case 'logic': {
      const a = evalExpr(node.left, env, context);
      if (a === ERROR) return ERROR;
      if (!isScalar(a) || typeof a.scalar !== 'boolean') {
        context.diagnostics.push({message: '逻辑运算需要布尔值', span: node.left.span});
        return ERROR;
      }
      if (node.op === 'and' && !a.scalar) return {scalar: false, origin: {span: node.span}};
      if (node.op === 'or' && a.scalar) return {scalar: true, origin: {span: node.span}};
      const b = evalExpr(node.right, env, context);
      if (b === ERROR) return ERROR;
      if (!isScalar(b) || typeof b.scalar !== 'boolean') {
        context.diagnostics.push({message: '逻辑运算需要布尔值', span: node.right.span});
        return ERROR;
      }
      return {scalar: b.scalar, origin: {span: node.span}};
    }
    case 'not': {
      const v = evalExpr(node.arg, env, context);
      if (v === ERROR) return ERROR;
      if (!isScalar(v) || typeof v.scalar !== 'boolean') {
        context.diagnostics.push({message: 'not 需要布尔值', span: node.arg.span});
        return ERROR;
      }
      return {scalar: !v.scalar, origin: {span: node.span}};
    }
    default:
      throw new Error(`未知节点类型 ${node.type}`);
  }
}
