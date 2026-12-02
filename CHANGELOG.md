# CHANGELOG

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
