# dsh-lsp-java

面向 AI 环境的**只读 Java 语言服务器**：只实现 DSH `ctx.lsp` 需要的四个操作——
定义、引用、实现、悬停——用 tree-sitter 建索引，索引全部放在工作区之外。

它不是 IntelliJ IDE 的替代品，也不做编译：没有补全、诊断、重命名、格式化、
code action、语义高亮。目标是把“AI 和代码工作区真正需要的语义导航”做小、做快、做便宜。

## 为什么

`dsh-ide-window` 原先接 JetBrains 的 `intellij-server`：安装包约 390 MB、解开 1.2 GB、
默认 2 GB 堆、需要 IDEA Ultimate 授权（未授权时每个请求返回 `-32802`），
首次索引几分钟。而 DSH 的 LSP seam 只消费 4 个操作，其中调用链还是
多次 `findReferences` 组合出来的。

本项目用一个 tree-sitter 索引 + 一层保守的名字/接收者解析，覆盖这 4 个操作；
一个约 1000 文件的 Maven 仓库冷索引约 0.7s，暖启动约 50ms，索引文件约 0.8MB。

## 四个操作

| 操作 | LSP 方法 | 说明 |
|---|---|---|
| `goToDefinition` | `textDocument/definition` | 类型 / 方法 / 构造器 / 字段 / 局部变量 / 参数 / 枚举常量 / 注解 / import |
| `findReferences` | `textDocument/references` | 恒含声明；接口方法与实现方法按 override 契约合并；Lombok 访问器调用算字段引用 |
| `goToImplementation` | `textDocument/implementation` | 接口 → 工作区实现类；方法 → 子类型中的 override |
| `hover` | `textDocument/hover` | Java 签名 + owner FQN + javadoc，Markdown |

`findReferences` 的 `context.includeDeclaration` 恒为 true（DSH 的 seam 契约）。

## 它怎么工作

```
Java 源码 ── tree-sitter-java ──> 声明记录（类型/成员/javadoc/import/名称集合）
                                      │
                                      ├─ index.json.gz（工作区声明索引）
                                      └─ 解析层：类型名 → 接收者类型 → 成员 → 位置
                                                 │
                                      Maven sources jar（可选）
```

- **索引**：按 `mtime + size` 增量刷新；1000 文件约 20–50ms 的 stat 扫描；
  `didOpen` 的全文立即覆盖当前文件。
- **类型解析**：同文件 → 单类型 import → 同包 → 通配 import → 全局唯一 → `java.lang`/外部 FQN。
- **接收者**：局部变量、参数、字段、`this`/`super`、`new`、强转、链式调用返回类型、
  静态调用、数组、`var`，以及 `List/Set/Optional/Map/Stream/Iterator` 的一层泛型替换。
- **Lombok**：`getX/setX/isX` 没有同名方法时解析到字段 `x`；record 组件访问器解析到组件。
- **外部依赖**：解析不到的工作区类型会去 Maven `*-sources.jar` 里找源码；命中后
  把源码镜像到索引目录，返回 `file://` 位置（AI 可以 `read`，UI 会走自己的 jar 标签兜底）。

## 索引位置（重要）

所有生成物都在**工作区之外**：

```
<indexDir>/<workspaceId>/
  manifest.json
  index.json.gz                 # 声明索引（约 0.8MB / 1000 文件）
  maven-sources.json.gz         # 预留
  jar-sources/<sha1(jar)>/...   # 定义跳转用的外部源码镜像
```

默认 `<indexDir>` 是 `${DSH_HOME:-~/.dsh}/lsp-data/dsh-lsp-java`。如果配置的
`indexDir` 落在工作区根内，服务器会回退到默认目录并写 stderr 警告——不会在源码树里
创建 `.project`、`.classpath`、`.settings` 或任何索引文件。

## 快速开始

要求 Node.js >= 20（DSH 自带 24.21 即可）。

```bash
pnpm install --prod
npm test
node bin/dsh-lsp-java.mjs --stdio
```

已发布到 npm：`npm install -g dsh-lsp-java@0.0.1`。通用安装（tarball、npm、源码、profile 模板）见
[docs/install.md](docs/install.md)；本机替换 IntelliJ 的记录见 [docs/dsh-integration.md](docs/dsh-integration.md)。

### `initializationOptions`

| 键 | 默认 | 说明 |
|---|---|---|
| `indexDir` | `${DSH_HOME:-~/.dsh}/lsp-data/dsh-lsp-java` | 索引根；服务器再拼 `<workspaceId>` |
| `mavenRepo` | 自动检测 | `settings.xml` 的 `<localRepository>` → `~/.m2/repository` |
| `maxResults` | `1000` | 引用结果上限 |
| `maxFileBytes` | `2000000` | 单文件解析上限 |
| `excludes` | 见 `DEFAULT_EXCLUDES` | 额外跳过的目录名 |
| `sourceJarBudget` | `1200` | 一次外部查找最多检查多少个 sources jar |

## 精度与边界

**精度优先**：接收者类型解析不出来时，不做全局同名猜测（除非工作区恰好只有一个同名方法）；
查不到就返回空，让 `dsh-ide-window` 已有的文本兜底接手，而不是把用户带到无关文件。

明确不做 / 不支持：

- Kotlin 与其它语言（首版只做 Java）。
- 编译、诊断、补全、签名帮助、重命名、格式化、code action、语义高亮、折叠、inlay hint、
  code lens、document link、workspace symbol、call hierarchy / type hierarchy 的公开 LSP 方法。
- 完整泛型推断、注解处理器、Lombok `@Builder`/`@Slf4j` 合成、MapStruct、Spring 注入模型。
- **从 jar 文件内部发起查询**：`dsh-lsp-stdio` 只允许工作区内的查询源
  （`LSP_FILE_OUTSIDE_WORKSPACE`），所以外部源码是“工作区 → jar”单向的。
- MyBatis XML 语义映射（继续由 `dsh-ide-window` 处理）。
- 重载只按实参个数区分；同名同 arity 的重载会返回多个候选。

## 目录

```
bin/dsh-lsp-java.mjs       入口（--stdio）
src/main.mjs               LSP 连接、能力、四个 handler
src/service.mjs            索引生命周期 + 操作
src/index/                 扫描、tree-sitter 解析、索引读写
src/resolve/               符号定位、类型解析、接收者、定义/引用/实现/悬停
src/jar/                   Maven 仓库定位、sources jar ZIP 读取、外部类型
vendor/tree-sitter-java.wasm
test/                      夹具 + 协议 e2e + 只读断言 + 合成 sources jar
docs/                      集成与评测记录
```

## 测试

```bash
npm test
```

覆盖：tree-sitter 解析/位置、类型/接收者/定义/悬停、实现、引用、泛型容器、枚举/record/注解/
内部类/静态 import、Maven sources jar（测试内生成 ZIP）、协议 e2e、**工作区零写入**断言。
当前 36 项。

## 许可

MIT。`vendor/tree-sitter-java.wasm` 的来源与版本锁见 [vendor/README.md](vendor/README.md)。
