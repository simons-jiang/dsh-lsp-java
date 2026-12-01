# 在 DSH 里替换 IntelliJ 的 Java 服务器

> 本文是作者本机的集成记录（绝对路径、备份文件名都是示例）；通用安装步骤见 [install.md](install.md)。

目标：让 `dsh-ide-window` 和 agent 的 `lsp` 工具走本项目的 `dsh-lsp-java`，
不再启动 `intellij-server`。

## 1. 先备份

```bash
cd ~/.dsh/profiles/desktop
cp cordis.patch.yml "cordis.patch.yml.bak-before-dsh-lsp-$(date +%Y%m%d-%H%M%S)"
cp package.json "package.json.bak-before-dsh-lsp-$(date +%Y%m%d-%H%M%S)"
```

## 2. 改 `cordis.patch.yml` 的 `servers.java`

把原来的 IntelliJ 命令替换成下面这一段（路径按本机调整）：

```yaml
- insert:
    - id: lsp
      name: "@deepseek-ai/dsh-lsp"
    - id: lsp-stdio
      name: "@deepseek-ai/dsh-lsp-stdio"
      config:
        servers:
          java:
            command: /Users/simon/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node
            extensionToLanguage:
              ".java": java
            args:
              - /Users/simon/Documents/myWorkspace/misc-workspace/dsh-lsp-java/bin/dsh-lsp-java.mjs
              - --stdio
            initializationOptions:
              indexDir: /Users/simon/.dsh/lsp-data/dsh-lsp-java
              mavenRepo: /Users/simon/.m2/repository
            maxDocumentBytes: 4000000
```

要点：

- `command` 指向 **DSH 自带的 Node**，不依赖 PATH；DSH 升级后按新版 runtime 路径更新。
- `indexDir` 是**根目录**，服务器会在其下按 workspace id 建子目录；
  不要指向工作区内部（指向内部会被拒绝并回退到默认目录）。
- `mavenRepo` 可省略，服务器会自动读 `~/.m2/settings.xml` / `~/.m2/repository`。
- 原来的 `--eula`、`--system-path` 等 IntelliJ 参数全部删掉。

## 3. 让 agent 能用 `lsp` 工具（可选）

`dsh-ide-window` 用 `ctx.lsp`；agent 侧还需要 `@deepseek-ai/dsh-tool-lsp`：

```bash
cd ~/.dsh/profiles/desktop
NODE=~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node
PNPM=~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.cjs
$NODE $PNPM add @deepseek-ai/dsh-tool-lsp@0.2.2-rc.5
```

然后在 `cordis.patch.yml` 追加：

```yaml
- insert:
    - id: tool-lsp
      name: "@deepseek-ai/dsh-tool-lsp"
```

模型看到的是四个只读操作：`goToDefinition` / `findReferences` / `goToImplementation` / `hover`，
坐标 1 基 UTF-16，默认最多渲染 100 个位置。

## 4. 完全重启 DSH

profile 的 patch 在启动时加载。**完全退出应用再打开**（不是刷新页面）。

## 5. 验证

- 进入代码工作区，双击方法调用 → 跳到声明；`⌘+单击` → 实现/调用方；`⌥+单击` → 调用链。
- 打开一个 `@Data` 类的 getter 调用 → 跳到字段。
- 让 agent 调 `lsp` 工具（例如“查这个方法的调用方”）。
- 看 stderr 日志（`dsh-lsp-stdio` 会保留尾部）：
  - `initialized root=... indexDir=...`
  - `indexed N Java files` 或 `loaded index: N Java files`
  - `Maven sources repository: ...`

索引文件应在：

```bash
find ~/.dsh/lsp-data/dsh-lsp-java -maxdepth 2 -type f
```

工作区里不应出现 `.project` / `.classpath` / `.settings` / 索引文件。

## 6. 回滚

```bash
cd ~/.dsh/profiles/desktop
cp cordis.patch.yml.bak-before-dsh-lsp-<时间戳> cordis.patch.yml
```

然后完全重启 DSH。IntelliJ 的安装目录与授权不需要动；旧配置只是不再被引用。
如果也装了 `dsh-tool-lsp` 不想保留，删掉对应 patch 条目并
`$NODE $PNPM remove @deepseek-ai/dsh-tool-lsp`。

## 7. 清缓存

```bash
rm -rf ~/.dsh/lsp-data/dsh-lsp-java
```

删掉后下次启动会全量重建（1000 文件约 0.7s）。

## 已知限制

- 外部源码只能“工作区 → jar”；从 jar 文件内部发起 references/implementation 会被
  `dsh-lsp-stdio` 的工作区边界拒绝。
- 定义跳进 jar 时返回的是索引目录下的源码镜像；`dsh-ide-window` 的工作区相对路径
  打不开它，会自动走自己的 `/dsh-ide/jar` 标签兜底。agent 可以直接 `read` 该绝对路径。
- 不跑 Maven，不解析 classpath；外部符号只查 `*-sources.jar`，没装 sources 的依赖查不到。
- 同名同 arity 的重载返回多个候选；UI 会弹选择，agent 会看到多个位置。
