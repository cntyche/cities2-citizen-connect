# 安装与配置 / Installation & configuration

[中文首页](../README.md) · [English overview](../README.en.md) · [API](API.md) · [Mod](../mod/README.md)

## 环境要求 / Requirements

| 组件 / Component | 要求 / Requirement |
| :--- | :--- |
| Backend | Node.js 22.5+，使用内置 `node:sqlite`。 / Uses built-in `node:sqlite`. |
| Web | 支持现代 JavaScript、Canvas 与 SSE 的浏览器。 / Browser with modern JavaScript, Canvas, and SSE support. |
| Mod | Windows、Cities: Skylines II、MSBuild / Visual Studio Build Tools 2022、.NET Framework 4.8 Developer Pack。 |
| Docker | 可选后端运行方式。游戏 Mod 在 Windows 上构建和安装。 / Optional backend runtime; build and install the mod on Windows. |
| AI | 可选，需要兼容 Chat Completions 的服务、密钥和模型 ID。 / Optional Chat Completions-compatible service, credentials, and model ID. |

## 本地后端 / Native backend

在项目根目录运行 / Run from the repository root:

```bash
npm start
```

打开 `http://127.0.0.1:3210`。健康检查 / Open that address; check health with:

```powershell
Invoke-RestMethod http://127.0.0.1:3210/api/health
```

Windows 后台启动辅助脚本 / Windows background starter:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/start-citizen-connect.ps1
```

脚本会等待后端就绪，并将启动日志保存到 `artifacts/runtime/`。

The starter waits for readiness and writes startup logs to `artifacts/runtime/`.

## Docker

```bash
docker compose up -d --build
docker compose ps
docker compose logs --tail 100 backend
```

容器内服务监听 `0.0.0.0:3210`，宿主机映射到 `127.0.0.1:3210`。数据库挂载到项目的 `data/`。停止服务使用 `docker compose down`。

The service listens on `0.0.0.0:3210` inside the container and maps to `127.0.0.1:3210` on the host. Data persists in the project's `data/` directory. Stop with `docker compose down`.

## 游戏 Mod / Game mod

配置游戏路径后编译 / Set the game directory, then build:

```powershell
$env:CS2_GAME_DIR = Read-Host 'Cities Skylines II installation directory'
npm run build:mod
npm run test:mod
```

脚本从该目录下的 `Cities2_Data/Managed/` 读取游戏程序集；也可以将 `GameDllPath` 环境变量设置为 `Game.dll` 的完整路径。

Scripts resolve assemblies under `Cities2_Data/Managed/`. Alternatively, set `GameDllPath` to the complete path of `Game.dll`.

关闭游戏后安装 / Close the game before installation:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/deploy-local-mod.ps1
```

默认安装目录 / Default installation directory:

```text
%USERPROFILE%/AppData/LocalLow/Colossal Order/Cities Skylines II/.cache/Mods/local/SkylineDailyMod
```

旧 DLL 归档到游戏 `.cache` 下的回收目录。自定义安装位置可使用 `-Destination` 参数。

Existing DLLs are archived under the game's `.cache` directory. Pass `-Destination` for a custom installation location.

后端启动后加载城市，观察网页中的连接状态、最近心跳和业务数据时间。Mod 默认连接 `http://127.0.0.1:3210`，需要游戏采集时保留默认端口。

Start the backend and load a city, then check connection status, last heartbeat, and last observation time. The mod connects to `http://127.0.0.1:3210`; retain the default port for collection.

## 应用设置 / Application settings

创建本地配置 / Create a local configuration:

```powershell
Copy-Item config/citizen-connect.example.json config/citizen-connect.json
```

`config/citizen-connect.json` 已被 Git 忽略。可用 `CITIZEN_CONNECT_CONFIG` 指向其他文件。默认值位于 `backend/config.js`；网页设置通过 `/api/v1/settings` 保存。

Git ignores `config/citizen-connect.json`. Use `CITIZEN_CONNECT_CONFIG` for another file. Defaults are defined in `backend/config.js`; UI settings are persisted through `/api/v1/settings`.

| 环境变量 / Variable | 用途 / Purpose |
| :--- | :--- |
| `PORT` | 默认 `3210`。 / Default `3210`. |
| `DATABASE_PATH` | 默认 `data/skyline.db`。 / Default `data/skyline.db`. |
| `CITIZEN_CONNECT_CONFIG` | 应用配置路径。 / App configuration path. |
| `CITIZEN_CONNECT_AI_ENV` | 原生 AI 配置文件，默认 `ai.env`。 / Native AI settings file; defaults to `ai.env`. |
| `CS2_GAME_DIR` | 游戏安装目录。 / Game installation directory. |
| `GameDllPath` | 显式指定游戏 DLL，优先于 `CS2_GAME_DIR`。 / Explicit DLL path; overrides `CS2_GAME_DIR`. |

## AI

原生运行 / Native runtime:

```powershell
Copy-Item ai.env.example ai.env
```

Docker Compose:

```powershell
Copy-Item .env.example .env
```

填写所选文件中的服务密钥、地址和模型 ID，再重启后端。原生环境变量优先于 `ai.env`。原生配置文件加载器会规范化 Chat Completions 路径；直接使用环境变量时，请填写完整接口地址。

Fill in your credentials, endpoint, and model ID, then restart. Native environment variables override `ai.env`. The native file loader normalizes the Chat Completions path; directly injected environment variables should use the complete endpoint.

```dotenv
OPENAI_API_KEY=
OPENAI_BASE_URL=https://api.openai.com/v1/chat/completions
OPENAI_MODEL=
```

未配置 AI 时，原始微谈、档案与数值日报仍可使用。启用后，任务所需的游戏观测上下文会发送到配置的服务。

Without AI configuration, original posts, profiles, and numerical daily reports remain available. When enabled, task-specific game observation context is sent to your configured service.

## 数据与备份 / Data & backups

本地数据写入 `data/`，原始采集包可在热存窗口后归档到同级冷存数据库。备份时保留数据库及相关 WAL/SHM 文件，建议先停止服务或使用一致的 SQLite 备份流程。

Local data is written to `data/`. Raw captures can move to an adjacent archive database after the hot retention window. Preserve database files and related WAL/SHM files together; stop the service or use a consistent SQLite backup procedure.

## 故障排查 / Troubleshooting

| 现象 / Symptom | 检查 / Check |
| :--- | :--- |
| 后端启动失败 / Backend fails to start | `node --version` 应满足 22.5+；检查控制台或 `artifacts/runtime/` 日志。 / Check Node.js version and startup logs. |
| 无游戏连接 / No collector connection | 后端端口为 3210、Mod 已安装、游戏已加载城市；查看最近心跳。 / Check port 3210, mod installation, loaded city, and heartbeat. |
| 编译找不到程序集 / Missing assemblies | 检查 `CS2_GAME_DIR` 或 `GameDllPath`。 / Check the configured game path. |
| 页面数据不完整 / Partial data | 查看领域、抽样范围、观测帧和扫描完整性。 / Inspect domain, sample coverage, observed frame, and scan completeness. |
| AI 未配置或失败 / AI unavailable | 检查密钥、完整接口地址和模型 ID；查看任务诊断。 / Check credentials, complete endpoint, model ID, and job diagnostics. |
