# CHANGELOG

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
