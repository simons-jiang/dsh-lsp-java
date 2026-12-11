# CHANGELOG

## 0.0.4

- 扁平大纲新增 `selectionLine` / `selectionCharacter`：符号范围包含注解与修饰符
  （`@PostMapping` 在方法签名上一行），归属判断用 `startLine`，**跳转目标**用
  `selectionLine`（名字所在行）。调用方点击「方法」分组时落在签名行而不是注解行。

## 0.0.3

- **新增文件大纲**：`textDocument/documentSymbol` 返回类/接口/枚举/record/注解、方法、
  构造器、字段、枚举常量与初始化块（`static {}` / `{}`）的层级符号，位置是 UTF-16。
- **新增纯函数导出**：`dsh-lsp-java/symbols` 导出 `symbolsOfSource` / `flatSymbolsOfSource` /
  `documentSymbols` / `flatSymbols` / `prepareSymbols`。宿主想回答「这条引用属于哪个方法」
  时，可以直接按文件解析一次，不必为了一个位置再起一个语言服务器进程。
- 起因：调用方（`dsh-ide-window`）按「模块 → 包 → 类 → 方法」分组调用链时，LSP 的
  `findReferences` 只给位置、不给归属；旧实现靠正则猜归属，嵌套泛型返回类型
  （`DataResponse<PageRespVo<X>>`）会被漏掉，调用点被错误归到「字段或静态块」。

## 0.0.2

- **字段/参数的类型名被误判成声明**：`private SkuQueryReq req;` 里的 `SkuQueryReq` 以前被当成一个声明，`findReferences` 统计会漏掉它；现在只有变量名算声明，类型名正常参与解析。
- **import 语句里的类型引用不再被跳过**：`import com.example.Foo;` 里的 `Foo` 现在会计入该类型的引用结果。
- README 增加架构图（宿主 / 子进程 / 磁盘三层 + 查询链路），矢量源文件在 `docs/diagrams/`。

## 0.0.1

首个可用版本。

- 只读 Java LSP：`textDocument/definition`、`references`、`implementation`、`hover`。
- tree-sitter-java（WASM）声明索引：类型/成员/import/javadoc/名称集合；UTF-16 位置。
- 索引落在工作区外：`<indexDir>/<workspaceId>/index.json.gz`，原子写、增量刷新。
- 类型名、接收者、作用域解析；Lombok `getX/setX/isX` 与 record 组件访问器兜底。
- `List/Set/Optional/Map/Stream/Iterator` 的一层泛型替换。
- 引用：恒含声明、override 契约合并、Lombok 访问器调用算字段引用。
- Maven `*-sources.jar` 只读查找：外部类型/方法/字段的定义与悬停，源码镜像到索引目录。
- 36 项测试：解析、定义/悬停/实现/引用、协议 e2e、工作区零写入、合成 sources jar。
