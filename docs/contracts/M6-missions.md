# Контракт M6 — Місії 1–8

Джерело правди для реалізації M6. Типи зафіксовано в
`src/engine/missions/types.ts`. Змінювати типи — лише з погодження.

Ідея етапу: навчальний шлях від «першого деплою» до «Cloudflare попереду».
Місія — це стартовий проєкт з пасткою, історія, цілі, які рушій перевіряє
наживо, підказки від натяку до майже відповіді, і «що ти щойно вивчив» з
посиланнями на документацію.

Принципи:
- Ціль перевіряє **trace або аудит** — ті самі, що бачить користувач. Жодної
  окремої логіки мережі в місіях.
- Кожна місія має `keep`-цілі, щоб її не можна було «пройти» видаленням
  сервісу або закриттям усього (наприклад, «API досі досяжний»).
- Місію можна розвʼязати кількома правильними способами (127.0.0.1 чи хмарний
  фаєрвол) — цілі перевіряють результат, а не конкретний клік.
- Тексти — англійською, коротко, по-людськи, з конкретними іменами й IP.
  `detail` невиконаної цілі — це title хопу, де trace впав, або message
  знахідки аудиту.

---

## Частина A — рушій і контент

### A1. Перевірки — `src/engine/missions/checks.ts` (з тестами)

Будівельні блоки для цілей, усі повертають `GoalResult`:
- `reaches(graph, request, target: { environment?: string; service: string })`
  — trace дійшов (`reached`) до сервісу з цим імʼям (і середовищем, якщо
  задано). Інакше `detail` — title останнього fail-хопу, або `Reached <label>
  instead.`
- `blocked(graph, request)` — trace має `blocked`-результат. Інакше `detail`:
  `It still reaches <label>.`
- `auditClean(graph, ruleIds, filter?)` — `runAudit` без знахідок цих правил
  (опційний фільтр за сервісом). `detail` — message першої знахідки.
- `dependencyWorks(graph, from, to)` — для ребра `from → to` (`deriveEdges` +
  `connectionRequest`) trace дійшов до `to`. Нема ребра → `detail`: `<from>
  doesn't reference <to> any more.`
- `routedPrivately(graph, from, to)` — як `dependencyWorks`, і серед хопів є
  хоп з `at.type === 'network'` (приватна мережа/тунель).
- `servedThroughCloudflare(graph, request, service)` — дійшов, і є pass-хоп
  `cdn`.
- допоміжні: `findService(graph, name, environment?)`, `hostOf(...)`,
  `publicIpOf(graph, hostName)`.

Цілі в місіях будуються з цих блоків. IP береться з графа в момент перевірки,
сервери й сервіси шукаємо за іменем зі стартового проєкту (опис цілі називає
імʼя; перейменував сервер — ціль про це скаже в `detail`).

### A2. Оцінка — `src/engine/missions/evaluate.ts`

`evaluateMission(mission, graph): MissionProgress` — запускає всі `check`,
`complete` = усі `done`. Чиста, без кешу (кеш — в UI).

### A3. Місії — `src/content/missions/` (по файлу на місію + `index.ts` з `MISSIONS`)

Для кожної: `build` (стартовий проєкт, назва `Mission N: <title>`, одне
середовище production, якщо не сказано інше, реалістичні дефолти, позиції
карток), `brief` (2–3 абзаци), `topics`, `goals`, `hints` (3–4), `lessons`
(3–5, з посиланнями на офіційні доки). Тест на кожну місію:
1. стартовий стан: усі `keep`-цілі виконані, жодна звичайна — ні;
2. **розвʼязок** (функція в тесті, що робить те, що зробив би гравець через
   UI — тими самими операціями рушія) → `complete: true`;
3. «шахрайський» розвʼязок (видалити сервіс / закрити все) → `complete: false`.

1. **first-deploy — First deploy.** Сервер Hetzner `web-1` з хмарним
   фаєрволом (увімкнений, дозволено лише 22/tcp з усього світу — як радить
   Hetzner), сервіс `hello` (app, `listen 0.0.0.0:3000`, розміщений, без
   публікації). Цілі: `http://<web-1 IP>:3000` з інтернету доходить до hello;
   keep — `ssh root@<web-1 IP>` з ноута доходить до сервера. Вчить: публікація
   порту + хмарний фаєрвол (два шари).
2. **localhost-trap — Why won't it open?** Те саме, але hello опублікований
   `0.0.0.0:3000→3000`, фаєрвол дозволяє 3000, а hello слухає `127.0.0.1:3000`.
   Ціль: `http://<IP>:3000` доходить. Brief прямо радить відкрити Trace.
3. **reverse-proxy — Put a proxy in front.** Стан після місії 1 + зона
   `example.com` (provider hetzner-dns) із записом `app` → IP web-1. Цілі:
   `https://app.example.com` доходить до hello; `http://<IP>:3000` з інтернету
   заблоковано. Keep: SSH. Вчить: Caddy, автоматичний HTTPS, 80/443, проксі
   говорить з апкою через Docker-мережу.
4. **database-holes — A database without holes.** `web-1`: caddy (80/443,
   маршрут `app.example.com` → api), api (`DATABASE_URL` на postgres),
   postgres опублікований `0.0.0.0:5432`, фаєрвол дозволяє 22, 80, 443, 5432.
   Цілі: `tcp://<IP>:5432` з інтернету заблоковано; `database-exposed` чисто.
   Keep: api → postgres працює (`dependencyWorks`); `https://app.example.com`
   доходить до api.
5. **docker-ufw — Docker ignores ufw.** Хмарний фаєрвол вимкнено, ufw
   увімкнено (22, 80, 443), caddy + api як у 4 без бази, плюс `admin`
   (app, 8080) опублікований `0.0.0.0:8080`. Brief: «ufw каже, що 8080
   закритий, але кожен може відкрити адмінку». Цілі: `http://<IP>:8080`
   заблоковано; `docker-bypasses-ufw` чисто. Keep: `https://app.example.com`
   доходить до api; admin розміщений (не видалений; `findService` + placement).
6. **staging — Staging next to production.** Full stack без web/redis: caddy,
   api, postgres на app-1, зона `example.com` (cloudflare, не proxied) із
   записом `api`, маршрут `api.example.com` → api. Цілі: є середовище з `tier:
   'staging'`, у ньому api і postgres; `https://api.stage.example.com`
   доходить до staging/api; staging/api → staging/postgres працює; аудит чистий
   за `shared-secret`, `cross-environment-connection`,
   `environments-share-network`, `port-conflict`, `route-not-reachable`. Keep:
   `https://api.example.com` доходить до production/api.
7. **two-machines — Two machines.** Hetzner `app-1` (caddy, api, postgres) і
   порожній `db-1` (той самий регіон), без приватної мережі. Цілі: postgres
   розміщений не на тому сервері, що api; api → postgres іде приватною
   мережею (`routedPrivately`); `tcp://<IP db-1>:5432` з інтернету
   заблоковано. Keep: `https://app.example.com` доходить до api.
8. **cloudflare-front — Cloudflare in front.** Стан після місії 3, але зона
   `example.com` у Cloudflare (не proxied), хмарний фаєрвол дозволяє 22, 80,
   443 з усього світу. Цілі: `https://app.example.com` іде через Cloudflare
   (`servedThroughCloudflare`); `https://<IP>/` з інтернету напряму
   заблоковано (origin відкритий лише для діапазонів Cloudflare). Keep: SSH з
   ноута. (Режими TLS і Tunnel — у M8, тоді місію розширимо.)

### A4. Експорт з `index.ts`

`evaluateMission`, блоки з `checks.ts`, типи.

---

## Частина B — UI

### B1. Стан

- `infra-lab:mission:<projectId>` → id місії (проєкт, створений з місії).
- `infra-lab:missions-completed` → список id пройдених.
- `infra-lab:mission-hints:<projectId>` → скільки підказок відкрито.
- Мемоізована оцінка (як `analysis.ts`): `useMissionProgress()`.
- Коли `complete` уперше стає `true` — додати в пройдені.

### B2. Список місій

Кнопка `Missions` (іконка GraduationCap) у TopBar і секція `Missions` у
діалозі нового проєкту / порожньому стані: картки 1–8 — номер, назва,
tagline, теми-чипи, ✓ якщо пройдено. Клік → новий проєкт з `build`,
прив'язаний до місії, відкритий у Topology view (місії 1–5, 7, 8) або
Services (6).

### B3. Панель місії

Плаваюча картка в правому верхньому куті канвасу (над мінікартою, під
`Show dependencies`), згортається до заголовка `Mission 3 · Put a proxy in
front  2/3`:
- brief (згортається після першого прочитання);
- цілі: ○/✓, `keep` — з позначкою `keep working`; під невиконаною — `detail`
  дрібно і кнопка `Trace`, що відкриває trace цілі в нижній панелі (наявний
  `openTrace`);
- `Hint` → наступна підказка (`Hint 2 of 4`);
- коли все виконано: стан «Mission complete» (анімація-галочка без
  бібліотек), список `What you just learned` з посиланнями, кнопка `Next
  mission`.
- Ціль, що була виконана і зламалась (`keep`), підсвічується червоним.

### B4. Довідка

`missions` — як працюють місії, що таке keep-цілі.

---

## Готово, коли

- lint, typecheck, тести, build — зелені; заборонені патерни відсутні.
- У браузері пройдено всі 8 місій від стартового стану до `Mission complete`
  (кліками в UI, як гравець; я перевіряю сам).
