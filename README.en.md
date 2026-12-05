<p align="center">
  <img src="docs/assets/hero.svg" width="100%" alt="Citizen Connect — City life, in focus." />
</p>

<h1 align="center">Citizen Connect · 市民通</h1>

<p align="center">
  <strong>A hundred thousand citizens. How many do you know?</strong><br />
  Start with one post. Meet a household. See your city differently.
</p>

You've just zoned a new neighborhood. Population is climbing. The budget looks good. Then a Chirper post about rent makes you pause.

**Where does this person live? Who shares their home? What's life like in that building?**

In Citizen Connect, follow the post. Open the author's profile, meet their household, and find their home and workplace. Put the map, rent observations, and daily city reports side by side, and explore the changes around that everyday story.

**Citizen Connect is a local window into everyday life in Cities: Skylines II.** A read-only mod sends game observations to a local web app, connecting residents, households, buildings, and city metrics. Build your city, then take a moment to meet the people who live there.

<p align="center">
  <img src="docs/assets/stack.svg" width="640" alt="Node.js 22.5+ · SQLite WAL · Collector 0.5.0 · Protocol v4 · Optional AI" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="#highlights">Highlights</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">Architecture</a> ·
  <a href="docs/INSTALLATION.md">Installation</a> ·
  <a href="docs/API.md">API reference</a>
</p>

---

> **Development build** · Backend **0.4.0** / Collector **0.5.0** / Capture protocol **v4**. The application interface is primarily Chinese. Collection runs in batches on the game clock; pages show the latest observations and their quality. Game compatibility and collection overhead require validation in your environment.

## Highlights

| | What you can explore |
| :--- | :--- |
| **💬 City conversations** | Game Chirper posts, related residents, comments, and optional AI enhancements grounded in collected facts. |
| **🏘️ Residents & households** | Profiles from stratified household sampling, household members, homes, and workplaces, with extra observations labeled separately. |
| **🏢 Buildings & businesses** | Building-centered views of companies, tenants, rent, land values, and associated roads. |
| **🗺️ City map** | Filter by category, district, or name; locate buildings and roads and open their profiles. |
| **📈 Reports & trends** | Daily reports, metric history, rankings, and forecasts with explicit data requirements. |
| **🔎 Traceable observations** | Name history, timelines, observed frames, source evidence, and runtime diagnostics. |

### Built for watching a city over time

- **Read-only collection** with game-time scheduling and budgeted, sliced reads.
- **Local storage** using Node.js built-in SQLite, WAL read views, and a dedicated writer worker.
- **Explicit coverage** for sampled residents, extra observations, missing values, and historical data.
- **Optional AI**: collection, profiles, and numerical daily reports work without credentials. Enabling AI sends task context to the service you configure.

## Quick start

### 1. Start the local app

Install **Node.js 22.5+**. The backend uses built-in Node.js modules and requires no third-party npm dependencies.

```bash
git clone https://github.com/cntyche/cities2-citizen-connect.git
cd cities2-citizen-connect
npm start
```

Open `http://127.0.0.1:3210`. The first start creates `data/skyline.db`; the UI waits for observations until the game collector connects.

<details>
<summary><strong>Run with Docker</strong></summary>

```bash
docker compose up -d --build
```

Use the same browser address. Data persists in the host's `data/` directory. To stop:

```bash
docker compose down
```

</details>

### 2. Build and install the game mod

On Windows, install **Visual Studio Build Tools 2022 / MSBuild** and the **.NET Framework 4.8 Developer Pack**. Run from the repository root:

```powershell
$env:CS2_GAME_DIR = Read-Host 'Enter your Cities Skylines II installation directory'
npm run build:mod

# Close the game before installing
powershell -NoProfile -ExecutionPolicy Bypass -File tools/deploy-local-mod.ps1
```

Start the backend, launch the game, and load a city. The collector connects to `http://127.0.0.1:3210` by default. Build output is stored in `artifacts/mod/`; installation archives an existing DLL. See [installation](docs/INSTALLATION.md) and the [mod guide](mod/README.md).

### 3. Enable AI when needed

```powershell
Copy-Item ai.env.example ai.env
```

Set `OPENAI_API_KEY`, `OPENAI_BASE_URL`, and `OPENAI_MODEL` in `ai.env`, then restart the backend. For Docker, create `.env` from `.env.example`. Both local configuration files are ignored by Git. See [AI configuration](docs/INSTALLATION.md#ai).

## How it works

```mermaid
flowchart LR
    Game[Cities: Skylines II] --> Mod[Read-only C# collector]
    Mod -->|gzip / HTTP · v4| API[Local Node.js API]
    API --> Writer[Dedicated writer worker]
    Writer --> DB[(SQLite / WAL)]
    DB --> API
    API -->|HTTP / SSE| Web[Citizen Connect web app]
    Writer -. Optional task context .-> AI[Configured AI service]
    AI -. Content results .-> Writer
```

The collector reads city, building, household, tenancy, road, and map domains and sends observations in independent pages. The backend validates contracts, assigns city and timeline identities, commits observations, and processes derived content. The web app uses HTTP and SSE for queries and update notifications.

## Configuration at a glance

| Setting | Default / purpose |
| :--- | :--- |
| `PORT` | `3210`, backend port |
| `DATABASE_PATH` | `data/skyline.db`, database location |
| `CITIZEN_CONNECT_CONFIG` | `config/citizen-connect.json`, optional app configuration |
| `CS2_GAME_DIR` | Game installation directory for builds and API inspection |
| `GameDllPath` | Explicit `Game.dll` path; takes precedence over the game directory |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL` | Optional AI service configuration |

The native backend listens on `127.0.0.1`. Docker maps the service to the host's `127.0.0.1:3210`. The mod's default connection uses port `3210`; keep that port for game collection.

## Documentation & project layout

| Guide | Contents |
| :--- | :--- |
| [Installation](docs/INSTALLATION.md) | Requirements, native setup, Docker, mod deployment, and troubleshooting |
| [API reference](docs/API.md) | Collector handshake, timelines, profiles, pagination, historical frames, and SSE |
| [Mod guide](mod/README.md) | Build entry points, protocol, sampling, and observation boundaries |
| [Benchmark tools](tools/bench/README.md) | Performance and storage measurements using your own corpus |

```text
backend/      Local API, web interface, storage, and background jobs
mod/          Read-only Cities: Skylines II collector
contracts/    v3 / v4 JSON contracts and metric catalog
config/       Versioned configuration examples
tests/        Backend, protocol, storage, and frontend logic tests
tools/        Build, deployment, diagnostics, and benchmarks
docs/         Usage documentation and README assets
```

## Development & contributions

From the repository root:

```bash
npm test
```

After setting the game directory on Windows:

```powershell
npm run test:mod
npm run build:mod
```

Include reproduction steps and relevant test results with changes. For collector work, include the game and mod versions used. Git ignores `data/`, `artifacts/`, credentials, and local configuration.

---

<p align="center">
  <strong>From city statistics to everyday city life.</strong><br />
  <sub>Citizen Connect · Skyline Daily · Cities: Skylines II</sub>
</p>

## Star history

Curious about the people in your city? Leave a ⭐ and follow Citizen Connect as it grows.

[![Citizen Connect star history line chart](docs/assets/star-history.svg)](https://github.com/cntyche/cities2-citizen-connect/stargazers)

<sub>Built from the creation times of current GitHub stars; refreshed when a new star arrives. Times are Beijing time (UTC+8).</sub>
