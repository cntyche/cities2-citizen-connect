# API 参考 / API reference

[中文首页](../README.md) · [English overview](../README.en.md) · [安装 / Installation](INSTALLATION.md)

本文件描述当前源码接口，主要实现位于 `backend/routes/v1.js` 和 `backend/server.js`。采集字段定义见 `contracts/v3/`、`contracts/v4/` 及校验实现。

This reference describes the current routes in `backend/routes/v1.js` and `backend/server.js`. Capture fields are defined by `contracts/v3/`, `contracts/v4/`, and their validation code.

## 基础约定 / Conventions

- 默认地址 / Default origin: `http://127.0.0.1:3210`。
- JSON 请求设置 / JSON requests: `Content-Type: application/json`。
- 采集请求可使用 / Capture requests accept `Content-Encoding: gzip`。
- 请求体默认限制为解压后 **1 MiB**。 / Default decompressed body limit: **1 MiB**.
- API 面向本机运行，当前实现没有用户认证。 / Intended for local use; the current API has no user authentication.

详情响应通常为 / Typical detail response:

```json
{ "data": {}, "asOf": "2037-01-01T00:00:00.000Z", "quality": {} }
```

列表响应通常为 / Typical list response:

```json
{ "items": [], "nextCursor": null, "asOf": "2037-01-01T00:00:00.000Z", "quality": {} }
```

采集接口使用独立的确认结构。`asOf` 为响应生成时间；游戏帧和质量字段表达观测范围。

Collector endpoints use their own acknowledgement structures. `asOf` is response creation time; game frames and quality fields describe observation history.

```json
{ "error": { "code": "invalid_contract", "message": "...", "details": {} } }
```

`details` 可省略。常见错误：`404` 记录不存在，`409` 会话或身份冲突，`413` 请求过大，`422` 协议校验失败，`429` SSE 订阅达到上限，`503` 写入 worker 暂不可用。

`details` may be omitted. Common errors include missing records (`404`), session conflicts (`409`), oversized requests (`413`), contract validation (`422`), SSE limits (`429`), and unavailable writer workers (`503`).

## 状态与设置 / Status & settings

| Method | Path | 用途 / Purpose |
| :--- | :--- | :--- |
| GET | `/api/health` | 后端健康检查 / Health check |
| GET | `/api/v1/status` | 后端、采集器、游戏、队列与新鲜度 / Backend, collector, game, queues, freshness |
| GET | `/api/v1/settings` | 当前设置及 AI 配置状态 / Settings and AI connection status |
| PUT | `/api/v1/settings` | 更新分组设置对象 / Update grouped settings |
| GET | `/api/v1/runtime/metrics` | 运行、存储与任务诊断 / Runtime, storage, and job diagnostics |
| GET | `/api/v1/jobs/:id` | AI、刷新或预测任务状态 / AI, refresh, or forecast job status |
| GET | `/api/v1/archives` | 已登记数据库归档 / Registered database archives |
| POST | `/api/v1/identity/associations` | 显式关联身份 / Explicit identity association |

## 采集器 / Collector

| Method | Path | 用途 / Purpose |
| :--- | :--- | :--- |
| POST | `/api/v1/collector/hello` | 创建或恢复会话，分配城市和时间线 / Create or resume a session and bind city/timeline |
| POST | `/api/v1/collector/heartbeat` | 心跳、游戏状态与运行信息 / Heartbeat, game state, runtime information |
| POST | `/api/v1/collector/captures` | 提交采集页，接收后返回 `202` / Submit capture pages; returns `202` |
| GET | `/api/v1/collector/captures/:captureId?sessionId=...` | 查询批次状态 / Capture status |
| GET | `/api/v1/collector/requests?sessionId=...` | 获取按需读取请求 / Poll requested observations |
| POST | `/api/v1/collector/requests/:id/ack` | 确认按需请求 / Acknowledge a request |

最小握手示例 / Minimal handshake:

```json
{
  "sessionId": "00000000-0000-4000-8000-000000000001",
  "cityName": "Example City",
  "modVersion": "0.5.0",
  "supportedSchemas": [4],
  "worldLoaded": true
}
```

使用返回的 `cityKey`、`timelineId` 与相同 `sessionId` 发送后续请求。采集信封包含协议版本、消息/批次身份、分页编号、游戏日期/时间、帧范围、采集时间和领域载荷，见 [v4 信封](../contracts/v4/envelope.schema.json)。

Use the returned `cityKey` and `timelineId` with the same `sessionId`. Envelopes include schema version, message/capture IDs, part indexes, game date/time, frame range, collection timestamp, and domain payloads. See the [v4 envelope](../contracts/v4/envelope.schema.json).

v4 支持平铺几何与独立 `tenancy` 行。需要保留精度的大整数金额使用十进制字符串。重试保留原有身份和内容；冲突内容会被拒收。

v4 supports flat geometry and dedicated `tenancy` rows. Large monetary integers use decimal strings to preserve precision. Retries retain the original identifiers and payload; conflicting duplicates are rejected.

## 城市与时间线 / Cities & timelines

| Method | Path | 用途 / Purpose |
| :--- | :--- | :--- |
| GET | `/api/v1/cities` | 城市列表 / City list |
| GET | `/api/v1/cities/:cityKey/timelines` | 时间线列表 / Timeline list |

以下表格使用 / The following tables use:

```text
T = /api/v1/cities/:cityKey/timelines/:timelineId
```

ID 按 URL 路径段编码。城市与时间线必须匹配。

Encode identifiers as URL path segments. The city and timeline must belong together.

## 查询与历史 / Queries & history

| Method | Path | 用途 / Purpose |
| :--- | :--- | :--- |
| GET | `T/overview` | 城市概览 / Overview |
| GET | `T/metric-definitions` | 指标目录 / Metric definitions |
| GET | `T/metrics?keys=population,money` | 指标观测序列 / Metric observations |
| GET | `T/businesses` | 按建筑组织的经营信息 / Businesses grouped by building |
| GET | `T/citizens`、`T/households` | 居民、家庭样本 / Sampled residents and households |
| GET | `T/companies`、`T/buildings`、`T/roads`、`T/districts`、`T/transport` | 实体目录 / Entity directories |
| GET | `T/subjects/:id` | 通用档案 / Subject profile |
| GET | `T/subjects/:id/names` | 名称历史 / Name history |
| GET | `T/subjects/:id/history` | 观测历史 / Observation history |
| GET | `T/subjects/:id/activity` | 关联内容 / Related posts |
| GET | `T/subjects/:id/tenants` | 已观测租户及家庭成员 / Observed tenants and household members |
| POST | `T/subjects/:id/refresh` | 请求游戏重新读取 / Request a new game observation |
| GET | `T/map/layers` | 地图图层 / Map layers |
| GET | `T/search?q=...` | 名称搜索 / Name search |
| GET | `T/land-values` | 地价与租金 / Land values and rent |
| GET | `T/rankings/:kind` | 排行榜 / Rankings |
| GET | `T/watchlist` | 关注列表 / Watchlist |
| PUT | `T/watchlist/:id` | 设置关注状态，body: `{"enabled":true}` / Set watch state |

分类目录也支持 `/:id` 及档案子路径。排行榜类别见 `backend/services/analytics.js`。

Typed directories also support `/:id` and profile subpaths. Ranking kinds are defined in `backend/services/analytics.js`.

| Query | 含义 / Meaning |
| :--- | :--- |
| `limit` | 多数列表默认 50，上限 200；部分接口固定上限。 / Most lists default to 50, maximum 200; some endpoints have fixed limits. |
| `cursor` | 使用上一页 `nextCursor` 原值。 / Pass the previous `nextCursor` unchanged. |
| `asOfFrame` | 非负安全整数，读取指定游戏帧的历史视图。 / Non-negative safe integer selecting a historical game frame. |
| `keys`、`scopeId`、`from`、`to` | 指标筛选与日期范围。 / Metric filters and date range. |
| `scope=all` | 居民/家庭列表包含全部已观测对象。 / Include all observed residents/households. |
| `districtId`、`focusId` | 地图筛选与定位。 / Map filtering and focus. |
| `q`、`kinds` | 搜索文字及逗号分隔的实体类型。 / Search text and comma-separated entity kinds. |

档案包含观测帧、抽样和可用性信息。`null` 表示缺失或不可用，零值是有效数据。`quality.scope` 等字段表达居民样本范围。

Profiles include observed frames, sampling, and availability. `null` represents missing or unavailable values; zero remains valid data. Fields such as `quality.scope` describe sampling coverage.

## 内容与分析 / Content & analytics

| Method | Path | 用途 / Purpose |
| :--- | :--- | :--- |
| GET | `T/feed` | 微谈，支持 `sort=popular`、`kind`、`topic`、`districtId` / Feed and filters |
| GET | `T/posts/:id` | 帖子和版本 / Post and versions |
| GET | `T/posts/:id/comments` | 评论 / Comments |
| POST | `T/posts/:id/regenerate` | 重新处理内容，返回 `202` / Reprocess content |
| GET | `T/contexts/:id` | 上下文与事实证据 / Context and fact evidence |
| GET | `T/reports`、`T/reports/:gameDate` | 日报列表及详情 / Daily reports |
| POST | `T/reports/:gameDate/retry` | 重试日报 AI 任务，返回 `202` / Retry report AI job |
| GET | `T/forecasts?target=population&horizon=3` | 预测及数据条件 / Forecast and data requirements |

## SSE

`GET /api/v1/stream` 使用 `text/event-stream`，发送 `ready` / `update` 事件并保活。网页收到通知后重新查询相关资源。

`GET /api/v1/stream` uses `text/event-stream`, emits `ready` / `update` events, and keeps the connection alive. Clients query relevant resources after notifications.

```javascript
const stream = new EventSource('/api/v1/stream');
stream.addEventListener('update', event => {
  console.log(JSON.parse(event.data));
});
```

## 旧接口 / Legacy endpoints

兼容接口包括 `POST /api/snapshots`、`GET /api/cities`、`GET /api/cities/:saveId` 及其 `snapshots`、`districts`、`reports` 子路径。旧数据在显式 legacy 时间线中展示。新集成使用 `/api/v1` 与 v4 采集协议。

Compatibility routes include `POST /api/snapshots`, `GET /api/cities`, `GET /api/cities/:saveId`, and its `snapshots`, `districts`, and `reports` subpaths. Older data appears under explicit legacy timelines. Use `/api/v1` and capture protocol v4 for new integrations.
