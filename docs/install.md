# 安装 dsh-lsp-java

`dsh-lsp-java` 是一个**标准 stdio LSP 服务器**，不是 DSH 插件。安装分两件事：

1. 把服务器装到机器上（Node 包）；
2. 在 DSH profile 里让 `@deepseek-ai/dsh-lsp-stdio` 启动它。

> 已发布到 npm：`dsh-lsp-java@0.0.1`。推荐直接 `npm install -g dsh-lsp-java@0.0.1`；
> 也可以使用 `npm pack` 生成的 tarball 或源码。

## 0. 前提

- DSH 0.2.2-rc.5 或与你的 DSH 版本一致的 `dsh-lsp` / `dsh-lsp-stdio`。
- Node.js >= 20（DSH 自带 24.x，可直接用）。
- 一个 Java 工作区；可选 Maven 本地仓库（默认自动检测 `~/.m2`）。

## 1. 安装服务器

### 方式 A：tarball（离线/内部分发）

在任意目录执行 `npm pack dsh-lsp-java@0.0.1`，得到 `dsh-lsp-java-0.0.1.tgz`，发给对方，然后：

```bash
# 全局装（可能需要 sudo，取决于 npm prefix）
npm install -g ./dsh-lsp-java-0.0.1.tgz

# 或者装到用户目录，避免 sudo
mkdir -p "$HOME/.local/lib/dsh-lsp"
npm install --prefix "$HOME/.local/lib/dsh-lsp" ./dsh-lsp-java-0.0.1.tgz
```

安装后找到**绝对路径**：

```bash
# 全局
SERVER="$(npm root -g)/dsh-lsp-java/bin/dsh-lsp-java.mjs"

# 用户目录
SERVER="$HOME/.local/lib/dsh-lsp/node_modules/dsh-lsp-java/bin/dsh-lsp-java.mjs"

# Node 也用绝对路径；GUI 的 PATH 往往很短
NODE="$(command -v node)"
# 如果没有 node，用 DSH 自带的（路径按安装版本可能不同）
NODE="$HOME/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node"

echo "$NODE"; echo "$SERVER"
```

### 方式 B：npm（推荐）

```bash
npm install -g dsh-lsp-java@0.0.1
SERVER="$(npm root -g)/dsh-lsp-java/bin/dsh-lsp-java.mjs"
```

### 方式 C：源码

```bash
git clone <这个仓库> dsh-lsp-java
cd dsh-lsp-java
pnpm install --prod          # 或 npm install --omit=dev
SERVER="$PWD/bin/dsh-lsp-java.mjs"
NODE="$(command -v node)"
```

> `pnpm install --prod` 会装 `vscode-languageserver`、`web-tree-sitter` 等运行依赖。
> 只拷 `src/` 不装依赖会报 `Cannot find module`。

## 2. 安装 DSH 侧插件

`@deepseek-ai/dsh-lsp`、`@deepseek-ai/dsh-lsp-stdio`、`@deepseek-ai/dsh-tool-lsp`
是 DSH 插件，版本必须和 DSH 本体一致（示例用 0.2.2-rc.5）。

先检查 profile 里有没有：

```bash
cd ~/.dsh/profiles/desktop
ls node_modules/@deepseek-ai/ | grep -E 'dsh-lsp$|dsh-lsp-stdio|dsh-tool-lsp'
```

缺哪个补哪个（用 DSH 自带的 pnpm，避免 store 不一致）：

```bash
cd ~/.dsh/profiles/desktop
NODE="$HOME/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node"
PNPM="$HOME/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.cjs"

"$NODE" "$PNPM" add \
  @deepseek-ai/dsh-lsp@0.2.2-rc.5 \
  @deepseek-ai/dsh-lsp-stdio@0.2.2-rc.5 \
  @deepseek-ai/dsh-tool-lsp@0.2.2-rc.5
```

- `dsh-tool-lsp` 是给 agent 的 `lsp` 工具用的，可选；不装也能用 IDE 窗口的导航。
- 如果 profile 的 `package.json` 已经有这些包，跳过。

## 3. 改 profile 的 `cordis.patch.yml`

文件：`~/.dsh/profiles/desktop/cordis.patch.yml`（GUI 用 `desktop`；其它 profile 换目录）。

### 情况 A：profile 还没有 lsp / lsp-stdio

在顶层数组里加：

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
              mavenRepo: /absolute/path/to/.m2/repository
            maxDocumentBytes: 4000000
    - id: tool-lsp
      name: "@deepseek-ai/dsh-tool-lsp"
```

### 情况 B：profile 已经挂着 lsp-stdio（例如现在用 IntelliJ 的）

不要重复 `insert`，直接用 id 覆盖 `servers.java`：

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
        initializationOptions:
          indexDir: /absolute/path/to/.dsh/lsp-data/dsh-lsp-java
          mavenRepo: /absolute/path/to/.m2/repository
        maxDocumentBytes: 4000000
```

原来的 IntelliJ 参数（`--eula`、`--system-path`、`--data-sharing`、`--log-level`）
全部删掉；`command` 不再是 `intellij-server`。

### 路径要点

- `command` 必须是**绝对路径**，指向 `node`；`args[0]` 必须是**绝对路径**，指向
  `bin/dsh-lsp-java.mjs`。DSH 直接用 `spawn`，不经过 shell，`~` 和环境变量不会展开。
- 不要写 `command: dsh-lsp-java` 然后指望 GUI 的 PATH——macOS 从 Finder 启动的 GUI
  PATH 常常只有 `/usr/bin:/bin:/usr/sbin:/sbin`。
- `indexDir` 可省略，默认是 `${DSH_HOME:-~/.dsh}/lsp-data/dsh-lsp-java`。
  如果写，必须是**绝对路径**，且不能落在工作区里面（服务器会拒绝并回退）。
- `mavenRepo` 可省略，默认自动读 `~/.m2/settings.xml` / `~/.m2/repository`；
  自定义仓库才需要写。
- `initializationOptions` 还可以加 `maxResults`、`maxFileBytes`、`excludes`，
  一般不用动。
- `maxDocumentBytes: 4000000` 是 `dsh-lsp-stdio` 的单文件上限；本服务器默认只解析
  2 MB 的文件（`maxFileBytes`），超大文件会被跳过。

## 4. 完全重启 DSH

profile 的 patch 在启动时加载。**完全退出应用再打开**，不是刷新页面。

## 5. 验证

- 打开 Java 工作区，双击方法调用 / `⌘+单击` / `⌥+单击`。
- 打开 `@Data` 类的 getter 调用，确认跳到字段。
- 让 agent 调 `lsp` 工具（装了 `dsh-tool-lsp` 才有）。
- 看 `dsh-lsp-stdio` 的 stderr：
  - `initialized root=... indexDir=...`
  - `indexed N Java files` 或 `loaded index: N Java files`
  - `Maven sources repository: ...`

索引应在：

```bash
find ~/.dsh/lsp-data/dsh-lsp-java -maxdepth 2 -type f
```

工作区里不应出现 `.project` / `.classpath` / `.settings` / 索引文件。

## 6. 卸载

1. 从 `cordis.patch.yml` 删掉对应的 `insert` 或 `lsp-stdio` 覆盖段。
2. 完全重启 DSH。
3. 删服务器：
   ```bash
   npm uninstall -g dsh-lsp-java
   # 或
   rm -rf "$HOME/.local/lib/dsh-lsp"
   ```
4. 删索引：
   ```bash
   rm -rf ~/.dsh/lsp-data/dsh-lsp-java
   ```
5. 如果装了 `dsh-tool-lsp` 且不再需要，删掉它和对应的 patch 条目。

## 7. 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| `spawn ... ENOENT` | `command` 或 `args[0]` 不是绝对路径；用 `echo "$NODE"` / `echo "$SERVER"` 核对 |
| `Cannot find module 'vscode-languageserver'` | 服务器依赖没装；在包目录或安装 prefix 跑 `npm install`，不要只拷 `src/` |
| 所有查询为空 | 先看 stderr 是否 `indexed`；再确认工作区根 URI 正确 |
| 外部 SDK 跳不进去 | 本地仓库缺 `*-sources.jar`；设置 `mavenRepo`，或对该依赖执行 `mvn dependency:sources` |
| `LSP_FILE_OUTSIDE_WORKSPACE` | 从 jar 文件内部发起查询；本设计只支持“工作区 → jar”单向 |
| `-32802` | 旧的 IntelliJ 配置还在；删掉 `--eula`/`intellij-server` 相关段并重启 |
| `indexDir ... inside the workspace` | 索引目录指到了工作区；改回默认或工作区外路径 |
| Node 版本报错 | 需要 Node >= 20；用 DSH 自带 Node 24 |

## 8. Windows

- 路径可以用正斜杠：`C:/Users/<name>/.dsh/lsp-data/dsh-lsp-java`；YAML 里含空格时加引号。
- `command` 用 `C:/Program Files/nodejs/node.exe`，`args[0]` 用
  `C:/Users/<name>/AppData/Roaming/npm/node_modules/dsh-lsp-java/bin/dsh-lsp-java.mjs`
  （以 `npm root -g` 为准）。
- 目前主要在 macOS 上验证；Windows 路径已做基本处理，但还没实机跑过完整矩阵。

## 9. 隐私与安全

- 只读工作区源码和 Maven 本地仓库；只写 `indexDir`；不写工作区。
- 不跑 Maven、不执行工作区代码；Java 源码只用 tree-sitter 解析。
- 不访问网络；Maven sources 直接从本地 ZIP 读取。
- `vendor/tree-sitter-java.wasm` 的来源与 SHA-256 见 [vendor/README.md](../vendor/README.md)。

## 10. 许可

MIT。tree-sitter-java 语法为 MIT，`tree-sitter-wasms` 为 Unlicense。
