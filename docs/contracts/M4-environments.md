# Контракт M4 — Середовища (dev / stage / prod)

Джерело правди для реалізації M4. Типи зафіксовано:
`src/engine/model/types.ts` (`Environment`, `EnvironmentTier`, `EnvironmentId`,
`NodeBase.environmentId`, `InfraGraph.environments`, `schemaVersion: 3`),
`src/engine/environments/types.ts`, `ScopedFinding` у `src/engine/audit/types.ts`.
Змінювати типи — лише з погодження.

Рішення — `docs/decisions/004-environments.md`. Коротко: середовище ділить
**лише сервіси** (вузли Service view). Сервери, приватні мережі й DNS-зони —
фізичні й спільні для всіх середовищ. Тому staging на сервері production
справді конкурує з ним за порти й Docker-мережі, а trace бачить усі контейнери
на сервері, незалежно від середовища. Це чесніше за «копію всього світу»: одна
DNS-зона `example.com` не може існувати у двох версіях.

Чесність моделі (кожен пункт — тест):
- Імена сервісів унікальні в межах середовища: `api` є в production і в staging.
- `${{postgres.KEY}}` резолвиться лише в середовищі вузла, що посилається.
- Docker DNS не знає про середовища: якщо `production/postgres` і
  `staging/postgres` в одній Docker-мережі одного сервера, імʼя `postgres`
  повертає обидва контейнери, і клієнт може потрапити в чужу базу.
- Дві публікації одного порту на сервері конфліктують, хоч би з яких середовищ
  вони були (`port is already allocated`, працює вже наявний `publishConflicts`).
- Promote не копіює секрети: секрет у кожному середовищі свій.

Тексти — англійською, конкретні. Коли в проєкті більше одного середовища, сервіс
у текстах нових правил і нових хопів називаємо `staging/api` (`nodeLabel`).

---

## Частина A — рушій (`src/engine/`, чистий TS, з тестами)

Правила ті самі: без React/DOM, без `any`, без часу; випадковість лише через
`Random`. Операції над графом мутують чернетку (як `operations.ts`) і
повертають `OperationResult` або описаний тут результат.

### A1. Схема й міграція

- `schemaVersion: 3`. `graph.environments` — непорожній масив; id унікальні;
  `name` відповідає `NODE_NAME_PATTERN` і унікальне; `tier` — з
  `EnvironmentTier`.
- Кожен вузол має `environmentId`, що існує в `graph.environments`.
- Перевірка дублікатів імені вузла — у межах середовища (`schema.ts`), id вузлів
  — і далі глобально.
- Міграція v2 → v3 (`migrations.ts`): `graph.environments = [{ id: 'env-production',
  name: 'production', tier: 'production' }]`, кожному вузлу
  `environmentId: 'env-production'`. Ланцюжок v1 → v2 → v3 працює (фікстура
  `v1-fullstack.json` вантажиться). Додати фікстуру справжнього v2-файлу
  (експорт будь-якого шаблону до M4) і тест на неї.
- `createEmptyProject` і всі шаблони: одне середовище `production`
  (`tier: 'production'`, id з `random.id()`), усі вузли в ньому.

### A2. Помічники — `src/engine/environments/helpers.ts`

```ts
nodesIn(graph, environmentId): InfraNode[]
findNodeByName(graph, environmentId, name): InfraNode | undefined
environmentOf(graph, node): Environment | undefined
/** `staging/api` when the project has more than one environment, otherwise `api`. */
nodeLabel(graph, node): string
validateEnvironmentName(name, graph, selfId?): string | null
```

### A3. Імена, посилання, ребра — середовище всюди, де шукаємо за імʼям

- `validateNodeName(name, graph, environmentId, selfId?)` — унікальність у
  середовищі. `createNode` отримує `environmentId` (у `NewNodeSpec` або
  окремим параметром — на розсуд) і бере вільне імʼя серед імен свого середовища.
- `resolve.ts`: `${{name.KEY}}` шукає ціль через `findNodeByName` у середовищі
  вузла, що посилається (і рекурсивно — у середовищі цілі, тобто тому самому).
- `edges.ts`: reference-ребра — лише в межах середовища. Route-ребра — за
  `targetId`, як і було (можуть перетинати середовища; це ловить аудит A7).
- `operations.ts`: `renameNode` переписує `${{old.KEY}}` лише у вузлах свого
  середовища; `connect`/`disconnect` працюють лише в межах одного середовища
  (`connect` між різними середовищами — `fail` з поясненням).
- Пройтися `grep -rn "\.name ==="` по `src/engine` і `src/ui`: кожен пошук
  вузла за імʼям має враховувати середовище.

### A4. Trace — `reachability/`

- `resolveName` (крок Docker DNS): кандидати — усі вузли з цим імʼям. Обираємо
  ціль так: видимий з клієнта (той самий сервер + спільна Docker-мережа) зі
  **свого** середовища → будь-який видимий → свій (для пояснення, чому не
  видно) → будь-який. Далі — наявний `dockerDns`.
- Якщо видимих кандидатів більше одного, після pass-хопу `docker-dns` додати
  хоп `docker-dns` зі статусом `warn`:
  - title: `postgres matches 2 containers`;
  - detail: `production/postgres and staging/postgres share Docker network web
    on app-1. Docker's DNS returns every container with that name and the
    client picks one, so traffic can cross environments. Tracing
    staging/postgres.`;
  - fix: `Give each environment its own Docker network on a shared server, the
    way Compose creates one per project.`;
  - docsUrl: документація Docker про мережі.
- `suggestTargets` для джерела-сервісу: внутрішні цілі — лише сервіси його
  середовища. Винести з `serviceSuggestions` експорт
  `variableTargets(graph, node): { key: string; target: string }[]` (розвʼязані
  змінні зі `://`, що парсяться) — його використовує аудит A7.
- `reachabilityMatrix(graph, environmentId?)`: з `environmentId` джерела —
  internet, laptop і сервіси середовища, колонки — сервіси середовища; без нього
  — як було (усі).

### A5. Середовища — `src/engine/environments/`

`environments.ts`:
- `addEnvironment(graph, spec: NewEnvironmentSpec, random): CreatedEnvironment |
  { error: string }` — перевіряє імʼя (`validateEnvironmentName`). Якщо
  `cloneFrom !== null`, копіює всі вузли того середовища: нові id, той самий
  `name`, `environmentId` нового середовища, змінні як є (секрети теж — аудит
  A7 покаже, що їх треба змінити), `ProxyRoute.id` нові, `targetId` маршрутів
  перенаправлені на копії (за мапою id; маршрут на вузол поза середовищем
  лишається як є). Розміщення за `spec.placement`:
  - `none` — `placement: null`;
  - `same-servers` — розміщення копіюється як є;
  - `new-servers` — кожен сервер, на якому стоять вузли джерела, клонується
    один раз: імʼя `${host.name}-${spec.name}` (якщо довше 63 або зайняте —
    `uniqueName`), нова публічна IP (якщо в оригіналу була) так само, як її
    видає `createHost`, ті самі provider/region/size, фаєрволи скопійовані з
    новими id правил, Docker-мережі скопійовані з новими id, приватні мережі —
    `attachHost` до тих самих мереж (нова IP). У розміщеннях копій `hostId`,
    `dockerNetworkIds` і `publish.hostAddress` перемаплено: стара публічна IP →
    нова, стара приватна IP мережі → нова IP у тій самій мережі,
    `0.0.0.0`/`127.0.0.1` — як є. DNS-записи не клонуються.
- `renameEnvironment(graph, id, name): OperationResult`.
- `removeEnvironment(graph, id): OperationResult` — останнє середовище видалити
  не можна; видаляє всі його вузли через наявний `removeNode` (щоб маршрути
  інших середовищ на них прибрались так само, як при видаленні вузла).

`diff.ts` — `diffEnvironments(graph, sourceId, targetId): EnvDiff`.
Сервіси зіставляються за `name`. Порядок змін — за іменем сервісу, далі за
полем у порядку `EnvField`, змінні — за ключем.
- Сервіс лише в source → `add-node`, promotable, recommended.
- Лише в target → `remove-node`, promotable, **не** recommended, note
  `Promoting removes it from <target>.`
- Різний `kind` при тому самому імені → одна зміна `kind: 'set-field'`,
  `field: 'source'`, `promotable: false`, note `Different kinds of service share this name; rename one of them.`
- Інакше для кожного поля, що відрізняється (порівняння за значенням):
  | поле | recommended | примітка |
  |---|---|---|
  | `source`, `startCommand`, `listen`, `healthcheck`, `engine`, `version`, `volume` | так | — |
  | `replicas`, `resources` | ні | `Usually sized per environment.` |
  | `routes` | ні | `Routes carry per-environment domains.` Порівнюються як множини `host + pathPrefix → targetName:port`. |
  | `placement` | promotable: **false** | `Each environment is placed on its servers separately.` |
  | `variables.KEY` є лише в source | так | секрет: note `Copied without its value: set a <target> secret.` |
  | `variables.KEY` є лише в target | ні | `Promoting removes it from <target>.` |
  | `variables.KEY` різні значення, не секрет | ні | `Values usually differ per environment (domains, URLs).` |
  | `variables.KEY` різні значення, секрет у будь-якому з боків | promotable: **false** | `Secrets are set per environment.` |
- `sourceValue`/`targetValue` — короткий текст для людини (`ghcr.io/acme/api:1.4`,
  `2 replicas`, `GET /health every 10s`, `api.example.com/ → api:3000`, …), для
  змінних — сире значення з `${{…}}`. Для секретів обидва значення — `null`
  (поле `secret: true`), UI показує маску. Для `placement` — `app-1 (web)` або
  `not deployed`.
- Однакові середовища → `changes: []`.

`promote.ts` — `promoteChanges(graph, sourceId, targetId, changeIds, random):
PromoteResult`. Сам перераховує diff; непромоутабельні й невідомі id
ігнорує. Застосовує:
- `add-node` — копія з новим id, `environmentId` цілі, `placement: null`,
  секретні змінні з порожнім значенням. Notes: `Place <target>/<name> on a
  server: it isn't deployed yet.`; для кожного секрету — `Set
  <target>/<name>.<KEY>: secrets aren't promoted.`
- `remove-node` — `removeNode`.
- поле — значення з source; `routes` — маршрути з новими id, `targetId` за
  імʼям у target (з урахуванням сервісів, створених цим самим promote); маршрут,
  чия ціль у target не існує, пропускається з note `Skipped route <host><path>:
  <target> has no service named <name>.`
- `variables.KEY` лише в source — додати (секрет — з порожнім значенням і note);
  лише в target — видалити; різні не-секретні — значення з source.
- `applied` — кількість застосованих змін.

### A6. Аудит — середовище в знахідках

`runAudit(graph, disabled): ScopedFinding[]`. `environmentId` — середовище
першої `service`-локації в `at`, або `null`. Наявні 12 правил не змінювати;
матрицю для аудиту — як і досі, по всьому графу.

### A7. Нові правила аудиту (кожне — файл + тест + реєстрація в `rules/index.ts`)

1. `cross-environment-connection` (error). Для кожного сервісу й кожної цілі з
   `variableTargets` — trace від сервісу. Якщо він дійшов (`reached`) до
   сервісу з **іншого** середовища: `staging/api reaches production/postgres
   through DATABASE_URL.` fix: `Point DATABASE_URL at a staging service, e.g.
   ${{postgres.DATABASE_URL}}.` `at`: обидва сервіси; `trace`: цей запит.
2. `cross-environment-route` (warning). Маршрут проксі, `targetId` якого в
   іншому середовищі: `production/caddy routes api.stage.example.com/ to
   staging/api.` fix: `Give staging its own proxy, or accept that both
   environments now depend on one proxy's config and restarts.`
3. `shared-secret` (warning). Однакове непорожнє значення секретної змінної
   (без `${{…}}`) у сервісах **різних** середовищ — по одній знахідці на кожну
   пару вузол.ключ, повідомлення від імені менш «важливого» середовища
   (development < staging < production): `staging/api.JWT_SECRET has the same
   value as production/api.JWT_SECRET. A leak from staging unlocks
   production.` fix: `Generate a new value for JWT_SECRET in staging/api's
   Variables tab.`
4. `empty-secret` (warning). Секретна змінна з порожнім значенням: `production/
   worker.API_TOKEN is empty.` fix: `Set a value in production/worker's
   Variables tab.`
5. `environments-share-network` (warning). Docker-мережа сервера, до якої
   приєднані сервіси двох і більше середовищ — одна знахідка на мережу:
   `production and staging share Docker network web on app-1.` fix: `Create a
   separate Docker network for staging on app-1 and move its services there.`
   `at`: сервер і по одному сервісу кожного середовища.
6. `route-not-reachable` (warning). Для кожного розміщеного проксі й кожного
   його маршруту з непорожнім `host` (без `*`): trace з інтернету на
   `https://<host><pathPrefix>`, якщо не дійшов до `route.targetId` — ще й на
   `http://…`. Якщо жоден не дійшов до цілі маршруту: якщо дійшов до іншого
   сервісу — `api.example.com leads to production/api, not staging/api.`, інакше
   `api.stage.example.com doesn't reach staging/api: <title хопу, де впало>.`
   fix: `Point a DNS record for <host> at the server running <proxy>, and check
   the trace.` `trace`: https-запит.

7. `port-conflict` (error) — додано під час перевірки: два контейнери публікують
   той самий порт на сервері (`publishConflicts`). Знахідка належить тому, хто
   не стартував: `staging/caddy can't start on app-1: Bind for 0.0.0.0:443
   failed: port is already allocated (taken by production/caddy).`

Усі наявні шаблони: нові правила не дають на них **жодної** знахідки. Якщо
дають — не глушити правило, а повідомити мені.

### A8. Експорт з `index.ts`

Усе нове з `environments/`, `nodeLabel` та інші помічники, `variableTargets`.

---

## Частина B — стор і UI

### B1. Стор (`labStore.ts`, `persistence.ts`)

- `activeEnvironmentId` — у localStorage `infra-lab:environment:<projectId>`.
  Селектор/хук `useActiveEnvironment()` повертає середовище з графа, а якщо id
  немає (undo, видалення, інший проєкт) — перше. Перемикання не пише історію.
- Дії: `setActiveEnvironment(id)` — знімає виділення вузла з іншого середовища,
  скидає `trace`, якщо його джерело — сервіс з іншого середовища;
  `createEnvironment(spec)` — з історією, копіює позиції в `layout` за
  `nodeIdMap`, перемикає на нове; `renameEnvironment`, `removeEnvironment`
  (з історією); `promote(sourceId, targetId, changeIds)` — з історією, тост
  `Promoted 3 changes to production` + до трьох notes.
- Нові вузли (AddPanel, шаблони вузлів, paste тощо) — в активне середовище.

### B2. Перемикач у шапці (`TopBar.tsx`)

Кнопка-дропдаун (Radix) ліворуч від перемикача видів: кольорова крапка за
`tier` (production — rose, staging — amber, development — sky) + імʼя.
Меню: середовища (✓ на активному), роздільник, `New environment…`,
`Compare & promote…`, `Rename…`, `Delete…` (підтвердження з кількістю
сервісів; для останнього середовища — вимкнено з підказкою).

### B3. Діалог `New environment`

Поля: Name (валідація `validateEnvironmentName`), Tier, `Copy services from`
(середовища + `Nothing (start empty)`), `Deploy copies to`: `New servers
(copies of …)` / `Same servers` / `Not deployed` (вимкнено, якщо нічого не
копіюємо; за замовчуванням — `New servers`). Під `Same servers` — один рядок
попередження: published ports and Docker networks will collide. HelpTip
`environments`.

### B4. Діалог `Compare & promote`

- Два селекти: `From` → `To`. За замовчуванням From — активне, To — production
  (якщо активне не production), інакше перше інше.
- Зміни згруповані за сервісом: чекбокс (вимкнений, коли не promotable),
  label, `targetValue → sourceValue` моноширинним, секрети — маскою `••••••`,
  note дрібно під рядком. Чекбокси спершу = `recommended`.
- Кнопки: `Select recommended`, `Clear`, головна `Promote N changes to
  <target>` (вимкнена при N = 0). Порожній diff: `<from> and <to> are identical.`
- HelpTip `promote`.

### B5. Канваси

- Service view: лише сервіси активного середовища і ребра між ними. Порожнє
  середовище — порожній стан з кнопкою додавання, як у новому проєкті.
- Topology view: контейнери всіх середовищ (сервери спільні). Чужі —
  приглушені (opacity) з маленьким чипом середовища; клік — перемикає
  середовище й виділяє контейнер.
- Інспектор сервісу: чип середовища біля імені.
- Host inspector: один рядок `Servers are shared by all environments.`

### B6. Нижня панель

- Audit: знахідки активного середовища + `environmentId === null`; рядок
  `N more in other environments` з перемикачем `Show all`; у режимі «всі» —
  чип середовища на знахідці. `Show` на знахідці з іншого середовища спершу
  перемикає середовище.
- Trace: у джерелі — сервіси активного середовища.
- Reachability: `reachabilityMatrix(graph, activeEnvironmentId)`.
- `analysis.ts`: кеш матриці — за графом і середовищем.

### B7. Змінні

Для секретної змінної — кнопка `Generate` (іконка), що ставить
`random.secret(32)` (через наявний `browserRandom`), з історією.

### B8. Довідка (`help.ts`)

`environments` (що ділиться, а що спільне; чому staging на тому самому сервері
— компроміс), `promote` (що переноситься, а що — ні, і чому секрети свої),
`environmentIsolation` (Docker DNS між середовищами, спільні мережі) — останню
показати HelpTip-ом у діалозі `New environment` біля `Same servers`.

---

## Готово, коли

- `npm run lint`, `npm run typecheck`, тести (по одному воркеру), `npm run build`
  — зелені; заборонені патерни (`any`, `as unknown as`, `@ts-…`,
  `eslint-disable`) у не-тестовому коді відсутні.
- Місія 6 у браузері: шаблон `Full stack` + DNS-зона `example.com` із записом
  `api` на app-1 і маршрутом production/caddy `api.example.com` →
  `New environment` staging (copy production, new servers) → аудит показує
  `shared-secret` і `route-not-reachable` (маршрут staging/caddy веде в
  production) → згенерувати нові секрети, додати запис `api.stage` на новий
  сервер, змінити маршрут staging/caddy → аудит без нових знахідок; trace
  `https://api.stage.example.com` доходить до staging/api, а
  `https://api.example.com` — до production/api. Далі змінити image staging/api
  → Compare & promote → у production змінився image, секрети не скопійовано.
- Пастка спільного сервера: `Same servers` → конфлікт порту 443 і
  `environments-share-network`, а trace staging/api → `postgres` показує
  warn про два контейнери.
