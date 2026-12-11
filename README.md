# dsh-lsp-java

面向 AI 环境的**只读 Java 语言服务器**：实现 DSH `ctx.lsp` 需要的四个语义操作——
定义、引用、实现、悬停——外加一个文件大纲（`textDocument/documentSymbol`），
用 tree-sitter 建索引，索引全部放在工作区之外。

它不是 IntelliJ IDE 的替代品，也不做编译：没有补全、诊断、重命名、格式化、
code action、语义高亮。目标是把“AI 和代码工作区真正需要的语义导航”做小、做快、做便宜。

## 为什么

`dsh-ide-window` 原先接 JetBrains 的 `intellij-server`：安装包约 390 MB、解开 1.2 GB、
默认 2 GB 堆、需要 IDEA Ultimate 授权（未授权时每个请求返回 `-32802`），
首次索引几分钟。而 DSH 的 LSP seam 只消费 4 个操作，其中调用链还是
多次 `findReferences` 组合出来的。

本项目用一个 tree-sitter 索引 + 一层保守的名字/接收者解析，覆盖这 4 个操作；
一个约 1000 文件的 Maven 仓库冷索引约 0.7s，暖启动约 50ms，索引文件约 0.8MB。

## 与 IntelliJ LSP 的实测对比

同一台 Mac、同一个仓库 `pims-warehouse-service`（986 个 `.java`）；IntelliJ 用
`intellij-server-2027.1` 的干净临时索引，本项目用 `dsh-lsp-java@0.0.1`。

| 指标 | IntelliJ LSP | dsh-lsp-java | 差距 |
|---|---:|---:|---:|
| 安装体积 | 1.2 GB | 约 0.6 MB（tarball 约 100 KB） | 约 2100× |
| 索引体积 | 530–577 MB | 0.76 MB gzip / 7.1 MB 原始 JSON | 约 75–760× |
| 冷索引 | 27.4 s（initialize 2.2 s + ready 25.2 s） | 0.65–0.68 s | 约 40× |
| 暖启动 | 9.0 s（initialize 2.7 s + ready 6.3 s） | 51 ms | 约 175× |
| 峰值 RSS | 3.2 GB（冷）/ 932 MB（暖） | 110 MB（暖）/ 258–372 MB（查询后） | 约 3–29× |
| 查询 RPC 中位 | 18–41 ms（见下） | 0–3 ms；首次定义 13 ms | 约 10–20× |
| 索引文件数 | 95,412（含 Maven sources jar） | 986（仅工作区 `.java`） | — |
| 授权 | 付费（本机测试时剩 21 天） | 无 | — |

已有的 IntelliJ 工作区缓存也印证了量级：`tiangong-tk-order`（1166 文件）890 MB，
`pims-manufacturing`（430 文件）1.0 GB。

### 怎么读这张表

- **不是同一口径**：IntelliJ 把 Maven 依赖的 `*-sources.jar` 也拆进索引（日志
  `Updated 95412 files`），保存完整 PSI、类型和引用索引；本项目只存 986 个工作区
  声明，外部源码在查询时按需读 jar。所以 75–760× 的体积差距里，一部分来自“少做”。
- **冷索引**：IntelliJ 的 `ready` 是索引刷盘；Maven 导入在暖启动日志里约 7.8 s 完成，
  冷启动还包含依赖下载。本项目 0.65 s 是 986 个文件解析 + gzip 落盘的全部时间。
- **查询延迟**：本项目是进程内服务层耗时，走 `dsh-lsp-stdio` 的 JSON-RPC 再加
  约 1–2 ms。IntelliJ 是 JSON-RPC 往返；这次 headless 运行里跨文件查询返回空
  （项目模型未完全就绪），所以 18–41 ms 只是**空结果的往返下限**，不是有效结果的
  公平对比；同文件 `documentSymbol`（30 ms）和声明 `hover`（23 ms）是有效结果。
- **功能覆盖**：IntelliJ 是编译级 Java/Kotlin 模型，带诊断、补全、重构、Spring 等；
  本项目只做 4 个只读操作，不做编译，精度是启发式的。这张表比较的是“完成同样 4 个
  导航操作的成本”，不是功能全集。

完整记录、查询用例与复现脚本见 [docs/evaluation.md](docs/evaluation.md)；
对照工具：[compare-intellij.py](https://github.com/simons-jiang/dsh-lsp-java/blob/main/tools/compare-intellij.py)、
[compare-ours.mjs](https://github.com/simons-jiang/dsh-lsp-java/blob/main/tools/compare-ours.mjs)。

## 四个操作

| 操作 | LSP 方法 | 说明 |
|---|---|---|
| `goToDefinition` | `textDocument/definition` | 类型 / 方法 / 构造器 / 字段 / 局部变量 / 参数 / 枚举常量 / 注解 / import |
| `findReferences` | `textDocument/references` | 恒含声明；接口方法与实现方法按 override 契约合并；Lombok 访问器调用算字段引用 |
| `goToImplementation` | `textDocument/implementation` | 接口 → 工作区实现类；方法 → 子类型中的 override |
| `hover` | `textDocument/hover` | Java 签名 + owner FQN + javadoc，Markdown |

`findReferences` 的 `context.includeDeclaration` 恒为 true（DSH 的 seam 契约）。

## 架构

![dsh-lsp-java 架构](docs/diagrams/architecture.svg)

矢量源文件 [architecture.svg](docs/diagrams/architecture.svg)｜2x 位图 [architecture.png](docs/diagrams/architecture.png)。

图分三层，箭头上的 ①–④ 就是一次查询的真实路径：

| 层 | 角色 | 关键约束 |
|---|---|---|
| **DSH 宿主** | `dsh-tool-lsp`（`lsp` 工具）→ ① `ctx.lsp.query()` → `dsh-lsp` 按 `.java` 路由 → ② `dsh-lsp-stdio` | 每工作区一实例、工作区串行队列、临时打开（`didOpen` → 请求 → `didClose`）；它不理解 Java |
| **子进程**（本仓库） | ③ `spawn node dsh-lsp-java.mjs --stdio` → ④ `initialize` → `main.mjs` → `service.mjs`（后台 `warmUp()`）→ `index/` · `resolve/` · `jar/` | 查询侧 `await state.ready`；外部类型只在工作区未命中 FQN 时才去 jar 里找 |
| **磁盘** | 工作区 `*.java`（只读）、`<DSH_HOME>` 下的索引目录（可写）、`~/.m2` 的 `*-sources.jar`（只读） | 索引、jar 源码镜像全部落在工作区外——**工作区零写入** |

启动代价：冷启动（全量 parse + `buildMaps` + gzip 落盘）986 文件约 650 ms；
暖启动（gunzip + 反序列化）约 51 ms。每条路径都有硬上限：`maxFileBytes` 2 MB、
`maxResults` 1000、`sourceJarBudget`（默认 1200）、AST 缓存 64 个文件、引用查询 deadline。

## 它怎么工作

上图是组件与调用路径，这里再展开单次处理的数据流：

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

## 安装

`dsh-lsp-java` 是标准的 stdio LSP 服务器，不是 DSH 插件。安装分两件事：**装服务器**，
再让 DSH 的 `@deepseek-ai/dsh-lsp-stdio` **启动它**。要求 Node.js >= 20（DSH 自带 24.x 即可）。

### 1. 装服务器

已发布到 npm：

```bash
npm install -g dsh-lsp-java@0.0.1
SERVER="$(npm root -g)/dsh-lsp-java/bin/dsh-lsp-java.mjs"
NODE="$(command -v node)"          # 必须绝对路径：GUI 的 PATH 往往只有 /usr/bin:/bin
```

不想污染全局就装到用户目录（免 sudo）：

```bash
npm install --prefix "$HOME/.local/lib/dsh-lsp" dsh-lsp-java@0.0.1
SERVER="$HOME/.local/lib/dsh-lsp/node_modules/dsh-lsp-java/bin/dsh-lsp-java.mjs"
```

离线分发：`npm pack dsh-lsp-java@0.0.1` 得到 tarball，发给对方后用
`npm install -g ./dsh-lsp-java-0.0.1.tgz`（同样可以配 `--prefix`）安装；源码方式要先
`pnpm install --prod`，只拷 `src/` 会缺运行依赖。

### 2. 在 DSH profile 里挂上

编辑 `~/.dsh/profiles/desktop/cordis.patch.yml`（GUI 用 `desktop`，其它 profile 换目录）。

**还没挂过 lsp**——加一段 `insert`：

```yaml
- insert:
    - id: lsp
      name: "@deepseek-ai/dsh-lsp"
    - id: lsp-stdio
      name: "@deepseek-ai/dsh-lsp-stdio"
      config:
        servers:
          java:
            command: /absolute/path/to/node
            extensionToLanguage:
              ".java": java
            args:
              - /absolute/path/to/dsh-lsp-java/bin/dsh-lsp-java.mjs
              - --stdio
            initializationOptions:
              indexDir: /absolute/path/to/.dsh/lsp-data/dsh-lsp-java
            maxDocumentBytes: 4000000
    - id: tool-lsp
      name: "@deepseek-ai/dsh-tool-lsp"
```

**已经挂着 lsp-stdio**（例如原来接 `intellij-server`）——不要重复 `insert`，按 id 覆盖：

```yaml
- id: lsp-stdio
  config:
    servers:
      java:
        command: /absolute/path/to/node
        extensionToLanguage:
          ".java": java
        args:
          - /absolute/path/to/dsh-lsp-java/bin/dsh-lsp-java.mjs
          - --stdio
        maxDocumentBytes: 4000000
```

要点：

- `command` 和 `args[0]` 必须是**绝对路径**：DSH 直接 `spawn`，不经过 shell，`~`、`$VAR` 不会展开。
- `command` 用 DSH 自带的 Node 最稳：`~/.dsh/dsh-runtimes/*/dependencies/node/bin/node`。
- `dsh-lsp` / `dsh-lsp-stdio` / `dsh-tool-lsp` 的版本要与 DSH 本体一致（这一代是 `0.2.2-rc.5`）。
- `indexDir` 可省略，默认 `${DSH_HOME:-~/.dsh}/lsp-data/dsh-lsp-java`；写了必须是绝对路径，
  且不能落在工作区内（服务器会拒绝并回退）。
- `tool-lsp` 决定 agent 能否调用 `lsp` 工具；只做 IDE 窗口导航可以不装。
- 原来的 IntelliJ 参数（`--eula`、`--system-path`、`--data-sharing`、`--log-level`）全部删掉。

### 3. 完全重启 DSH

patch 只在启动时加载：**完全退出应用再打开**，不是刷新页面。

### 4. 验证

- 打开 Java 工作区，双击方法调用 / `⌘+单击`；`@Data` 类的 getter 调用应跳到字段。
- stderr 应出现 `initialized root=... indexDir=...`、`indexed N Java files`（或 `loaded index: ...`）。
- 索引在 `~/.dsh/lsp-data/dsh-lsp-java`；工作区里不应出现 `.project` / `.classpath` / `.settings`
  或任何索引文件。

### 卸载

从 `cordis.patch.yml` 删掉对应段并完全重启，然后：

```bash
npm uninstall -g dsh-lsp-java
rm -rf ~/.dsh/lsp-data/dsh-lsp-java
```

tarball 分发、Windows 路径、常见报错（`spawn ... ENOENT`、`Cannot find module`、
`-32802`）见 [docs/install.md](docs/install.md)；本机从 IntelliJ 换过来的完整记录见
[docs/dsh-integration.md](docs/dsh-integration.md)。

## 本地运行与测试

```bash
pnpm install
npm test
node bin/dsh-lsp-java.mjs --stdio
```

## 配置

`initializationOptions` 由 `dsh-lsp-stdio` 在启动服务器时传入（写在上面的 `servers.java` 下），
所有键都可省略：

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
docs/                      集成与评测记录、架构图（docs/diagrams/）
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
