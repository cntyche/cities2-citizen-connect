<p align="center">
  <img src="docs/assets/hero.svg" width="100%" alt="Citizen Connect — City life, in focus." />
</p>

<h1 align="center">市民通 · Citizen Connect</h1>

<p align="center">
  <strong>你的城市有十万人。你认识其中的谁？</strong><br />
  从一条微谈，走进一个家庭，再看懂整座城市。
</p>

你刚规划好一片新区，人口在涨，账面也好看。这时，一条关于房租的微谈让你停住了。

**发帖的人住在哪？他和谁组成了家庭？那栋楼里，还有怎样的生活？**

在市民通里，沿着这条微谈点下去：看看作者的档案，找到他的家人、住所和工作单位；再把地图、租金记录与城市日报放在一起，看看这段日常背后的城市变化。

**市民通是《都市：天际线 II》的本地城市生活观察站。** 只读 Mod 把游戏中的观测送到本地网页，让市民、家庭、建筑和城市指标连在一起。你负责建城，也可以停下来，认识住在里面的人。

<p align="center">
  <img src="docs/assets/stack.svg" width="640" alt="Node.js 22.5+ · SQLite WAL · Collector 0.5.0 · Protocol v4 · Optional AI" />
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="#功能亮点">功能亮点</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#工作原理">工作原理</a> ·
  <a href="docs/INSTALLATION.md">安装配置</a> ·
  <a href="docs/API.md">API 文档</a>
</p>

---

> **开发版本** · Backend **0.4.0** / Collector **0.5.0** / 采集协议 **v4**。界面以中文为主。采集按游戏时间分批执行，页面展示最近观测及其数据质量；实际游戏兼容性与采集开销需要在目标环境验证。

## 功能亮点

| | 你可以做什么 |
| :--- | :--- |
| **💬 城市微谈** | 浏览游戏微谈、相关人物和评论；可选 AI 增强有事实依据的内容。 |
| **🏘️ 市民与家庭** | 查看分层随机抽样档案、家庭成员、住所与工作关系，区分样本和额外采集。 |
| **🏢 建筑与经营** | 以建筑为入口查看企业、住户、租金、地价与关联道路。 |
| **🗺️ 平面地图** | 按类别、行政区和名称筛选，定位建筑、道路并跳转到档案。 |
| **📈 日报与趋势** | 阅读城市日报、指标历史、排行榜和有数据条件约束的预测。 |
| **🔎 可追溯观测** | 保留名称历史、时间线、观测帧、来源证据和运行诊断。 |

### 为长时间观察城市设计

- **只读游戏采集**：通过游戏时间调度和预算内分片读取组织采集。
- **本地保存**：Node.js 内置 SQLite，WAL 读视图与独立写入 worker 协同工作。
- **清晰的数据范围**：样本居民、额外采集、缺失值与历史观测都有明确标记。
- **可选 AI**：未配置 AI 时仍可采集、浏览档案并生成数值日报；启用后会将任务上下文发送至你配置的服务。

## 快速开始

### 1. 启动本地应用

需要 **Node.js 22.5+**；后端使用 Node.js 内置模块，无需安装 npm 第三方依赖。

```bash
git clone https://github.com/cntyche/cities2-citizen-connect.git
cd cities2-citizen-connect
npm start
```

在浏览器打开 `http://127.0.0.1:3210`。首次启动会创建 `data/skyline.db`；游戏连接前，页面会等待采集数据。

<details>
<summary><strong>使用 Docker 启动</strong></summary>

```bash
docker compose up -d --build
```

浏览器地址相同，数据保存在宿主机的 `data/` 中。停止服务：

```bash
docker compose down
```

</details>

### 2. 编译并安装游戏 Mod

在 Windows 上准备 **Visual Studio Build Tools 2022 / MSBuild** 和 **.NET Framework 4.8 Developer Pack**，然后在项目根目录运行：

```powershell
$env:CS2_GAME_DIR = Read-Host '请输入 Cities Skylines II 游戏安装目录'
npm run build:mod

# 关闭游戏后安装
powershell -NoProfile -ExecutionPolicy Bypass -File tools/deploy-local-mod.ps1
```

启动后端，再启动游戏并加载城市。采集器默认连接 `http://127.0.0.1:3210`。编译产物位于 `artifacts/mod/`，安装脚本会归档原有 DLL。详见 [安装配置](docs/INSTALLATION.md) 与 [Mod 使用说明](mod/README.md)。

### 3. 按需启用 AI

```powershell
Copy-Item ai.env.example ai.env
```

编辑 `ai.env`，填写 `OPENAI_API_KEY`、`OPENAI_BASE_URL` 和 `OPENAI_MODEL`，然后重启后端。Docker 使用 `.env.example` 创建 `.env`。这两类本地配置均已加入 Git 忽略规则，详见 [配置说明](docs/INSTALLATION.md#ai)。

## 工作原理

```mermaid
flowchart LR
    Game[Cities: Skylines II] --> Mod[只读 C# 采集器]
    Mod -->|gzip / HTTP · v4| API[本地 Node.js API]
    API --> Writer[独立写入 Worker]
    Writer --> DB[(SQLite / WAL)]
    DB --> API
    API -->|HTTP / SSE| Web[市民通网页]
    Writer -. 可选任务上下文 .-> AI[配置的 AI 服务]
    AI -. 内容结果 .-> Writer
```

采集器按城市、建筑、家庭、租户、道路和地图领域组织读取，通过独立页面发送观测。后端校验协议、分配城市与时间线身份、提交数据，再计算派生内容。网页通过 API 与 SSE 获取数据和更新通知。

## 配置速览

| 设置 | 默认值 / 用途 |
| :--- | :--- |
| `PORT` | `3210`，本地后端端口 |
| `DATABASE_PATH` | `data/skyline.db`，数据库路径 |
| `CITIZEN_CONNECT_CONFIG` | `config/citizen-connect.json`，可选应用配置 |
| `CS2_GAME_DIR` | 游戏安装目录，用于编译和游戏 API 检查 |
| `GameDllPath` | 直接指定 `Game.dll`，优先于游戏目录变量 |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL` | 可选 AI 服务配置 |

原生后端默认监听 `127.0.0.1`；Docker 将容器服务映射到宿主机的 `127.0.0.1:3210`。Mod 的默认连接地址固定为 `3210`，接入游戏时请保留该端口。

## 文档与目录

| 入口 | 内容 |
| :--- | :--- |
| [安装配置](docs/INSTALLATION.md) | 环境要求、原生运行、Docker、Mod 安装和故障排查 |
| [API 参考](docs/API.md) | 采集握手、时间线、档案查询、分页、历史帧和 SSE |
| [Mod 说明](mod/README.md) | 编译入口、协议、采样与数据边界 |
| [基准工具](tools/bench/README.md) | 使用自行准备的语料进行性能与存储测量 |

```text
backend/      本地 API、Web 界面、数据存储与后台任务
mod/          Cities: Skylines II 只读采集器
contracts/    v3 / v4 JSON 协议和指标目录
config/       可提交的配置示例
tests/        后端、协议、存储和界面逻辑测试
tools/        构建、安装、诊断与基准工具
docs/         使用文档和 README 资源
```

## 开发与贡献

在项目根目录运行：

```bash
npm test
```

Windows 上配置游戏目录后，还可以执行：

```powershell
npm run test:mod
npm run build:mod
```

提交修改时，附上复现步骤、相关测试结果，以及涉及游戏采集时使用的游戏和 Mod 版本。`data/`、`artifacts/`、密钥文件和本地配置由 Git 忽略。

---

<p align="center">
  <strong>从城市的数字，走进城市的日常。</strong><br />
  <sub>Citizen Connect · Skyline Daily · Cities: Skylines II</sub>
</p>

## 星标历史

如果你也想认识自己城市里的居民，欢迎点亮一颗 ⭐，一起看市民通慢慢长大。

[![市民通星标历史折线图](docs/assets/star-history.svg)](https://github.com/cntyche/cities2-citizen-connect/stargazers)

<sub>根据 GitHub 当前星标的创建时间绘制，新增星标时自动更新；时间为北京时间（UTC+8）。</sub>
