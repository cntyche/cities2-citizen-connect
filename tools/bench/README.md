# 基准工具 / Benchmark tools

[中文首页](../../README.md) · [English overview](../../README.en.md) · [API](../../docs/API.md)

这些工具用于测量采集回放、内容处理、API 查询和 SQLite 存储。需要 Node.js 22.5+，从项目根目录运行。语料、数据库、golden 响应和报告由使用者自行准备，输出保存到被 Git 忽略的 `artifacts/`。

These tools measure capture replay, content processing, API reads, and SQLite storage. Use Node.js 22.5+ and run from the repository root. Supply your own corpus, databases, and golden responses; write reports to Git-ignored `artifacts/`.

## 准备语料 / Prepare a corpus

```bash
node tools/bench/export-corpus.mjs --source data/skyline.db --out artifacts/bench/corpus.ndjson.gz
```

语料为 gzip NDJSON：头部包含会话信息，后续记录为采集信封。语料包含游戏观测数据，保留在本地。读取源库的工具会先复制数据库及 WAL/SHM；回放写入临时副本。

The gzip NDJSON corpus starts with a session header followed by capture envelopes. It contains game observations and belongs in local storage. Source-reading tools copy the database and WAL/SHM before opening it; replays write to temporary copies.

## 常用命令 / Common commands

```bash
node tools/bench/http-replay.mjs --corpus artifacts/bench/corpus.ndjson.gz --isolated-client --out artifacts/bench/http.json
node tools/bench/content-timing.mjs --corpus artifacts/bench/corpus.ndjson.gz --out artifacts/bench/content.json
node tools/bench/scale-replay.mjs --corpus artifacts/bench/corpus.ndjson.gz --cycles 20 --out artifacts/bench/scale.json
node tools/bench/db-size-report.mjs --db data/skyline.db
node tools/bench/runtime-report.mjs --db data/skyline.db
```

| 工具 / Tool | 测量 / Measurement |
| :--- | :--- |
| `replay-ingest.mjs` | 服务层逐批入库、事务与语句调用 / Service-level ingestion and statement counts |
| `http-replay.mjs` | HTTP 入库、状态探针、SSE、事件循环；支持独立客户端进程 / HTTP, probes, SSE, event loop, optional isolated client |
| `writer-ingest.mjs` | 文件数据库写入 worker 的 RPC 回放 / File-backed writer RPC replay |
| `content-timing.mjs` | 微谈和评论派生处理 / Post and comment processing |
| `scale-replay.mjs` | 多轮扫描的存储增长和读取耗时 / Multi-cycle storage growth and read timings |
| `day-replay.mjs` | 游戏日聚合和日报 / Daily aggregates and reports |
| `api-golden.mjs` | 录制或比较 API 响应 / Record or compare API responses |
| `db-size-report.mjs` | 表、索引、B-tree 与空间统计 / Table, index, B-tree, and space accounting |
| `runtime-report.mjs` | 心跳窗口、读取耗时、扫描与运行状态 / Heartbeat windows, read timings, scans, runtime state |
| `archive-ratio.mjs`、`raw-pack.mjs` | 压缩与原始包冷存 / Compression and raw-capture archiving |
| `corpus-to-v4.mjs` | v3 到 v4 的协议转换和重新分页 / v3-to-v4 conversion and repaging |
| `verify-*.mjs` | 使用显式语料、golden 或保留临时库验证结果 / Verify supplied corpora, goldens, or retained temporary fixtures |

临时文件保留在系统临时目录的 `citizen-connect/` 下，工具结束时会输出位置。跨平台运行应显式传入输入和输出路径。

Temporary files are retained under `citizen-connect/` in the system temporary directory; tools print their locations. Pass explicit input and output paths when running across environments.

## 解读结果 / Interpreting results

比较时使用相同机器、运行时、语料、事务设置和测量模式。`--isolated-client` 与共进程 HTTP 回放的口径不同；心跳窗口分位数和原始逐帧分位数的口径也不同。语料转换会改变数据形态，比较时应保留所用协议和分页参数。

Compare results on the same machine, runtime, corpus, transaction settings, and measurement mode. Isolated-client and shared-process HTTP timings measure different workloads. Heartbeat-window and raw-frame percentiles also differ. Record protocol and pagination settings when comparing converted corpora.
