# SkylineDailyMod

**只读采集器 / Read-only collector** · Mod **0.5.0** · DLL **0.5.0.0** · Protocol **v4**

[项目首页 / Project home](../README.md) · [English overview](../README.en.md) · [安装 / Installation](../docs/INSTALLATION.md) · [API](../docs/API.md)

## 编译 / Build

需要 Windows、Visual Studio Build Tools 2022 / MSBuild、.NET Framework 4.8 Developer Pack，以及游戏安装目录中的程序集。

Requires Windows, Visual Studio Build Tools 2022 / MSBuild, the .NET Framework 4.8 Developer Pack, and assemblies from your game installation.

在项目根目录执行 / Run from the repository root:

```powershell
$env:CS2_GAME_DIR = Read-Host 'Cities Skylines II installation directory'
npm run build:mod
npm run test:mod
```

可通过 `GameDllPath` 环境变量直接指定 `Game.dll`。构建产物位于 `artifacts/mod/`；运行时测试位于 `artifacts/tests/`。脚本使用本机游戏程序集，这些程序集由使用者提供。

Set the `GameDllPath` environment variable to target a specific `Game.dll`. Builds go to `artifacts/mod/`; runtime tests go to `artifacts/tests/`. Scripts use assemblies supplied by your local game installation.

## 安装 / Install

关闭游戏后执行 / Close the game, then run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/deploy-local-mod.ps1
```

默认安装到当前用户的游戏本地 Mod 目录。可使用 `-Destination` 指定其他目录。原 DLL 会移动到游戏 `.cache` 下的归档目录。

The default destination is the current user's local game mod directory. Use `-Destination` to choose another location. Existing DLLs are archived under the game's `.cache` directory.

## 采集与协议 / Collection & protocol

| 项目 / Item | 行为 / Behavior |
| :--- | :--- |
| 入口 / Entry point | `Mod.OnLoad` 注册 `ReadOnlyGameSamplingSystem` 到 `LateUpdate`。 / Registers the sampling system in `LateUpdate`. |
| 调度 / Scheduling | 按游戏小时、半日和模拟日组织领域扫描。 / Domain scans follow game-hour, half-day, and daily schedules. |
| 读取预算 / Read budget | 默认 2 ms 软预算；任务分片、优先级轮换。单次游戏 API 调用可能超出软预算。 / Default 2 ms soft budget with sliced, rotating work; individual game API calls may exceed it. |
| 居民样本 / Resident sample | 多户楼按楼内家庭抽样、单户住宅按行政区抽样；额外采集单独标记。 / Household sampling within multi-household buildings and across single-home districts; extra observations remain distinct. |
| 传输 / Transport | 后台线程序列化，gzip HTTP，独立 v4 页面，幂等重试。 / Background serialization, gzip HTTP, independent v4 pages, idempotent retries. |
| 页面 / Pages | 默认 128 KiB 目标，最高 512 KiB；完整请求受后端解压后大小限制。 / Default 128 KiB target, capped at 512 KiB; complete requests remain subject to the backend's decompressed body limit. |
| 租户 / Tenancy | 独立窄行、完整性标记和保留精度的金额字符串。 / Dedicated narrow rows, completeness markers, and precision-preserving monetary strings. |
| 几何 / Geometry | 平铺 X/Z 数组，道路贝塞尔段和一位小数坐标。 / Flat X/Z arrays, road Bézier segments, coordinates rounded to one decimal place. |

默认后端地址为 `http://127.0.0.1:3210`。`hello` 声明协议 `[4]`；后端保留 v3 输入兼容。

The default backend is `http://127.0.0.1:3210`. The collector advertises `[4]` in `hello`; the backend also accepts v3 input.

观测是分批采集的最近记录。暂停、加载城市及回退游戏时间会影响会话和数据新鲜度；请结合界面的质量标记阅读。

Observations represent the latest collected records from batched scans. Pausing, loading a city, and rolling back game time affect sessions and freshness; use the interface's quality indicators when interpreting data.
