/** 表格计算列表达式（声明式，替代手写 compute 函数）。
 *
 *  支持：
 *  - 数字 / 字符串（'x' 或 "x"）/ true / false / null
 *  - 列名：裸标识符 `value`，或带空格/特殊字符时用 `[Part ID]`
 *  - 运算：+ - * / %  == != = > >= < <=  && || !  （括号分组）
 *  - 函数：abs round ceil floor min max coalesce if concat lower upper len
 *
 *  安全：自实现 tokenizer + Pratt parser + 求值，**不使用 eval / new Function**。
 *  空值语义：算术遇 null → null；比较遇 null → false（`null == null` 为 true）；
 *  除零 → null（不抛错）。
 */

export type ExprValue = number | string | boolean | null

export class ExprError extends Error {}

type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'ident'; v: string }
  | { t: 'var'; v: string }
  | { t: 'op'; v: string }
  | { t: 'eof' }

const OPS = ['==', '!=', '>=', '<=', '&&', '||', '=', '>', '<', '+', '-', '*', '/', '%', '!', '(', ')', ','] as const

function tokenize(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^\d*\.?\d+/.exec(src.slice(i))
      if (!m) throw new ExprError(`位置 ${i}：数字格式错误`)
      out.push({ t: 'num', v: Number(m[0]) })
      i += m[0].length
      continue
    }
    if (c === "'" || c === '"') {
      let j = i + 1
      let s = ''
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) {
          s += src[j + 1]
          j += 2
          continue
        }
        s += src[j]
        j++
      }
      if (j >= src.length) throw new ExprError('字符串未闭合')
      out.push({ t: 'str', v: s })
      i = j + 1
      continue
    }
    if (c === '[') {
      const j = src.indexOf(']', i + 1)
      if (j < 0) throw new ExprError('列名缺少 ]')
      const name = src.slice(i + 1, j).trim()
      if (!name) throw new ExprError('[] 内不能为空')
      out.push({ t: 'var', v: name })
      i = j + 1
      continue
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))
      if (!m) throw new ExprError(`位置 ${i}：标识符错误`)
      out.push({ t: 'ident', v: m[0] })
      i += m[0].length
      continue
    }
    const op = OPS.find((o) => src.startsWith(o, i))
    if (!op) throw new ExprError(`位置 ${i}：无法识别的字符「${c}」`)
    out.push({ t: 'op', v: op })
    i += op.length
  }
  out.push({ t: 'eof' })
  return out
}

type Node =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'lit'; v: boolean | null }
  | { k: 'var'; name: string }
  | { k: 'unary'; op: string; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'call'; name: string; args: Node[] }

const FUNCS = new Set(['abs', 'round', 'ceil', 'floor', 'min', 'max', 'coalesce', 'if', 'concat', 'lower', 'upper', 'len'])

export interface CompiledExpr {
  ast: Node
  /** 表达式引用到的列名（用于「未知列」提示） */
  vars: string[]
  source: string
}

class Parser {
  private i = 0
  private vars = new Set<string>()

  private toks: Tok[]
  private src: string

  constructor(toks: Tok[], src: string) {
    this.toks = toks
    this.src = src
  }

  parse(): CompiledExpr {
    const ast = this.or()
    if (this.peek().t !== 'eof') throw new ExprError('表达式结尾有多余内容')
    return { ast, vars: [...this.vars], source: this.src }
  }

  private peek(): Tok {
    return this.toks[this.i]
  }

  private eatOp(...ops: string[]): string | null {
    const t = this.peek()
    if (t.t === 'op' && ops.includes(t.v)) {
      this.i++
      return t.v
    }
    return null
  }

  private expectOp(op: string) {
    if (!this.eatOp(op)) throw new ExprError(`缺少「${op}」`)
  }

  private or(): Node {
    let a = this.and()
    while (this.eatOp('||')) a = { k: 'bin', op: '||', a, b: this.and() }
    return a
  }

  private and(): Node {
    let a = this.eq()
    while (this.eatOp('&&')) a = { k: 'bin', op: '&&', a, b: this.eq() }
    return a
  }

  private eq(): Node {
    let a = this.cmp()
    for (;;) {
      const op = this.eatOp('==', '!=', '=')
      if (!op) return a
      a = { k: 'bin', op: op === '=' ? '==' : op, a, b: this.cmp() }
    }
  }

  private cmp(): Node {
    let a = this.add()
    for (;;) {
      const op = this.eatOp('>', '>=', '<', '<=')
      if (!op) return a
      a = { k: 'bin', op, a, b: this.add() }
    }
  }

  private add(): Node {
    let a = this.mul()
    for (;;) {
      const op = this.eatOp('+', '-')
      if (!op) return a
      a = { k: 'bin', op, a, b: this.mul() }
    }
  }

  private mul(): Node {
    let a = this.unary()
    for (;;) {
      const op = this.eatOp('*', '/', '%')
      if (!op) return a
      a = { k: 'bin', op, a, b: this.unary() }
    }
  }

  private unary(): Node {
    const op = this.eatOp('-', '!')
    if (op) return { k: 'unary', op, a: this.unary() }
    return this.primary()
  }

  private primary(): Node {
    const t = this.peek()
    if (t.t === 'num') {
      this.i++
      return { k: 'num', v: t.v }
    }
    if (t.t === 'str') {
      this.i++
      return { k: 'str', v: t.v }
    }
    if (t.t === 'var') {
      this.i++
      this.vars.add(t.v)
      return { k: 'var', name: t.v }
    }
    if (t.t === 'op' && t.v === '(') {
      this.i++
      const e = this.or()
      this.expectOp(')')
      return e
    }
    if (t.t === 'ident') {
      this.i++
      const name = t.v
      if (name === 'true' || name === 'false') return { k: 'lit', v: name === 'true' }
      if (name === 'null') return { k: 'lit', v: null }

      // 后面紧跟 ( → 函数调用；否则视为列名（如 min / max 也可作为列名存在）
      const ahead = this.peek()
      const isCall = ahead.t === 'op' && ahead.v === '('
      if (isCall) {
        if (!FUNCS.has(name)) throw new ExprError(`未知函数「${name}」`)
        this.i++
        const args: Node[] = []
        if (!this.eatOp(')')) {
          for (;;) {
            args.push(this.or())
            if (this.eatOp(')')) break
            this.expectOp(',')
          }
        }
        return { k: 'call', name, args }
      }
      this.vars.add(name)
      return { k: 'var', name }
    }
    throw new ExprError('表达式不完整')
  }
}

export function compileExpression(src: string): CompiledExpr {
  const text = (src ?? '').trim()
  if (!text) throw new ExprError('表达式为空')
  return new Parser(tokenize(text), text).parse()
}

const isNull = (v: ExprValue): v is null => v === null

function toNum(v: ExprValue): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'string' && v.trim() !== '') {
    const cleaned = v.replace(/[%,\s]/g, '')
    const n = Number(cleaned)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function truthy(v: ExprValue): boolean {
  if (v === null) return false
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  return v !== ''
}

function cmpValues(a: ExprValue, b: ExprValue): number | null {
  if (isNull(a) || isNull(b)) return null
  const na = toNum(a)
  const nb = toNum(b)
  if (na != null && nb != null) return na === nb ? 0 : na < nb ? -1 : 1
  const sa = String(a)
  const sb = String(b)
  return sa === sb ? 0 : sa < sb ? -1 : 1
}

function evalNode(n: Node, row: Record<string, unknown>): ExprValue {
  switch (n.k) {
    case 'num':
    case 'str':
    case 'lit':
      return n.v
    case 'var': {
      const raw = row[n.name]
      if (raw == null) return null
      if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
      if (typeof raw === 'string' || typeof raw === 'boolean') return raw
      return String(raw)
    }
    case 'unary': {
      const v = evalNode(n.a, row)
      if (n.op === '!') return !truthy(v)
      const num = toNum(v)
      return num == null ? null : -num
    }
    case 'bin': {
      if (n.op === '&&') return truthy(evalNode(n.a, row)) ? truthy(evalNode(n.b, row)) : false
      if (n.op === '||') return truthy(evalNode(n.a, row)) ? true : truthy(evalNode(n.b, row))
      const av = evalNode(n.a, row)
      const bv = evalNode(n.b, row)
      if (n.op === '==' || n.op === '!=') {
        const c = isNull(av) || isNull(bv) ? (isNull(av) && isNull(bv) ? 0 : null) : cmpValues(av, bv)
        if (c == null) return n.op === '!=' // 一方为空：!= 为 true，== 为 false
        return n.op === '==' ? c === 0 : c !== 0
      }
      if (n.op === '>' || n.op === '>=' || n.op === '<' || n.op === '<=') {
        const c = cmpValues(av, bv)
        if (c == null) return false
        return n.op === '>' ? c > 0 : n.op === '>=' ? c >= 0 : n.op === '<' ? c < 0 : c <= 0
      }
      if (isNull(av) || isNull(bv)) return null
      if (n.op === '+' && (typeof av === 'string' || typeof bv === 'string')) {
        const na = toNum(av)
        const nb = toNum(bv)
        // 两边都是数字文本时才做加法，否则拼接（如 Bin + 'x'）
        if (na != null && nb != null && String(av).trim() !== '' && String(bv).trim() !== '') return na + nb
        return `${av}${bv}`
      }
      const a = toNum(av)
      const b = toNum(bv)
      if (a == null || b == null) return null
      switch (n.op) {
        case '+': return a + b
        case '-': return a - b
        case '*': return a * b
        case '/': return b === 0 ? null : a / b
        case '%': return b === 0 ? null : a % b
        default: return null
      }
    }
    case 'call':
      return evalCall(n, row)
  }
}

function evalCall(n: Extract<Node, { k: 'call' }>, row: Record<string, unknown>): ExprValue {
  if (n.name === 'if') {
    if (n.args.length !== 3) throw new ExprError('if 需要 3 个参数：if(条件, 真值, 假值)')
    return truthy(evalNode(n.args[0], row)) ? evalNode(n.args[1], row) : evalNode(n.args[2], row)
  }
  const args = n.args.map((a) => evalNode(a, row))
  switch (n.name) {
    case 'abs': {
      const v = toNum(args[0] ?? null)
      return v == null ? null : Math.abs(v)
    }
    case 'round': {
      const v = toNum(args[0] ?? null)
      const d = toNum(args[1] ?? 0) ?? 0
      if (v == null) return null
      const p = Math.pow(10, Math.max(0, Math.min(10, Math.trunc(d))))
      return Math.round(v * p) / p
    }
    case 'ceil':
    case 'floor': {
      const v = toNum(args[0] ?? null)
      if (v == null) return null
      return n.name === 'ceil' ? Math.ceil(v) : Math.floor(v)
    }
    case 'min':
    case 'max': {
      const nums = args.map(toNum).filter((x): x is number => x != null)
      if (!nums.length) return null
      return n.name === 'min' ? Math.min(...nums) : Math.max(...nums)
    }
    case 'coalesce':
      return args.find((v) => v !== null && v !== '') ?? null
    case 'concat':
      return args.map((v) => (v == null ? '' : String(v))).join('')
    case 'lower':
      return args[0] == null ? null : String(args[0]).toLowerCase()
    case 'upper':
      return args[0] == null ? null : String(args[0]).toUpperCase()
    case 'len':
      return args[0] == null ? 0 : String(args[0]).length
    default:
      throw new ExprError(`未知函数「${n.name}」`)
  }
}

export function evalCompiled(c: CompiledExpr, row: Record<string, unknown>): ExprValue {
  return evalNode(c.ast, row)
}

/** 便捷入口：编译 + 求值（每次调用都会重新解析，表格请用 compileExpression 缓存）。 */
export function evaluateExpression(src: string, row: Record<string, unknown>): ExprValue {
  return evalCompiled(compileExpression(src), row)
}
