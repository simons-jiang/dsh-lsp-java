# 真实仓库评测记录

对象：`~/Documents/workspace/pims-warehouse-service`（986 个 `.java`，其中 705 个文件含 Lombok）。
测试方式：直接调用 `buildIndex` + `ContextStore` + `resolveDefinition/resolveReferences`，
不经过 DSH UI；结果位置用目标文件的那一行文本核对。

## 规模与性能

| 指标 | 结果 |
|---|---|
| 冷索引（986 文件） | 649–675 ms |
| 暖启动（加载 index.json.gz） | 51 ms |
| 索引文件 | 793 KB（`index.json.gz`） |
| RSS（建索引后） | 约 150–235 MB |
| 暖启动后 RSS | 约 110 MB |
| 外部 sources jar 首次查找 | 108–332 ms（1932 个 jar，按 mtime 新→旧，命中即停） |
| 外部字段引用（8 处） | 1.3 s（首轮，含外部类型加载） |

## 抽测用例

| # | 查询 | 结果 |
|---|---|---|
| 1 | `ProductWarehouseStockController` 里 `productWarehouseStockService.fixDefectiveStock(req)` 的定义 | `ProductWarehouseStockService.java:79` 接口方法 |
| 2 | 同一调用的实现 | `ProductWarehouseStockServiceImpl.java:438` |
| 3 | 该接口方法声明的引用 | 声明 + controller 调用，25 ms |
| 4 | `jstAllocateKcUploadConfig.getGoCoId()`（Lombok，无手写 getter） | `JstAllocateKcUploadConfig.java:20 private Integer goCoId;` |
| 5 | `jstOtherInOutSaveReq.getWarehouse().getWarehouseCode()`（链式） | `Warehouse.java:53 private String warehouseCode;` |
| 6 | `StockHandleTypeEnum.ADD_AVAILABLE_ADD_QUANTITY` | `StockHandleTypeEnum.java:16` 枚举常量 |
| 7 | `MyAssert.notEmpty(stocks, "…")` | 两个 varargs 重载都返回（已知限制，见下） |
| 8 | `new SkuQueryReq()`（外部 SDK） | sources jar 镜像 `SkuQueryReq.java:13`，332 ms |
| 9 | `BaseSkuResp resp = …`（外部 SDK） | `BaseSkuResp.java:15`，108 ms |
| 10 | `resp.getBarcode()`（外部 Lombok） | `BaseSkuResp.java:21 private String barcode;`，缓存后 0 ms |
| 11 | `getBarcode` 的引用 | 外部声明 + 7 个工作区调用点，1.3 s |
| 12 | `SkuQueryReq` 类型引用 | 外部声明 + 6 个工作区使用点，156 ms |

## 夹具测试

`npm test` 当前 36 项，覆盖：

- 解析：包/import/类型/成员/javadoc/记录组件/枚举/注解/嵌套类型/静态 import；
- 定义：字段、局部变量、参数、类型、构造器、枚举常量、注解、注解属性、嵌套类型、
  静态 import、Lombok 访问器、record 组件、泛型容器链；
- 实现：接口方法声明与调用；
- 引用：方法、类型、字段、局部变量、枚举常量、record 组件、外部声明；
- 协议 e2e：握手、能力、四个操作、索引落盘、工作区零写入；
- 外部源码：测试内生成 `-sources.jar`，验证 ZIP 读取、镜像路径、定义/悬停/引用。

## 已知精度缺口

1. **重载**：只按实参个数区分。同名同 arity 的方法会返回多个候选
   （例如 `MyAssert.notEmpty(Collection<?>, String...)` 与 `notEmpty(Object[], String...)`）。
   UI 会弹选择；agent 会看到多个位置。
2. **泛型**：只做 `List/Set/Optional/Map/Stream/Iterator` 的一层替换；
   更深层的 `map/filter` 链式推断、泛型方法返回 `T` 不做。
3. **注解处理**：不跑 Lombok/MapStruct，只按字段名合成了 JavaBeans 访问器；
   `@Builder`、`@Slf4j` 的 `log`、`@RequiredArgsConstructor` 的构造器不合成。
4. **外部源码**：只查 `*-sources.jar`；没有 sources 的依赖查不到。不能从 jar 文件内部
   发起 references/implementation（`dsh-lsp-stdio` 的工作区边界）。
5. **同名类型**：不同 jar 里有同名类时，按出现顺序先命中的那个可能被缓存；
   工作区内的引用解析仍按 import/同包优先，不会把同名工作区类型弄混。
6. **匿名类 / 局部类**：没有进入索引；在匿名类内部发起的查询可能退化为空结果。

这些缺口都遵循“宁少勿错”：返回空让文本兜底，而不是返回错误位置。

## 与 IntelliJ Language Server 对照（同一仓库）

对象：`pims-warehouse-service`（986 个 `.java`）。IntelliJ 用 `intellij-server-2027.1`、
有效授权、临时干净 `indexDir` 跑一次冷索引，再用同一索引跑一次暖启动；本项目用
`buildIndex` + `createService` 同一仓库测量。两边都是 macOS、同一台机器。

| 指标 | IntelliJ Language Server | dsh-lsp-java | 差距 |
|---|---|---|---|
| 安装体积 | 1.2 GB（`lib` 552 MB + JBR 172 MB） | 571 KB（tar 包 95.5 KB） | 约 2100× |
| 索引体积 | 530–577 MB（RocksDB） | 0.76 MB gzip / 7.1 MB 原始 JSON | 约 75–760× |
| 冷索引 | initialize 2.2 s + ready 25.2 s = 27.4 s | 0.65–0.68 s | 约 40× |
| 暖启动 | initialize 2.7 s + ready 6.3 s = 9.0 s | 51 ms | 约 175× |
| 峰值 RSS | 3.2 GB（冷）/ 932 MB（暖） | 110 MB（暖）/ 258–372 MB（查询后） | 约 3–29× |
| 查询 RPC（中位） | 18–41 ms（见下方说明） | 0–3 ms；首次定义 13 ms | 约 10–20× |
| 索引文件数 | 95,412（含 Maven `*-sources.jar`） | 986（仅工作区 `.java`） | — |
| 授权 | 付费（本机剩 21 天） | 无 | — |

已有的 IntelliJ 工作区缓存也印证了量级：`tiangong-tk-order`（1166 文件）890 MB，
`pims-manufacturing`（430 文件）1.0 GB；本项目同规模仓库 0.76 MB。

### 怎么读这张表

- **索引体积不是同一口径**：IntelliJ 把 Maven 依赖的 sources jar 也拆进索引
  （日志 `Updated 95412 files`），并保存完整 PSI/类型/引用索引；本项目只存 986 个工作区
  声明，外部源码在查询时按需读 jar。所以 75–760× 的差距里，一部分是“少做”换来的。
- **冷索引时间**：IntelliJ 的 `ready` 是索引刷盘；Maven 导入在暖启动日志里约 7.8 s
  完成，冷启动还包含依赖下载。也就是说“能开始查”约 25 s，“项目模型完整”还要更久。
  本项目 0.65 s 是 986 个文件解析 + gzip 落盘的全部时间。
- **查询延迟的口径**：本项目是进程内服务层耗时；走 `dsh-lsp-stdio` 的 JSON-RPC 再加
  约 1–2 ms。IntelliJ 是 JSON-RPC 往返，且这次 headless 运行里跨文件查询返回空
  （项目模型未完全就绪），所以 18–41 ms 只是**空结果的往返下限**，不是“有效结果”的
  公平对比；同文件的 `documentSymbol`（30 ms）和声明 `hover`（23 ms）是有效结果。
  即便如此，IntelliJ 的往返也稳定在几十毫秒量级，本项目是毫秒以内。
- **内存**：IntelliJ 冷启动峰值 3.2 GB 包含 Maven 导入/sources jar 索引；暖启动 932 MB。
  本项目 110 MB 暖启动、查询后 258–372 MB（Node 进程）。IntelliJ 默认 `-Xmx2048m`，
  实际 RSS 会超过堆上限。
- **功能覆盖**：IntelliJ 是编译级 Java/Kotlin 模型，带诊断、补全、重构、Spring 等；
  本项目只做 4 个只读操作，不做编译，精度是启发式的。这张表比较的是“完成同样 4 个
  导航操作的成本”，不是功能全集。

复现脚本：

```bash
# IntelliJ：冷索引 + 查询（会写 /tmp/ij-compare，不动工作区）
python3 tools/compare-intellij.py /Users/simon/Documents/workspace/pims-warehouse-service

# 本项目：同一批用例
node tools/compare-ours.mjs /Users/simon/Documents/workspace/pims-warehouse-service /tmp/dsh-lsp-perf
```
