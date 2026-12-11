import test from 'node:test'
import assert from 'node:assert/strict'
import { flatSymbolsOfSource, prepareSymbols, symbolsOfSource } from '../src/symbols.mjs'

await prepareSymbols()

/** 与宿主同一条判定：包含该行、范围最小、且是方法/构造器/初始化器/字段。 */
function enclosing(flat, line) {
  let best
  for (const symbol of flat) {
    if (line < symbol.startLine || line > symbol.endLine) continue
    if (best === undefined || symbol.endLine - symbol.startLine < best.endLine - best.startLine) best = symbol
  }
  return best
}

const CONTROLLER = `package com.example.web;

/** 单据清理。 */
@RestController
public class OrderClearingController {

    private final OrderClearingService orderClearingService;

    private static final Map<String, String> CACHE = OrderClearingService.loadCache();

    static {
        OrderClearingService.warmUp();
    }

    /**
     * 分页查询。
     */
    @PostMapping("/page")
    public DataResponse<PageRespVo<OrderClearingRecordResp>> selectPage(
            @Valid @RequestBody OrderClearingPageQuery query) {
        return DataResponse.ok(orderClearingService.selectPage(query));
    }
}
`

test('嵌套泛型 + 跨行签名的方法被识别为符号', () => {
  const symbols = symbolsOfSource(CONTROLLER)
  assert.equal(symbols.length, 1)
  const type = symbols[0]
  assert.equal(type.name, 'OrderClearingController')
  assert.equal(type.kind, 'class')
  assert.equal(type.range.start.line, 3)

  const method = type.children.find((symbol) => symbol.name === 'selectPage')
  assert.ok(method !== undefined, 'selectPage 必须是目录里的一个符号')
  assert.equal(method.kind, 'method')
  assert.equal(method.detail, 'selectPage(OrderClearingPageQuery)')
  assert.equal(method.range.start.line, 17)
  assert.equal(method.selectionRange.start.line, 18)
})

test('调用点归属：方法体里的调用属于 selectPage，不属于字段或静态块', () => {
  const flat = flatSymbolsOfSource(CONTROLLER)
  const symbol = enclosing(flat, 20)
  assert.equal(symbol?.name, 'selectPage')
  assert.equal(symbol?.kind, 'method')
})

test('字段初始化器里的调用归属到字段本身', () => {
  const flat = flatSymbolsOfSource(CONTROLLER)
  const symbol = enclosing(flat, 8)
  assert.equal(symbol?.name, 'CACHE')
  assert.equal(symbol?.kind, 'field')
  assert.equal(symbol?.detail, 'Map<String, String>')
})

test('静态块是一个独立符号，名字可读', () => {
  const flat = flatSymbolsOfSource(CONTROLLER)
  const symbol = enclosing(flat, 11)
  assert.equal(symbol?.kind, 'initializer')
  assert.equal(symbol?.name, 'static {}')
})

test('内嵌类与枚举常量', () => {
  const text = `public class Outer {
    enum Kind {
        FIRST(1), SECOND(2);
        Kind(int code) { this.code = code; }
        private final int code;
    }
    static class Inner {
        void run() { }
    }
}
`
  const flat = flatSymbolsOfSource(text)
  const names = flat.map((symbol) => `${symbol.parent}|${symbol.name}`)
  assert.ok(names.includes('Outer|Kind'))
  assert.ok(names.includes('Outer.Kind|FIRST'))
  assert.ok(names.includes('Outer.Kind|SECOND'))
  assert.ok(names.includes('Outer|Inner'))
  assert.ok(names.includes('Outer.Inner|run'))
})

test('泛型方法的类型参数与方法本身都不丢', () => {
  const text = `class Util {
    public <T> T pick(List<T> rows, int index) {
        return rows.get(index);
    }
}
`
  const flat = flatSymbolsOfSource(text)
  const method = flat.find((symbol) => symbol.name === 'pick')
  assert.ok(method !== undefined)
  assert.equal(method.kind, 'method')
  assert.equal(method.detail, 'pick(List<T>, int)')
})

test('注解类型里的元素按方法显示', () => {
  const text = `public @interface Log {
    String value();
}
`
  const flat = flatSymbolsOfSource(text)
  const method = flat.find((symbol) => symbol.name === 'value')
  assert.ok(method !== undefined)
  assert.equal(method.kind, 'method')
  assert.equal(flat[0].kind, 'annotation')
})
