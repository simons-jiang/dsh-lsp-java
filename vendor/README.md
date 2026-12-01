# vendor/

## `tree-sitter-java.wasm`

- 来源：`tree-sitter-wasms@0.1.13` 的 `out/tree-sitter-java.wasm`
- 版本：0.1.13（2024 年发布，ABI 14）
- SHA-256：`637aac4415fb39a211a4f4292d63c66b5ce9c32fa2cd35464af4f681d91b9a1f`
- 许可：`tree-sitter-wasms` 为 Unlicense（见 `tree-sitter-wasms.LICENSE`）；tree-sitter-java 语法为 MIT。

### 为什么要 vendor 而不是依赖整个包

`tree-sitter-wasms` 解压后约 52 MB（包含全部语言）。服务器只需要 Java 一个语法，
所以把 430 KB 的 wasm 提交进来，运行时不再依赖该包。

### 版本锁

`web-tree-sitter` **固定为 `0.25.0`**。0.27 的加载器要求 wasm 带 `dylink`
段，会拒绝这个 0.1.13 的语法；0.25 用 `Language.load(Uint8Array)` 可以正常加载 ABI 14。
升级 `web-tree-sitter` 前必须重新生成或替换 wasm，并跑 `npm test`。
