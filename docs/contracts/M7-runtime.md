# Контракт M7 — Runtime-симуляція, chaos, деплой, місії 9–11

Джерело правди для реалізації M7. Типи — у `src/engine/model/types.ts`
(нові поля, `schemaVersion: 4`) і `src/engine/simulation/types.ts`.
Змінювати типи — лише з погодження.

Ідея етапу: інтуїція, а не точність. «Чому 3 репліки за балансувальником
краще за 1», «чому пул зʼєднань вичерпався», «чому `docker compose up -d`
дає простій», «чому без healthcheck rolling deploy усе одно ламає запити».
Симуляція дискретна, детермінована (seed), її показує нижня панель
`Simulate` з графіками, а картки на канвасі живуть: rps, CPU, репліки.

Чесність:
- Шлях запиту бере **trace** (джерело правди): якщо trace заблокований,
  симуляція не вигадує трафік, а показує 100% помилок і причину.
- Compose сам не автоскейлить і не робить rolling update — це вміють
  оркестратори. Симуляція показує ці стратегії, але UI і README чесно
  кажуть, чим їх робити насправді (Swarm, Kubernetes, `docker rollout`).
- Без активного/пасивного healthcheck проксі **продовжує** слати запити в
  мертву репліку. Docker `healthcheck` сам по собі нікого не прибирає з
  балансування — він лише позначає контейнер `unhealthy`.
- Масштабування застосунку множить зʼєднання до бази: `replicas × pool`
  може перевищити `max_connections`.
- Caddy зі статичним `reverse_proxy api:3000` при кількох репліках ходить
  в одну (резолвить імʼя один раз); генератор пише `dynamic a`.

---

## Частина A — рушій

### A1. Модель v4 (`types.ts`, `schema.ts`, `migrations.ts` v3 → v4 з дефолтами)

```ts
export interface AppPerformance {
  /** CPU time one request costs; 1 vCPU serves 1000 / cpuMsPerRequest req/s. */
  cpuMsPerRequest: number;        // дефолт 20
  dbQueriesPerRequest: number;    // дефолт 2
  /** Connections each instance keeps to its database. */
  dbPoolSize: number;             // дефолт 10
}
export interface Autoscaling { min: number; max: number; targetCpuPercent: number }
export type DeployStrategy = 'recreate' | 'rolling' | 'blue-green' | 'canary';
export type MigrationStyle = 'none' | 'breaking' | 'expand-contract';
export interface ReleasePlan { strategy: DeployStrategy; migration: MigrationStyle }

AppNode += { performance: AppPerformance; autoscaling: Autoscaling | null; release: ReleasePlan }
  // дефолт release: { strategy: 'recreate', migration: 'none' } — саме це робить `docker compose up -d`
DatabaseNode += { performance: { queryMs: number; maxConnections: number } }
  // дефолти: postgres 5 мс / 100, mysql 5 / 151, redis 0.3 / 10000, mongo 5 / 1000 (як у документації рушіїв)
ProxyNode += { loadBalancing: { policy: 'round-robin' | 'least-connections' | 'ip-hash';
                                healthChecks: 'none' | 'passive' | 'active' } }
  // дефолт { 'round-robin', 'none' }
```

Валідація: числа додатні, `min ≤ max`, `targetCpuPercent` 10–95.
Фабрики, шаблони, фікстура v3 (справжній експорт до M7) + тест міграції.

### A2. Пули балансування

Кілька маршрутів проксі з **однаковими** `host` і `pathPrefix` — це пул
(upstream-група). Маршрути не змінюємо.
- `upstream.ts`: обирає пул; trace далі йде в перший досяжний член пулу і
  додає `proxy`-хоп pass з detail `Load-balanced (round-robin) across api,
  api-2.` Якщо член пулу недосяжний — `warn`-хоп з причиною (trace без
  нього як і раніше показує шлях до досяжного).
- Генератори: Caddy — один `reverse_proxy` з кількома upstream, `lb_policy`,
  для `active` — `health_uri <path app-а> health_interval 10s`, для
  `passive` — `fail_duration 30s`; сервіс з `replicas > 1` в Caddy —
  `dynamic a <name> <port>` (з коментарем, чому). nginx — блок `upstream`
  з `least_conn`/`ip_hash`, `max_fails=3 fail_timeout=30s` для `passive`,
  для `active` — коментар, що це nginx Plus, і нотатка. Traefik —
  `loadBalancer.servers` + `healthCheck` для `active`, `sticky` для
  `ip-hash`. Снапшоти оновити, справжні інструменти — перевірити знову.
- README: розділ про те, що compose не має rolling update/автоскейлу.
- Аудит: `no-health-checks-in-pool` (warning) — пул з ≥ 2 членів або сервіс з
  `replicas > 1` за проксі з `healthChecks: 'none'`: `caddy keeps sending
  requests to a dead api replica: it has no health checks.`;
  `pool-exceeds-db-connections` (error) — сума `instances × dbPoolSize`
  усіх клієнтів бази (з урахуванням `autoscaling.max`) > `maxConnections`;
  `active-without-healthcheck` (warning) — `active` health checks, а в
  цілі немає `healthcheck`.

### A3. Симуляція — `src/engine/simulation/`

Детермінована: власний PRNG (mulberry32) із `seed`. Крок — 100 мс
симульованого часу. Стан мутабельний (не React), API:

```ts
createSimulation(graph, config: SimulationConfig): Simulation
stepSimulation(sim, ms: number, commands?: SimCommand[]): void
runScenario(graph, scenario: Scenario): ScenarioResult   // для місій і тестів
```

Типи — у `simulation/types.ts` (A3.1). Модель:
- **Шлях.** `config.entry` — ціль (`https://api.example.com/`), trace з
  інтернету. `blocked` → кожен запит — помилка з `symptom` trace (метрика
  `unreachable`). `reached` app → ланцюжок: проксі з хопів `proxy` (може не
  бути) → пул/репліки → бази, на які app має ребра-посилання.
- **Інстанси.** Сервіс з `replicas = N` → N інстансів на його сервері;
  член пулу — окремий сервіс зі своїми інстансами. Ємність інстансу
  `μ = cpu × 1000 / cpuMsPerRequest` req/s, обмежена ще й пулом БД:
  `poolSize × 1000 / (dbQueries × queryMsEff)`. Черга інстансу; запит, що
  чекає довше 30 с — `504`; черга понад 1000 — `503`.
- **Балансування.** round-robin; least-connections — у найкоротшу чергу;
  ip-hash — стабільний розподіл за 1000 «клієнтами» (sticky).
- **Затримка.** база = `cpuMs + dbQueries × queryMsEff` + очікування в черзі
  (`Q / μ`) + невеликий детермінований шум; p50/p95 за кожну секунду.
- **База.** `util = попит / ємність`; `queryMsEff = queryMs / max(0.05, 1 −
  util)` з обмеженням ×50; одночасних зʼєднань більше за `maxConnections` →
  частка запитів `500 too many connections`.
- **Здоровʼя.** Мертвий інстанс (сервер вимкнено, процес убито, зламаний
  реліз): healthChecks `none` → його частка запитів — `502` назавжди;
  `passive` — після перших помилок виключається на 30 с і перевіряється
  знову; `active` (і в app є healthcheck) — виключається через `2 ×
  intervalSec`, повертається, коли знову здоровий. Убитий процес
  перезапускається через 5 с (`restart: unless-stopped`); вимкнений сервер
  — лише після `restore-host`.
- **Автоскейл** (`autoscaling` ≠ null): кожні 15 с середній CPU > target →
  +1 інстанс (старт 10 с), < target/2 протягом 60 с → −1; межі min/max.
  Подія таймлайну пояснює: `compose doesn't autoscale; this is what an
  orchestrator (Kubernetes HPA, ECS) would do`.
- **Деплой** (`deploy`, `broken`): за `release.strategy` сервісу:
  - `recreate` — усі старі стоп, нові стартують 10 с → простій;
  - `rolling` — по одному: новий стартує, готовий, коли здоровий (без
    healthcheck — одразу після старту контейнера, хоч процес ще 10 с не
    слухає → 502), потім стоп одного старого;
  - `blue-green` — N нових; коли всі здорові — перемикання одразу;
  - `canary` — 1 новий отримує ~10% на 30 с; помилки канарки > 5% →
    rollback, інакше як rolling.
  - `broken` — новий інстанс ніколи не стає здоровим; з healthcheck
    rolling/blue-green/canary зупиняються й відкочуються через 60 с (подія);
    без healthcheck — зламані інстанси беруть трафік (500).
  - `migration: 'breaking'` — міграція на початку деплою; старі інстанси
    отримують `500` на запити з БД, доки їх не замінять; `expand-contract`
    і `none` — без помилок.
- **Команди chaos:** `kill-host`, `restore-host`, `kill-instance`,
  `slow-database` (множник), `set-rps`.
- **Метрики** — `SecondSample` щосекунди, **події** — `TimelineEvent`
  (людською мовою, з іменами).

### A3.1 Типи (`simulation/types.ts`)

```ts
export type TrafficPattern = 'steady' | 'ramp' | 'spike';
export interface SimulationConfig { environmentId: EnvironmentId; entry: string;
  rps: number; pattern: TrafficPattern; seed: number }
export type SimCommand =
  | { kind: 'kill-host'; hostId: HostId } | { kind: 'restore-host'; hostId: HostId }
  | { kind: 'kill-instance'; nodeId: NodeId } | { kind: 'slow-database'; nodeId: NodeId; factor: number }
  | { kind: 'set-rps'; rps: number } | { kind: 'deploy'; nodeId: NodeId; broken: boolean };
export type ErrorKind = '500' | '502' | '503' | '504' | 'unreachable';
export interface ServiceSample { nodeId: NodeId; rps: number; cpuPercent: number;
  instances: number; healthy: number; queue: number }
export interface DatabaseSample { nodeId: NodeId; connections: number; maxConnections: number; queryMs: number }
export interface SecondSample { t: number; offered: number; ok: number;
  errors: Record<ErrorKind, number>; p50: number; p95: number;
  services: ServiceSample[]; databases: DatabaseSample[] }
export interface TimelineEvent { t: number; kind: 'chaos' | 'deploy' | 'scale' | 'health' | 'info';
  text: string; at: TraceLocation | null }
export interface Simulation { readonly config: SimulationConfig; t: number;
  samples: SecondSample[]; events: TimelineEvent[]; /** опис шляху з trace */ path: string[];
  blockedBy: string | null }
export interface Scenario { config: SimulationConfig; durationSec: number;
  commands: { atSec: number; command: SimCommand }[] }
export interface ScenarioResult { samples: SecondSample[]; events: TimelineEvent[];
  window(fromSec: number, toSec: number): { errorRate: number; p95: number; ok: number } }
```
(`Simulation` може мати приватний внутрішній стан — через замикання або
поле з типом, що не експортується в UI.)

### A4. Місії 9–11 (`src/content/missions/`, як у M6, перевірки через `runScenario`)

9. **scaling — One is not enough.** caddy → api (1 репліка, 0.5 vCPU,
   25 мс CPU → ~20 rps), postgres (`max_connections` 100), трафік 150 rps.
   Цілі: 150 rps 60 с → у вікні 30–60 с p95 < 250 мс і помилок < 1%;
   «впала репліка коштує < 1% помилок» (150 rps, `kill-instance` на 30 с,
   помилки у 30–90 с < 1%). Keep: `https://app.example.com` доходить до api.
   Пастка: 10+ реплік × пул 10 > 100 зʼєднань → помилки бази.
10. **zero-downtime — Deploy without dropping requests.** api 3 репліки
    без healthcheck, `release: { recreate, breaking }`, 60 rps. Цілі: деплой
    на 20 с → за 120 с помилок < 0.5% і подія завершення; зламаний реліз
    не бере трафік (деплой `broken` → помилок < 2% і подія rollback).
    Розвʼязок: healthcheck + rolling/canary + expand-contract.
11. **chaos — Lose a server, keep the site.** lb-1 (caddy), app-1 (api, 2
    репліки, опублікований на приватній IP), db-1 (postgres), приватна
    мережа, порожній app-2. Ціль: для кожного сервера з інстансами
    сервісів пулу (крім проксі й бази) `kill-host` на 30 с → помилки у
    60–120 с < 1%. Keep: `https://app.example.com` доходить. Розвʼязок:
    другий сервіс `api-2` на app-2 (дублювання), маршрут з тим самим host і
    path (пул), passive/active health checks.

Якщо в UI немає дії «Duplicate service» — додати (рушій: копія вузла з
новим іменем `<name>-2`, змінні як є, без розміщення).

---

## Частина B — UI

### B1. Інспектор
- App, Deploy tab: `Performance` (CPU ms/request, DB queries/request, DB pool),
  `Autoscaling` (вимк./min/max/target CPU, з підписом «simulated; compose
  doesn't autoscale»), `Release` (strategy, migration) з HelpTip.
- Database: `Query time`, `Max connections`.
- Proxy, Networking tab: `Load balancing` (policy, health checks) і пули
  в списку маршрутів (маршрути з однаковим host+path — візуально згруповані).
- `Duplicate service` у меню/інспекторі.

### B2. Нижня панель — вкладка `Simulate`
Ліворуч керування: `Entry` (селект з `suggestTargets` internet), `RPS`
(повзунок 1–5000 + поле), `Pattern`, ▶/⏸/⟲, швидкість 1×/5×/20×; `Chaos`
(Kill server…, Kill instance…, Slow database ×5, Restore); `Deploy` (сервіс,
☐ broken release, кнопка). Праворуч 4 графіки (власний SVG, без бібліотек):
Requests (ok/помилки за типами, stacked), Latency p50/p95, CPU по сервісах,
DB connections vs max — з вертикальними мітками подій; під ними
стрічка подій (клік → показати місце). Шлях з trace одним рядком над
графіками; якщо заблоковано — червоний банер з причиною і `Trace`.
Симуляцію крутить `requestAnimationFrame` у UI (крок рушія — 100 мс × швидкість).

### B3. Живий канвас
Поки симуляція є: картки сервісів показують `42 rps · 73% CPU · 3/3`
(колір за CPU/здоровʼям), ребра — товщина за rps; вимкнений сервер у
Topology — червона рамка й «down». Зупинили/скинули — звичайний вигляд.

### B4. Довідка
`loadBalancing`, `healthChecks`, `connectionPool`, `deployStrategies`,
`migrations`, `autoscaling`, `simulation` (чим симуляція відрізняється від
реальності).

---

## Готово, коли
- lint, typecheck, тести, build — зелені; заборонені патерни відсутні;
  згенеровані конфіги з пулами проходять `caddy validate`/`nginx -t`/`compose config`.
- У браузері: місії 9–11 пройдено; на графіках видно простій `recreate`,
  вичерпання пулу БД і відновлення після `kill-host` з health checks.
