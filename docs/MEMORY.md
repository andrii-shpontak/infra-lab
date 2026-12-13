# Памʼять проєкту

Контекст, який легко забути. Оновлюємо щоразу, коли щось зʼясували.

## Що хоче користувач (2026-12-08)

- Фулстек-розробник, хоче розібратися в prod-інфраструктурі: середовища
  prod/stage/dev, репліки, бази, порти, як сервіси конектяться, відкрити/закрити
  доступ, Caddy, nginx, згодом Kubernetes.
- Інтерактивно, UI схожий на Railway, але з детальним налаштуванням.
- Різні сервери й провайдери: «це на одному сервері, це на другому», AWS, Cloudflare.
- Тільки для себе, хостинг — GitHub Pages. Google-документ — лише якщо справді треба.
- Готовий отримувати поради.

## Рішення користувача (2026-12-08)

- Інтерфейс англійською (терміни як у документації).
- План погоджено, стартуємо M0. GitHub-репозиторію поки немає — усе локально,
  без remote, комітів і пушів.

## Відкриті питання

- [ ] Назва GitHub-репозиторію (поки `infra-lab`).

## Пастки

- `@xyflow/react` 13: `onNodesChange` отримує `NodeChangeset` (`.toArray()`), проп
  `forceColorMode` замість `colorMode`, `useStoreApi` немає.
- `connectionRadius` «примагнічує» кинуту стрілку до власного handle джерела,
  тому зʼєднання робиться лише в `onConnectEnd`: ціль — картка під курсором.
- Атрибуцію React Flow не ховаємо (без Pro-підписки це не можна) — лише приглушена через CSS.
- Розвʼязане значення, що посилається на секрет, теж секретне (`resolved.secret`) —
  маскувати треба за ним, а не за `variable.secret`.
- Формат проєкту версійований (`schemaVersion`); старі версії мігруються в
  `src/engine/model/migrations.ts` до валідації. Нова версія = міграція + фікстура
  справжнього старого файлу в тестах.
- Topology view — лише авто-лейаут (elkjs), позиції не зберігаються. Групам
  потрібен верхній `elk.padding` під заголовок, інакше картки його перекривають.
- Шаблон «Two clouds, one app» навмисно містить пастку для M3: `api` стукає в
  `postgres:5432` за Docker-іменем, а `postgres` на іншому сервері.
- `PortPublish.hostAddress` — будь-яка IPv4 (з M3). Чи існує адреса на сервері,
  схема навмисно не перевіряє: відʼєднання мережі не має ламати завантаження
  проєкту. Перевіряє `publishAddressProblem`, а trace вважає таку публікацію
  неіснуючою (контейнер не стартував, як у справжньому Docker).
- Trace — єдине джерело правди: матриця доступності й аудит не мають власної
  логіки мережі, вони лише запускають `trace` з потрібними запитами.
- Dev-сервер, запущений через `npx vite`, не зупиняється вбивством PID обгортки
  `npx`: дочірній `vite` лишається жити. Зупиняти PID самого `vite` з `pgrep -af vite`.
- Середовища ділять лише сервіси; сервери, мережі й DNS-зони спільні (рішення 004).
  Пошук сервісу за імʼям — завжди через `findNodeByName(graph, environmentId, name)`.
- `addEnvironment` і `promoteChanges` роблять `structuredClone` вузлів, а він падає
  на immer-чернетці: стор передає їм `structuredClone(current(draft.graph))` і
  присвоює результат назад. Undo таких дій замінює граф цілком.
- Знахідка аудиту між середовищами належить середовищу першого сервісу в `at`,
  тож першим ставимо того, кому виправляти (менш важливе середовище, `TIER_RANK`).
- `pkill -f "<рядок>"` вбиває й власну оболонку, якщо рядок є в її команді.
- Docker не дає назвати мережу `default` (і `bridge`/`host`/`none`): генератор
  пише для неї `{}` без `name:`, і compose створює `<env>_default` — така мережа
  між проєктами compose не спільна, про це є нотатка генератора.
- Локальний override переносить порти < 1024 на +8000 (80 → 8080, 443 → 8443):
  на ноуті 80/443 часто зайняті. Сайти — `<host>.localhost`, браузер і curl
  резолвлять їх у 127.0.0.1.
- Снапшоти генераторів (`src/engine/generators/__snapshots__`) у `.prettierignore`:
  `prettier --write` ламає їх.
- Перевірка конфігів справжніми інструментами: `docker compose config`,
  `caddy validate`, `nginx -t` через `docker run --rm`; після живого запуску —
  `docker compose down -v`.
- Проксі на іншому сервері досягає апстрім не через Docker DNS, а за приватною IP:
  апстрім має опублікувати порт на адресі спільної приватної мережі (або `0.0.0.0`),
  інакше trace лишає пояснення про Docker DNS. Місія 11 і пули між серверами тримаються на цьому.
  Генератори пишуть для такого маршруту ту саму IP:порт (`routes.ts`, `serverAddresses`).

## M8: Cloudflare і AWS (рушій)

- Сторінки документації AWS на вигадану адресу віддають 200 (soft-404): `curl`
  недостатньо, перевіряй `<title>` сторінки (справжня має вигляд «Тема - Книга», у
  підробної лише назва книги). Cloudflare віддає чесний 404.
- Публічна підмережа AWS — це маршрут `0.0.0.0/0` на IGW, а не прапорець. Публічна IP
  у приватній підмережі нічого не дає; NAT має стояти в публічній підмережі, а
  приватні підмережі — вказувати на нього (`route: 'nat-gateway'`).
- Джерело правила `sg:<імʼя сервера>` працює лише по приватній IP всередині VPC і лише у
  хмарному фаєрволі AWS; перейменування сервера переписує всі такі посилання.
- Імʼя хоста в SG (`sg:alb`) — це імʼя вузла-ALB, тож ціль має дозволяти саме його.
- Режими SSL: у Flexible Cloudflare ходить на origin по http:80 (8443 → 8080), тому
  Caddy з іменним маршрутом і `tls` ≠ off дає петлю `ERR_TOO_MANY_REDIRECTS`; петля
  змодельована лише для Caddy. Прямий https на проксі з `tls: 'off'` тепер падає.
- Тунель (`cloudflared`) оминає хмарний фаєрвол, ufw і публікації портів: trace не
  дивиться на них, а в аудиті origin-open лишається лише прямий доступ за IP.
- Кеш у симуляції зменшує навантаження на origin за `hitRatioPercent` правила, що
  збіглося зі шляхом входу (HIT віддається навіть при мертвому origin).
- RDS: змінна `HOST` бази — endpoint, а не імʼя сервісу (`builtinVariables(node, graph)`);
  у compose база на RDS не потрапляє.
- Нова відповідь trace (`reached` із ціллю — відправником) для egress: окремий вид
  outcome зламав би else-гілку TracePanel.
- Міграції: v4 → v5 додає підмережі до VPC без підмереж лише для AWS; фікстура
  `src/engine/model/__fixtures__/v4-clouds.json` — справжній v4-файл.
- Тести, що додають вузли після `build` місії, мають брати id з `learnerRandom()`:
  новий `createCounterRandom()` дає ті самі `id-1`, `id-2` і ламає граф.

## M8: Cloudflare і AWS (UI)

- Редактор підмереж у UI має сам стерегти інваріанти `cloudInvariants.ts` (CIDR у межах VPC,
  без перетинів, NAT лише в публічній підмережі, інтерфейс у своєму CIDR): стор не валідує
  проєкт після правок, тож зламаний стан зберігся б і не завантажився. Логіка — `src/ui/inspector/cloudLogic.ts`.
- `validateFirewallRule` приймає `sg:<імʼя>`, але лише AWS-фаєрвол дозволяє таке джерело
  (`firewallRuleProblem`); ufw і не-AWS відхиляють.
- Вузол Cloudflare на топології зʼявляється, лише коли є проксований запис або розміщений
  `cloudflared`; пряме ребро зони до хоста лишається, щоб підсвітка трасування не ламалась.
- Перевірити рендер інспекторів без браузера можна через `renderToString`, але zustand
  віддає серверу `getInitialState()`: у тимчасовому тесті підміняй його на `getState`.

## M9: Kubernetes (рушій і контент)

- Namespace = середовище. Кластер — `Host` з `kind: 'kubernetes-cluster'` і `host.kubernetes`;
  Ingress — `ProxyNode` з `engine: 'ingress'`, а не окремий вид вузла (працює лише з ingress controller).
- Адреси кластера не зберігаються, а виводяться (`kubernetesAddresses` у `graph/kubernetes.ts`):
  IP вузлів, IP LoadBalancer (192.0.2.10–250), ClusterIP (10.96.x), автоматичні NodePort (30000–32767).
  Для DNS використовується `cluster.publicIp` — адреса ingress controller.
- Семантика NetworkPolicy: без політики, що обирає под, — відкрито («no isolation by default»);
  правило без `fromServices` = усі поди namespace; без `fromServices` з `fromIngress` = лише
  ingress controller; порожні `ports` = усі порти; зовнішній трафік (LB/NodePort) до обраного
  пода завжди відкидається. flannel ігнорує політики (попередження, не блок).
- Узгодження з сервісом на кластері: `DATABASE_CPU_REQUEST` (0.5) спільний для маніфестів і симуляції;
  у моделі база не має resources.
- Генератор `k8s/`: base береться з першого середовища, кожен overlay замінює відмінні обʼєкти
  патчем. Верхній `$patch: replace` у kustomize НЕ прибирає поля, яких немає в overlay, тому
  `$patch: replace` ставиться всередині `spec`/`data`/`annotations`, а відсутні секції — `null`.
  Перевірено справжніми `kubectl kustomize` (registry.k8s.io/kubectl:v1.32.0) і
  `kubeconform -strict -summary` на кожному overlay.
- PostgreSQL у StatefulSet із PVC: `PGDATA` має вказувати у підтеку точки монтування
  (`.../data/pgdata`), бо в корені нового тому є `lost+found`, і `initdb` відмовляється.
- Секрети в `base/` — лише `${KEY}`; справжні значення в `overlays/<env>/<service>.env`
  (у `.gitignore`) через `secretGenerator` з `behavior: replace`.
- Симуляція: планувальник розкладає поди по вузлах за CPU requests, без місця — Pending;
  `kill-node` виселяє поди через 30 с, заміна стартує ще 10 с; HPA потребує metrics-server і
  CPU request; Service бере лише Ready-поди.
- Міграція v5 → v6: `kubernetes: null` у хостах, `networkPolicies: []`, `listen: []` в ingress-проксі;
  фікстура `v5-clouds.json` — v4-файл після ручного застосування міграції v4 → v5.
- Перейменування й видалення сервісу переписують/прибирають його імʼя в `networkPolicies`.
- Місія 15: ключові цілі (`keep`) — api/worker → postgres і ingress → web/api, бо на старті без
  політик усе працює; нові цілі — default-deny, web заблокований, CNI не flannel.

## M10 Terraform

- Генератор `src/engine/generators/terraform/`: `terraformFiles(graph, notes)` викликається з `generate.ts`;
  проєкт без серверів і DNS-зон теки не отримує. Файли: `versions.tf`, `variables.tf`, `outputs.tf`,
  `README.md`, `hetzner.tf`/`digitalocean.tf`/`aws.tf`/`cloudflare.tf`, `dns.tf`, `unmanaged.tf`
  (коментарі для home-серверів, k3s/GKE/AKS). Мова файлу в Config view — `shell`: нову мову не додавали,
  щоб не чіпати `ConfigView`/`highlight` (там вичерпний `switch`); `#`-коментарі й рядки підсвічуються так само.
- Версії провайдерів закріплені на мажорі: cloudflare `~> 4.40` (у v5 `cloudflare_record` перейменовано,
  `cloudflare_zone_settings_override` зник), aws `~> 5.80`, hcloud, digitalocean і `timohirt/hetznerdns` для Hetzner DNS.
- `terraform fmt -check` вимагає вирівняних `=` у суміжних атрибутах: `Hcl.attrs()` вирівнює групу;
  багаторядкові значення й вкладені блоки розривають групу. Однорядкові обʼєкти (`tags = { Name = "x" }`) fmt не чіпає.
- `${` і `%{` у текстах моделі екрануються подвоєнням `$`; у `replaceAll` рядок-заміна з двома `$` дає один `$`,
  тому заміна — функцією.
- Опис правила Security Group приймає вузький набір символів (апостроф не проходить `validate`) — `sgText` у `aws.ts`.
- DNS-записи зі значенням-IP сервера або endpoint ALB/RDS посилаються на ресурс (`hcloud_server.x.ipv4_address`,
  `aws_lb.x.dns_name`), бо адреси 203.0.113.x у моделі документаційні. `valueRefs` заповнюють файли
  провайдерів, тож `dns.tf` генерується після них.
- AWS-сервер без підмережі VPC потрапляє в default VPC (`data "aws_vpc" "default"`); ALB потребує підмереж у двох зонах.
- RDS: `manage_master_user_password = true` (пароль у Secrets Manager), жодних секретів у файлах; redis/mongo
  на RDS не існують: генерується postgres і нотатка.
- WAF і кеш Cloudflare не генеруються (rulesets нестабільні між мажорами): коментар, нотатка й `cloudflare.md`.
- Функції з префіксом `use` лінтер вважає React-хуками: помічник змінних називається `addVariable`.
- Перевірка справжнім інструментом: `hashicorp/terraform:1.9` (`init -backend=false`, `validate`, `fmt -check -recursive`)
  на `terraform/` кожного snapshot-проєкту. У zsh змінна з командою не розбивається на слова: обгортай у функцію.
- `vitest run -u <файл>` оновив snapshot усього набору (шлях після `-u` читається як значення прапорця):
  став фільтр перед `-u`, інакше оновиться все.

## M10: SQL, посилання, термінал

- PGlite вантажиться динамічним `import()` у `src/ui/sql/database.ts`: у головний чанк не потрапляє
  (wasm 9,5 МБ / ~3,5 МБ gzip, `.data` 6,3 МБ, окремий чанк JS ~0,5 МБ). Збірка Vite 8 сама кладе їх у
  `assets/` і резолвить відносно `base: './'` (перевірено на піддиректорії); `optimizeDeps.exclude` у dev не знадобився.
- `exec()` у PGlite виконує багатооператорний рядок як одну неявну транзакцію: помилка в останньому
  запиті відкочує всі попередні. Тому скрипт ділиться на запити (`splitStatements`) і біжить по одному.
- Помилки PGlite: клас мінімізований, тож `instanceof`/імʼя не годяться; брати `message` і `code` з `Error`.
- База PGlite — `Map<nodeId, Promise<PGlite>>` у модулі: живе до перезавантаження сторінки, Reset її закриває.
  Невдале завантаження (офлайн) з кешу видаляється, інакше повтор після відновлення мережі не спрацює.
- Урок місії 10 не вміє нести дії, тому кнопка «Try it in SQL» живе в `MissionPanel` (лише для `zero-downtime`);
  вкладку інспектора відкриває `requestInspectorTab` (`key` у `Tabs.Root` змінюється разом із запитом).
- Посилання `#p=`: JSON → deflate → base64url. Секрети (`secret: true`) обнуляються до кодування;
  розпаковка обмежена 16 МБ (zip-бомба), payload — 64 КБ. Відкриття завжди через діалог, проєкт отримує новий id.
- `TraceSource` має новий вид `{ kind: 'host' }` — оболонка на сервері поза контейнером: без Docker DNS-імен,
  з адресою сервера. Термінал і Trace-панель («Shell on <server>») використовують його однаково.
- Термінал: кожен збій = `# why:` з останнього hop-а, що впав (`whyOf`); «Show in trace» відкриває той самий
  запит. `curl` з `localhost` на сервері не йде в trace (там «localhost — твоя машина»), а дивиться на публікації портів.
- ICMP у моделі не існує: `ping` відповідає, якщо адреса належить проєкту (сервер, Cloudflare, loopback,
  приватна адреса спільної мережі). Пояснення — у `help` і в `# why:` невдалого ping.
- ufw не блокує опубліковані порти Docker, тому тест «connection refused» мусить спершу відкрити порт у ufw,
  інакше замість refused буде timeout (так і в trace).
- `ss`/`docker`/`kubectl` не вигадують даних: слухачі, контейнери, образи (зі згенерованого compose),
  ClusterIP/NodePort (`kubernetesAddresses`) і імена політик (як у генераторі k8s) беруться з моделі.
- Місія 16 (debug-from-terminal): друга поломка — Cloud Firewall без 443, а не ufw: Docker-публікація обходить ufw
  (trace дає лише `warn`), тож ufw не може заблокувати 443 за Caddy у Docker. ufw у місії дозволяє 22/80/443 як
  червоний оселедець (`ufw status verbose` це показує). Цілі «досліджено в терміналі» немає: історія терміналу не
  входить у граф, чесно це не перевірити.
- Мова `terraform` у `FileLanguage`; підсвітка HCL — `tokenizeHcl` у `ui/config/highlight.ts`.
- Запит вкладки інспектора позначається `consumed` (а не видаляється), щоб ключ ремонту `Tabs.Root` не мінявся.

## Пастки: поведінка рушія проти справжніх інструментів

- nginx: Host без `server_name` потрапляє на default-сервер порту — `default_server` або ПЕРШИЙ блок `server`, і той його обслуговує (200, на 443 ще й віддає свій сертифікат). Тому генератор завжди пише явний catch-all (`listen 80 default_server`, `listen 443 ssl default_server`, `ssl_reject_handshake on`, `return 444`; потребує nginx ≥ 1.19.4, у compose — 1.27). Якщо є route без host, він сам default на 80, а 443 отримує окремий reject-блок. Trace: невідомий Host по http → `curl: (52) Empty reply`, по https → TLS alert `unrecognized name`. Перевірено `nginx -t` у `nginx:1.27-alpine`.
- Caddy: блок без host генерується як `:80 {}` — сертифіката для IP чи невідомого імені немає, тож https на такий route → TLS alert (у Cloudflare Full — 525). Шаблон multi-cloud тому має route з `api.example.com`, а не порожній host.
- Cloudflare SSL/TLS Off: https-запит редіректиться 301 на http (а не «https не обслуговується»); далі trace йде по http до origin, як у Flexible.
- AWS ALB: якщо ВСІ зареєстровані цілі unhealthy — fail-open, запити йдуть на всі (не 502); без цілей — 503. З'єднання ALB → ціль, яке SG відкидає, — 504 (timeout), відмова/reset — 502. `Run.albTarget` вмикає це в `symptom()`.
- Docker `healthcheck` сам по собі НЕ прибирає контейнер з upstream проксі чи Docker DNS. Трафік стримують: активні health checks проксі (Caddy `health_uri`), Traefik (Docker provider пропускає unhealthy), readiness у кластері, ALB. Open source nginx має лише пасивні (`max_fails`): «Active» для nginx у симуляції = none. docker-rollout/Swarm чекають healthy перед зупинкою старого — rolling/canary у симуляції це зберігають (`isHealthy` у `deploy.ts`). Місія 10 тепер вимагає healthcheck + Health checks: Active на caddy (blue-green вистачає healthcheck, бо перемикає розгортання).
- k3s ставить Traefik у `kube-system`; `ingressControllerNamespace()` (graph/kubernetes.ts) дає namespace для NetworkPolicy і `kubectl describe`. Інші дистрибутиви: `traefik`; ingress-nginx: `ingress-nginx`. Перевірено `kubeconform -strict`.
- Docker обходить ufw: реальні варіанти — публікація на 127.0.0.1, ланцюг iptables `DOCKER-USER` (його обслуговує `ufw-docker`), cloud firewall.
- WAF «challenge»: для curl — 403 зі сторінкою челенджу; браузер зазвичай проходить. Trace показує, що бачить скрипт.
- `vitest run -u <файл>` оновлює snapshot усього набору; ставити `-u` після шляху та `-t`. Prettier на snapshot-файлах не запускати.

## W1: аварії, «спершу діагноз», пакет, Changes (2026-12-11)

- Аварія — це згенерована місія з id `incident:<seed base36>-<level>`; шукати місію треба лише через
  `findMission` (`content/missions/registry.ts`), а не `MISSIONS.find`. Поломки знаходять обʼєкти за іменами,
  тож однаковий код дає ту саму аварію незалежно від `Random`.
- Шар поломки в каталозі — той, де trace справді показує перший провал (перевіряє тест), а не «логічний»:
  наприклад, `dns-stale-ip` — `routing`, `db-url-wrong-host` — `dns`.
- Назва аварії з кількома поломками береться із симптому, а не з першої поломки: назва поломки, якої ще не видно
  за іншою (443 закритий → 502 від проксі не видно), підказує відповідь.
- Діагноз — вибір ШАРУ зі списку правдоподібних шарів проєкту (`guessLayers`), без назв місць. Варіантами з
  хопів не можна: trace обривається на провалі, і правильною завжди була б остання кнопка.
- Поки провал не діагностовано: підсвітка шляху нейтральна, пакет не програється, деталі цілей і аудит сховані.
- `connectionRequest` для маршруту проксі на інший сервер дає `http://<приватна IP>:<hostPort>` (`privateUpstream`),
  як справжній проксі й генератор. Раніше аудит хибно казав «caddy can't reach api» у стеках на двох серверах (і в місії 12).
- Оверлей пакета — у `ViewportPortal` з `z-[2000]`: React Flow піднімає виділену картку до z-index 1000.
- Зміна адреси прослуховування не змінює жодного згенерованого файлу (це конфіг самого застосунку), тож Changes
  для таких виправлень порожній — це правильно.
- Перше вікно без проєкту (шаблони + місії) не закривається Escape: у playwright спершу «Blank project».

## W2: логи, verify.sh, ACME, вартість, демо, імпорт, iptables (2026-12-11)

- ACME: `tls: 'auto'` більше не дає сертифікат «задарма». `acmeProblem` (`reachability/acme.ts`) трасує челендж від
  `internet` з `TraceRequest.purpose = 'acme'`: перший проксі одразу відповідає `reached` (челендж обробляє сам проксі,
  не апстрім), сертифікат не перевіряється — інакше рекурсія. Caddy має HTTP-01 і TLS-ALPN-01 (тож працює з закритим 80),
  nginx (certbot) і traefik — лише HTTP-01. Записи за Cloudflare (proxied) не перевіряються. Кеш — `WeakMap` за графом.
  Ingress (cert-manager) поки не моделюється.
- Логи (`terminal/logs.ts`) не мають власної мережевої логіки: помилки — із trace залежностей (стиль node → вид помилки),
  сертифікати — з `acmeProblem`, час — від фіксованої дати + `hash`. Події симуляції передаються через `simEvents`.
- `br-<id>` = `bridgeName(networkId)` у `terminal/format.ts`, спільний для `ip addr`, `docker network ls` і `iptables`.
  iptables — класичний вигляд Docker 27 (без DOCKER-FORWARD з Docker 28).
- verify.sh генерується в кожну теку `servers/<host>/<env>/`; README і verify.sh беруть перевірки з однієї `localChecks`.
  Zip ставить йому mode 755. `scripts/check-configs.sh` ганяє справжні інструменти по снапшотах (69 перевірок);
  CI — `.github/workflows/configs.yml` (real-tools + live-stack на proxy-caddy/proxy-nginx).
- Ціни вартості — лише в `engine/cost/prices.ts`, приблизні, з датою перевірки; EUR → USD фіксованим курсом.
- Демо: `ui/demo/script.ts` — чисті кроки поверх стору (тест проганяє їх без браузера), проєкт `Demo` з шаблону
  multi-cloud видаляється на Exit, якщо не обрано Keep. `#demo` читається після готовності стору.
- Імпорт Caddyfile/nginx.conf: парсинг завершується до будь-яких змін графа; `localhost:<port>` в апстрімі — пастка
  з нотаткою (у контейнері це сам проксі). Згенерований catch-all nginx (`return 444`) і порожній `events {}` пропускаються мовчки.

## W3: памʼять і диск, бекапи, cert-manager, мобільна версія, розбір після місії (2026-12-12)

- Схема v7: `AppNode.logging`, `AppPerformance.peakMemoryMb`/`logMbPerDay`, `Host.diskGb`, `DatabaseNode.backup`,
  `KubernetesCluster.certManager`. Міграція ставить `certManager: true` (як було), а новий кластер — `false`.
- `engine/resources/` — єдине джерело для trace, аудиту, симуляції й усіх команд терміналу (`docker ps/stats/inspect/
  system df/volume ls`, `free`, `dmesg`, `df`, `du`), тому числа між командами збігаються. Сервіс `restarting` лише коли
  мертві всі репліки; частковий OOM видно в `docker ps`, `docker inspect` і аудиті «N of M replicas».
- Диск — знімок через 90 днів (`UPTIME_DAYS`). `docker system df` навмисно не рахує json-логи, як справжній Docker.
- `containerState` не кешується: тести й хелпери місій мутують граф на місці, а розрахунок O(nodes).
- Бекап postgres: сайдкар `prodrigestivill/postgres-backup-local:<major>` (теги 10–19); off-site — `rclone/rclone:1`
  з `copy`, ніколи `sync` (після `down -v` порожній том стер би віддалені копії). `eeshugerman/postgres-backup-s3`
  відкинуто: немає тегів після 16. Для інших двигунів — команда дампу в README.
- cert-manager: без нього Ingress віддає fake-сертифікат контролера; з ним `acmeProblem` перевіряє HTTP-01 через Ingress
  (наближення публічним шляхом). ClusterIssuer генерується в `k8s/cluster/`, kubeconform для нього з `-ignore-missing-schemas`.
- Мобільна версія — нижче `(width < 48rem)`, той самий запит у `useIsMobile` і CSS; десктоп не змінено.
- Розбір після місії: журнал і стартовий граф у localStorage (запис не кидає помилок, ключі чистяться при видаленні
  проєкту й на старті). `graphChanges` — загальний обхід графа за id, секрети маскуються.
