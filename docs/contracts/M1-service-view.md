# Контракт M1 — Service view

Джерело правди для реалізації M1. Типи моделі вже зафіксовані в
`src/engine/model/types.ts` — їх не змінюємо без погодження.

Ключова ідея: **ребра на канвасі не зберігаються.** Вони виводяться з моделі:
посилання на змінні (`${{postgres.DATABASE_URL}}`) і маршрути проксі. Протягнув
стрілку — у моделі зʼявилась змінна або маршрут; видалив змінну — зникла стрілка.
Так користувач бачить, що «звʼязок між сервісами» — це насправді конфіг.

---

## Частина A — рушій (`src/engine/`, чистий TS, з тестами)

Усі операції над графом **мутують переданий обʼєкт** (стор викликає їх усередині
immer `produce`). Тести працюють на `structuredClone`. Ніякого `Math.random`,
`Date.now`, `crypto` всередині рушія — випадковість і час приходять аргументами.

```ts
// src/engine/random.ts
export interface Random {
  id(): string;                 // унікальний id вузла/маршруту/проєкту
  secret(length: number): string; // [A-Za-z0-9], для паролів
}
```

### A1. Імена й ключі — `src/engine/model/names.ts`

```ts
export const NODE_NAME_PATTERN = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const VARIABLE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const RESERVED_VARIABLE_KEYS = ['HOST', 'PORT'] as const;

/** Повертає текст помилки англійською або null. selfId — щоб не конфліктувати із самим собою. */
export function validateNodeName(name: string, graph: InfraGraph, selfId?: NodeId): string | null;
export function validateVariableKey(key: string, node: InfraNode, selfIndex?: number): string | null; // формат, унікальність у вузлі, зарезервовані
/** 'postgres' → 'postgres', якщо зайнято → 'postgres-2', 'postgres-3'… */
export function uniqueName(base: string, taken: readonly string[]): string;
```

### A2. Схема — `src/engine/model/schema.ts`

zod-схема для `LabProject`, яка повністю відповідає `types.ts`
(перевірити типом: `z.infer<typeof labProjectSchema>` має бути присвоюваним до
`LabProject` і навпаки — без кастів).

```ts
export function parseProject(input: unknown):
  | { ok: true; project: LabProject }
  | { ok: false; error: string }; // людський текст: шлях поля + що не так
```

Додатково перевіряє інваріанти, яких zod не бачить: унікальні `id` і `name`
вузлів, валідні імена, `targetId` маршрутів існує.

### A3. Вбудовані змінні — `src/engine/variables/builtins.ts`

```ts
/** HOST = name вузла; PORT = порт першого ListenSpec (якщо listen порожній — PORT немає). */
export function builtinVariables(node: InfraNode): Variable[];
```

Вбудовані тільки для читання, `secret: false`. Користувацька змінна з ключем
`HOST`/`PORT` заборонена валідацією.

### A4. Посилання — `src/engine/variables/references.ts`

```ts
export interface VariableRef {
  nodeName: string | null; // null — посилання на свій вузол: ${{KEY}}
  key: string;
  raw: string;             // '${{postgres.DATABASE_URL}}'
  start: number;
  end: number;
}
export function parseReferences(value: string): VariableRef[];
```

Синтаксис: `${{KEY}}` або `${{node-name.KEY}}`, пробіли всередині дужок
допускаються (`${{ api.PORT }}`). Некоректне (`${{}}`, `${{a.b.c}}`) — не посилання,
лишається текстом.

### A5. Резолвінг — `src/engine/variables/resolve.ts`

```ts
export type ResolveProblem =
  | { kind: 'missing-node'; ref: string }
  | { kind: 'missing-key'; ref: string }
  | { kind: 'cycle'; ref: string; path: string[] }; // path: ['api.A', 'api.B', 'api.A']

export interface ResolvedVariable {
  key: string;
  value: string;        // нерозвʼязані посилання лишаються в тексті як є
  secret: boolean;      // true, якщо сама секретна або транзитивно посилається на секретну
  builtin: boolean;
  problems: ResolveProblem[]; // порожній — все ок
}

/** Спершу вбудовані, потім користувацькі в їхньому порядку. */
export function resolveNodeVariables(graph: InfraGraph, nodeId: NodeId): ResolvedVariable[];
```

Тести: самопосилання, крос-посилання, ланцюжок через 3 вузли, вбудовані,
відсутній вузол, відсутній ключ, цикл (зокрема між двома вузлами), успадкування
секретності.

### A6. Ребра — `src/engine/graph/edges.ts`

```ts
export interface DependencyEdge {
  id: string;            // `${kind}:${sourceId}->${targetId}` — детерміновано
  sourceId: NodeId;      // хто використовує (api)
  targetId: NodeId;      // кого використовують (postgres)
  kind: 'reference' | 'route';
  labels: string[];      // reference: ключі змінних source; route: 'host/pathPrefix' ('*' якщо host порожній)
}
export function deriveEdges(graph: InfraGraph): DependencyEdge[];
```

Одне ребро на пару (source, target, kind). Самопосилання й посилання на
неіснуючий вузол ребер не дають.

### A7. Фабрики — `src/engine/graph/factories.ts`

```ts
export type NewNodeSpec =
  | { kind: 'app' }
  | { kind: 'database'; engine: DatabaseEngine }
  | { kind: 'proxy'; engine: ProxyEngine };

export const CONNECTION_VARIABLE: Record<DatabaseEngine, string>;
// postgres: DATABASE_URL, mysql: DATABASE_URL, redis: REDIS_URL, mongo: MONGO_URL

export function createNode(spec: NewNodeSpec, graph: InfraGraph, random: Random): InfraNode;
export function createEmptyProject(name: string, random: Random, now: Date): LabProject;
```

Дефолти (імʼя через `uniqueName`):

| Вузол | Імʼя | Деталі |
| --- | --- | --- |
| app | `app` | image `node:22-alpine`, startCommand `null`, listen `0.0.0.0:3000 http`, replicas 1, healthcheck `null`, cpu 0.5, 512 MB, змінні: `NODE_ENV=production` |
| postgres | `postgres` | v`17`, `0.0.0.0:5432 tcp`, volume 10 GB; `POSTGRES_USER=app`, `POSTGRES_PASSWORD=<secret 24>` (secret), `POSTGRES_DB=app`, `DATABASE_URL=postgresql://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{HOST}}:${{PORT}}/${{POSTGRES_DB}}` |
| mysql | `mysql` | v`8.4`, `:3306 tcp`, volume 10 GB; `MYSQL_USER=app`, `MYSQL_PASSWORD` (secret), `MYSQL_ROOT_PASSWORD` (secret), `MYSQL_DATABASE=app`, `DATABASE_URL=mysql://${{MYSQL_USER}}:${{MYSQL_PASSWORD}}@${{HOST}}:${{PORT}}/${{MYSQL_DATABASE}}` |
| redis | `redis` | v`8`, `:6379 tcp`, volume 1 GB; `REDIS_PASSWORD` (secret), `REDIS_URL=redis://default:${{REDIS_PASSWORD}}@${{HOST}}:${{PORT}}` |
| mongo | `mongo` | v`8`, `:27017 tcp`, volume 10 GB; `MONGO_INITDB_ROOT_USERNAME=root`, `MONGO_INITDB_ROOT_PASSWORD` (secret), `MONGO_URL=mongodb://${{MONGO_INITDB_ROOT_USERNAME}}:${{MONGO_INITDB_ROOT_PASSWORD}}@${{HOST}}:${{PORT}}` |
| caddy / nginx / traefik | `caddy` / `nginx` / `traefik` | listen `0.0.0.0:80 http` і `0.0.0.0:443 http`, routes `[]`, змінних немає |

Секрет у `DATABASE_URL` автоматично робить його секретним при резолвінгу (A5).

### A8. Операції — `src/engine/graph/operations.ts`

```ts
export type OperationResult = { ok: true; message: string } | { ok: false; reason: string };

export function addNode(graph: InfraGraph, node: InfraNode): void;
/** Видаляє вузол і маршрути проксі, що на нього вказують. Посилання в змінних
 *  інших вузлів лишаються — резолвінг покаже їх як missing-node (це навчально). */
export function removeNode(graph: InfraGraph, id: NodeId): void;
/** Перейменовує і переписує всі `${{old.X}}` → `${{new.X}}` у всіх вузлах. */
export function renameNode(graph: InfraGraph, id: NodeId, newName: string): OperationResult;
export function connect(graph: InfraGraph, sourceId: NodeId, targetId: NodeId, random: Random): OperationResult;
export function disconnect(graph: InfraGraph, edge: DependencyEdge): OperationResult;
```

Правила `connect` (тексти — англійською, пояснюють «чому»):

- source === target → помилка.
- source — база → помилка: «Databases don't open connections to other services. Connect from the app to the database instead.»
- target без жодного `listen` → помилка: «<name> doesn't listen on any port, so nothing can connect to it.»
- Уже є ребро того ж виду між ними → помилка «already connected».
- **source — проксі:** додати маршрут `{ host: '', pathPrefix: '/', targetId, targetPort: перший порт цілі }`. Якщо маршрут `''` + `/` уже зайнятий — `pathPrefix: '/<target-name>'`. Повідомлення: «caddy now routes / to api:3000».
- **target — база:** додати в source змінну `CONNECTION_VARIABLE[engine] = ${{<target>.<KEY>}}`. Якщо ключ у source зайнятий — `<TARGET_NAME_UPPER_SNAKE>_<KEY>` (наприклад `POSTGRES_2_DATABASE_URL`).
- **інше (app/proxy як target):** у source змінна `<TARGET_NAME_UPPER_SNAKE>_URL = http://${{<target>.HOST}}:${{<target>.PORT}}`.

`disconnect`: reference — видалити з source усі змінні, що посилаються на target;
route — видалити всі маршрути source → target. Повідомлення описує, що прибрано.

### A9. Шаблони — `src/content/templates.ts`

Не рушій, але чистий TS (без React). Будуються через фабрики й `connect`, щоб
бути консистентними.

```ts
export interface ProjectTemplate {
  id: 'blank' | 'node-postgres' | 'fullstack';
  name: string;
  description: string;
  build(random: Random, now: Date): LabProject; // із заповненим layout
}
export const PROJECT_TEMPLATES: readonly ProjectTemplate[];
```

- `blank` — порожній.
- `node-postgres` — `api` (app) → `postgres`.
- `fullstack` — `caddy` → `web` (app, image `nginx:alpine`, listen `:80`) на `/`,
  `caddy` → `api` на `/api`, `api` → `postgres`, `api` → `redis`.

Тест: кожен шаблон проходить `parseProject` і не має жодної `problem` у
резолвінгу жодного вузла.

---

## Частина B — стор, збереження, UI

### B1. Стор — `src/store/`

Zustand + immer, `enablePatches()`.

- Стан: `project: LabProject | null`, `selectedNodeId: NodeId | null`,
  `history: { past: PatchPair[]; future: PatchPair[] }` (ліміт 100),
  `toast: { kind: 'info' | 'error'; text: string } | null`.
- Кожна зміна моделі йде через одну функцію `commit(label, recipe)`:
  `produceWithPatches` над `project`, пара патчів — в `past`, `future` очищується,
  `updatedAt` оновлюється.
- Пересування вузла комітиться лише на `onNodeDragStop` (не на кожен кадр).
- Виділення не потрапляє в історію.
- `undo()` / `redo()` через `applyPatches`.
- Дії: `addNode(spec, position)`, `removeNode(id)`, `renameNode(id, name)`,
  `updateNode(id, recipe: (node: InfraNode) => void)`, `connect`, `disconnect`,
  `moveNode`, `select`, `loadProject`, `newProject(templateId)`, `renameProject`.
  Результати `OperationResult` показуються як toast.
- `Random` для браузера — `src/store/browserRandom.ts` (`crypto.randomUUID`,
  `crypto.getRandomValues`).

### B2. Збереження — `src/store/persistence.ts`

Пакет `idb`. БД `infra-lab`, store `projects` (keyPath `id`).
`listProjects(): {id, name, updatedAt}[]`, `loadProject(id)`, `saveProject(p)`,
`deleteProject(id)`. Автозбереження з debounce 500 мс на кожну зміну `project`.
`localStorage['infra-lab:last-project']` — останній відкритий; при старті
відкривається він, а якщо нема — діалог вибору шаблону.
Завантажене з IndexedDB теж проходить `parseProject`.

### B3. UI (усе англійською)

Темний, акуратний, у дусі Railway — без копіювання їхнього дизайну. Radix
(`radix-ui`) для Dialog, Tabs, DropdownMenu, Tooltip; іконки `lucide-react`.

**Верхня панель:** логотип, меню проєкту (DropdownMenu: New from template…,
Open… (список з IndexedDB), Rename, Export JSON, Import JSON, Delete),
кнопки Undo/Redo (з disabled-станом), гарячі клавіші `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y`,
`Delete`/`Backspace` для виділеного вузла (не коли фокус в інпуті).

**Ліва панель «Add»:** App service; Database → Postgres, MySQL, Redis, MongoDB;
Proxy → Caddy, nginx, Traefik. Клік додає вузол у центр видимої області.

**Канвас (React Flow):**
- Кастомна картка вузла: іконка за видом/рушієм, імʼя, підзаголовок (image або
  `postgres 17`), бейдж `×N` для replicas > 1, чіпи портів (`:3000`). Якщо в
  резолвінгу вузла є problems — жовтий індикатор із підказкою.
- Ребра з `deriveEdges`: reference — пунктир, route — суцільна; підпис —
  `labels` через кому; клік по ребру виділяє його, `Delete` → `disconnect`.
- Протягування від handle до вузла → `connect`, результат — toast.

**Права панель** (відкрита, коли є виділений вузол), вкладки:
- **Settings:** імʼя (валідація на blur/Enter, помилка під полем, rename лише
  коли валідно); app — source (image / repo + dockerfile), start command, replicas,
  healthcheck (вкл/викл, path, interval), CPU, RAM; database — engine (тільки
  показ), version, volume (вкл/викл, розмір); proxy — engine (показ).
  Кнопка Delete service.
- **Variables:** таблиця: key, value (сирий), resolved value (секрети замасковані
  `••••••`, кнопка-око показує), помилки резолвінгу червоним під рядком;
  вбудовані `HOST`/`PORT` зверху, сірі, лише читання. Додати / редагувати /
  видалити / перемкнути secret. Валідація ключа через `validateVariableKey`.
- **Networking:** список `listen`: address (select з трьома значеннями),
  port (1–65535), protocol; додати/видалити. Для proxy — редактор маршрутів:
  host, path prefix, target (select з вузлів), target port.

**Пояснення:** `src/content/help.ts` — `Record<HelpTopic, { title: string; body: string; docsUrl?: string }>`.
Іконка «?» з Tooltip біля полів: listen address (чому `127.0.0.1` недоступний
ззовні контейнера), port, replicas, healthcheck, volume (що буде з даними без нього),
secret variable, variable references, proxy route. Коротко, по суті, англійською,
з посиланням на офіційну документацію (Docker, Railway, Caddy тощо).

**Порожній канвас:** підказка «Add a service from the left panel or start from a template» з кнопкою відкриття діалогу шаблонів.

---

## Готово, коли

- Усі перевірки зелені: lint, typecheck, тести (рушій покритий за пунктами A),
  build.
- Можна: обрати шаблон `fullstack`, додати ще сервіс, протягнути стрілку,
  перейменувати `postgres` → `db` (посилання оновились), зробити undo/redo,
  закрити вкладку, відкрити знову — усе на місці; експортувати JSON і
  імпортувати назад.
