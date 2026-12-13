# W2: логи, verify.sh + CI, ACME, вартість, демо, імпорт конфігів, iptables

Ідеї 4–10 зі списку «ВАУ». Загальні правила такі самі, як для W1:
- UI англійською, документація українською;
- без `any`, `as unknown as`, `@ts-ignore`, `@ts-expect-error` чи eslint-disable у не-тестовому коді;
- `src/engine/` — чистий TS без React і DOM, нова поведінка рушія йде разом із тестом;
- коментарі лише «чому»;
- нічого не комітимо.

Тести на цій машині запускаються лише в один потік, а флаг у файли не пишемо.

## A. Логи контейнерів (ідея 4)

Мета: `docker logs caddy` показує `dial tcp 172.18.0.3:8080: connect: connection refused`, тобто те саме, що побачив би адмін на справжньому сервері.

- Рушій: `src/engine/terminal/logs.ts`, функція `containerLogs(graph, node, options): string[]`. Вона нічого не вигадує, усе береться з моделі й trace.
  - **Рядки старту** за двигуном:
    - caddy: JSON-рядки `{"level":"info","ts":…,"msg":"serving initial configuration"}`;
    - nginx: `… [notice] 1#1: start worker processes`;
    - traefik: `level=info msg="Configuration loaded…"`;
    - postgres: `database system is ready to accept connections`;
    - mysql, redis, mongo: їхні справжні рядки готовності;
    - app: `listening on <address>:<port>` для кожного `listen`. Пастка localhost має бути видно: `listening on 127.0.0.1:3000`.
  - **Залежності.** Для кожного ребра залежності (вихідного маршруту проксі або змінної з посиланням) запускається `trace(connectionRequest(...))`. Якщо trace заблоковано, у лог іде рядок помилки у форматі двигуна:
    - app (node): `symptom` як є, наприклад `Error: connect ECONNREFUSED 10.0.0.3:5432` або `Error: getaddrinfo ENOTFOUND postgres`;
    - caddy: `{"level":"error","logger":"http.log.error","msg":"dial tcp <ip>:<port>: connect: connection refused"…}`; для DNS `dial tcp: lookup api on 127.0.0.11:53: no such host`; для таймауту `dial tcp <ip>:<port>: i/o timeout`;
    - nginx: `connect() failed (111: Connection refused) while connecting to upstream, … upstream: "http://<ip>:<port>/"`; `host not found in upstream "api:8080"` (через це nginx взагалі не стартує, тож у логах буде `[emerg]` і рядка старту немає); таймаут `upstream timed out (110: Connection timed out)`;
    - traefik: `level=error msg="… dial tcp …: connect: connection refused"`.
  - Вид помилки визначається з `symptom` trace від сервісу (стиль node: `ENOTFOUND` → dns, `ETIMEDOUT` → timeout, `ECONNREFUSED` → refused, інше → reset). Деталі trace в лог не копіюються.
  - **ACME.** Для проксі з `tls: 'auto'` у лог потрапляє результат видачі сертифіката для кожного іменного маршруту, з частини C: `certificate obtained successfully` або справжня помилка Let's Encrypt.
  - **Детермінізм.** Без `Date.now()`. Мітки часу відлічуються від фіксованої дати через `hash` з `format.ts`, тож однаковий граф дає однакові логи.
  - **Події симуляції.** Якщо в контексті є `events` (таймлайн, `TimelineEvent[]`), події з `at` цього сервісу додаються в кінець, наприклад `exited with code 137` для chaos чи `deploy` для деплою. `TerminalContext` отримує необовʼязкове поле `simEvents: TimelineEvent[] | null`. UI передає туди події поточної симуляції, якщо вона є.
- Термінал: `docker logs [--tail N | -n N] <name>` на сервері, де сервіс розміщено. Якщо сервісу на цьому сервері немає, відповідь `Error response from daemon: No such container: <name>`, а `# why:` пояснює, на якому сервері сервіс насправді. На кластері: `kubectl logs <pod|deploy/name> -n <env>`, з тим самим вмістом.
- Помилки в лозі — це не провал команди: `docker logs` завершується успішно.
- Оновити `HELP`.
- Тести на кожен двигун і вид помилки. Обовʼязково: caddy → api, коли api слухає 127.0.0.1, дає refused; api → postgres з неіснуючим іменем дає ENOTFOUND.

## B. iptables у терміналі (ідея 10)

Мета: показати, чому ufw не захищає опубліковані порти Docker.

- `iptables -S [CHAIN]` і `iptables -t nat -S [CHAIN]` на сервері (не на кластері, не на ноутбуці). Також приймати `sudo iptables …` і `iptables -L` з поясненням «use -S here».
- Вміст будується з моделі:
  - політики `-P INPUT DROP`, `-P FORWARD DROP`, `-P OUTPUT ACCEPT`, коли ufw увімкнено; інакше всі `ACCEPT`;
  - ланцюги Docker у класичному вигляді Docker 27: `DOCKER`, `DOCKER-ISOLATION-STAGE-1/2`, `DOCKER-USER`;
  - `-A FORWARD -j DOCKER-USER` і `-A FORWARD -j DOCKER-ISOLATION-STAGE-1` стоять ПЕРЕД `-A FORWARD -j ufw-before-logging-forward`;
  - на кожну опубліковану публікацію:
    - `-A DOCKER -d <container ip>/32 ! -i br-<id> -o br-<id> -p tcp -m tcp --dport <containerPort> -j ACCEPT`;
    - у nat `-A DOCKER [-d <hostAddress>/32 якщо не 0.0.0.0] ! -i br-<id> -p tcp -m tcp --dport <hostPort> -j DNAT --to-destination <container ip>:<containerPort>`;
  - `-A DOCKER-USER -j RETURN`;
  - правила ufw як `-A ufw-user-input -p tcp --dport N [-s CIDR] -j ACCEPT`.
- IP контейнерів і назви `br-<id>` мають збігатися з тим, що показують `docker network ls` і `ip addr`. Якщо там є власна схема, використати її. Інакше — детерміновано з CIDR мережі Docker.
- Після виводу коротке `# note:` (2 рядки): Docker пише свої правила в FORWARD до ланцюгів ufw, тому опублікований порт відкритий попри `ufw deny`. Закрити його можна через `DOCKER-USER` (ufw-docker), публікацію на 127.0.0.1 або хмарний фаєрвол.
- Тести: публікація `0.0.0.0:5432` → правило DNAT без `-d`; `127.0.0.1:5432` → з `-d 127.0.0.1/32`; ufw вимкнено → політики ACCEPT.

## C. ACME: сертифікат не видається (ідея 6)

Мета: зараз `tls: 'auto'` у trace завжди отримує сертифікат. Має бути як у житті: Let's Encrypt видає сертифікат лише тоді, коли може перевірити домен.

**Рушій (`src/engine/reachability/acme.ts`).**

Функція `acmeProblem(graph, proxy, host): AcmeProblem | null`:
- **Хто перевіряє.** Let's Encrypt — це джерело `internet`.
- **HTTP-01.** Трасується `http://<host>/.well-known/acme-challenge/probe` з `TraceRequest.purpose = 'acme'`. Нове необовʼязкове поле `purpose?: 'acme'` у `TraceRequest`. У такому trace перший проксі на глибині 1 одразу повертає `reached` до самого проксі: виклик челенджу обробляє проксі, а не апстрім. `presentCertificate` для purpose acme пропускається.
- **TLS-ALPN-01.** Лише caddy: Caddy за замовчуванням вміє і HTTP-01, і TLS-ALPN-01. Те саме для `https://<host>/` з purpose acme.
- **Успіх:** будь-який дозволений челендж дійшов (`reached`) саме до цього проксі (`target.id === proxy.id`). nginx (certbot) і traefik (`httpChallenge`) мають лише HTTP-01.
- **Провал:** `AcmeProblem { challenge, error: string, detail, fix, docsUrl }`. `error` — справжній текст помилки Let's Encrypt:
  - DNS не резолвиться: `urn:ietf:params:acme:error:dns :: DNS problem: NXDOMAIN looking up A for <host> - check that a DNS record exists for this domain`;
  - таймаут: `urn:ietf:params:acme:error:connection :: <ip>: Timeout during connect (likely firewall problem)`;
  - refused: `urn:ietf:params:acme:error:connection :: <ip>: Connection refused`;
  - дійшло до іншого сервісу або сервера (DNS дивиться не туди): `urn:ietf:params:acme:error:unauthorized :: Invalid response from http://<host>/.well-known/acme-challenge/…: 404`.
- **Записи за Cloudflare (proxied).** Не перевіряються, результат `null`: сертифікат видається через edge. Пояснення в коментарі одним реченням.
- **Кешування.** `WeakMap<InfraGraph, Map<string, AcmeProblem | null>>`: граф — незмінний знімок immer.
- **Використання в trace.** У `presentCertificate`, коли `tls === 'auto'` і `run.edge === null`, а запит іде напряму (purpose не acme): якщо `acmeProblem(...)` не `null`, це `block` з layer `proxy`.
  - Заголовок: `<proxy> has no certificate for <host>: Let's Encrypt could not validate it`.
  - Detail: `error` плюс пояснення челенджу.
  - Fix: з проблеми.
  - Symptom:
    - caddy: `curl: (35) TLS alert, internal error (Caddy has no certificate for <host>)`;
    - nginx: `nginx: [emerg] cannot load certificate "/etc/letsencrypt/live/<host>/fullchain.pem"`, бо nginx без файлу не стартує;
    - traefik: `curl: (60) SSL certificate problem: self-signed certificate (TRAEFIK DEFAULT CERT)`.
- **Ingress (cert-manager).** Та сама перевірка HTTP-01. Якщо вийде складно, ingress не чіпати й записати це в звіті.

**Інше в рушії.**
- Аудит: правило `acme-cannot-validate`, severity `error`, для кожного проксі з `auto` і кожного іменного маршруту, у якого є проблема.
- Перевірити всі наявні місії й шаблони: місія не повинна стати непрохідною. Якщо місія або шаблон тримався на тому, що 80 закритий при `auto`, виправити стартовий стан або рішення, щоб урок лишився правильним, і записати це в звіті.

**Місія 17 «Certificate won't issue»** (`src/content/missions/acme.ts`, номер 17, після місії 16).
- Старт: nginx (certbot, лише HTTP-01) з `tls: 'auto'`, маршрут `shop.example.com` → app `shop`.
- Хмарний фаєрвол дозволяє лише 22 і 443 («ми ж тільки HTTPS»).
- DNS-запис `shop` вказує на IP старого сервера, якого немає в проєкті.
- Цілі:
  - `https://shop.example.com` досягає `shop` (ключова);
  - сертифікат видано (немає `acme-cannot-validate`);
  - SSH лишається (keep).
- Уроки: HTTP-01 потребує відкритого 80 навіть для HTTPS-only сайту; DNS має вказувати на цей сервер ДО видачі; Caddy вміє ще й TLS-ALPN-01 на 443; за Cloudflare сертифікат отримує edge; ліміти Let's Encrypt (5 дублікатів на тиждень), тому для експериментів є staging-CA.
- Посилання на документацію: letsencrypt.org/docs/challenge-types/, letsencrypt.org/docs/rate-limits/, caddyserver.com/docs/automatic-https, eff-certbot.readthedocs.io.
- Тести: старт не пройдено, після обох виправлень пройдено; кожне виправлення окремо лишає ціль невиконаною з правильною причиною.

## D. verify.sh в експорті + CI (ідея 5)

**verify.sh.** У кожну теку `servers/<host>/<env>/`, де є `docker-compose.local.yml`, генерується `verify.sh` (мова `shell`). Скрипт:
1. `set -eu`; `trap` з `docker compose … down -v` на виході;
2. виконує `docker compose -f docker-compose.yml -f docker-compose.local.yml config -q`;
3. валідує проксі справжнім образом із compose: caddy — `caddy validate --config <Caddyfile.local> --adapter caddyfile`; nginx — `nginx -t`; traefik — пропустити з повідомленням;
4. виконує `up -d --wait` (з таймаутом);
5. запускає ті самі `curl`, що README пропонує в «In another terminal» (взяти з `readme.ts` спільною функцією, без дублювання), і на кожен друкує `PASS`/`FAIL` з кодом відповіді;
6. завершується з кодом ≠ 0, якщо щось упало.

README згадує `./verify.sh` у розділі «Run it locally». Снапшоти генераторів оновити.

**CI.**
- `scripts/check-configs.sh` проходить по `src/engine/generators/__snapshots__/*/` і запускає справжні інструменти в Docker:
  - `docker compose config -q` на кожну пару compose + local;
  - `caddy validate`, `nginx -t` (`nginx:1.27-alpine`);
  - `terraform init -backend=false && terraform validate && terraform fmt -check -recursive` (`hashicorp/terraform:1.9`);
  - для `k8s/overlays/*`: `kubectl kustomize` + `kubeconform -strict -summary`.

  Образи ті самі, що в `docs/MEMORY.md`. Скрипт підсумовує результат і завершується з ненульовим кодом, якщо хоч одна перевірка впала.
- `.github/workflows/configs.yml`:
  - запускається на push і pull_request до `main` та вручну;
  - job `real-tools` запускає `scripts/check-configs.sh`;
  - job `live-stack` запускає `verify.sh` на 2 проєктах (`proxy-caddy`, `proxy-nginx`).
- Single-worker флаг у файли НЕ писати. `deploy.yml` не чіпати.
- Перевірити локально: скрипт має пройти на цій машині (Docker є). Якщо якась перевірка падає, це знахідка: виправити генератор (зі снапшотом), а не скрипт.

## E. Панель вартості (ідея 7)

- Рушій: `src/engine/cost/`, функція `estimateCost(graph): CostEstimate`. По кожному хосту рядки витрат:
  - сервер за провайдером і розміром (найменший план, що вміщує `size`);
  - EBS за обсягом томів баз на AWS;
  - RDS, ALB, NAT gateway (на кожну підмережу NAT), публічні IPv4 на AWS;
  - control plane EKS або DOKS;
  - вузли кластера (`nodePools` × план);
  - Cloudflare (Free: $0).
- Ціни лежать в одній таблиці `prices.ts`: `checkedAt: '2026-12'`, посилання на сторінки цін, валюта кожного рядка (EUR для Hetzner, USD для решти), курс фіксований константою.
  - Hetzner — серія CX, Falkenstein.
  - DigitalOcean — Basic droplets: $6 / $12 / $24 / $48.
  - AWS (eu-central-1, on-demand):
    - t3.micro/small/medium/large;
    - EBS gp3 $0,0952 за ГБ-місяць;
    - ALB ≈ $0,027 за годину + LCU;
    - NAT gateway $0,052 за годину;
    - RDS db.t3.micro/small/medium;
    - EKS $0,10 за годину;
    - публічна IPv4 $0,005 за годину.

  Цифри приблизні. UI прямо каже: «Approximate list prices, checked Dec 2026; check the provider's pricing page».
- **Порівняння.** `compareAlternatives(graph)` переносить ті самі навантаження (сума CPU/RAM сервісів з урахуванням реплік і `resources`, бази окремо) на три варіанти й рахує кожен однаковим способом:
  1. Hetzner + Cloudflare Free;
  2. AWS (EC2 + RDS + ALB);
  3. k3s на 3 серверах Hetzner.

  Кожен варіант має одне речення «що ти отримуєш за ці гроші» (керована база, автоматичне перемикання при збої тощо).
- UI: вкладка `Cost` у нижній панелі (лінива, як `changes`):
  - таблиця по хостах (рядки й підсумок за місяць);
  - нижче три картки порівняння;
  - змінюється разом із моделлю.
- Тести: фіксовані проєкти дають очікувані суми; найменший план, що вміщує ресурси; на AWS із NAT є рядок NAT.

## F. 60-секундне демо (ідея 8)

- Кнопка «Watch 60-second demo» у першому вікні (шаблони й місії) і на порожньому стані. Хеш `#demo` теж запускає демо, і тоді показується одразу на GitHub Pages.
- Демо створює окремий проєкт `Demo` із наявного шаблону (з проксі, api, базою й DNS) і програє сценарій кроками по 5–8 с. Кожен крок — підпис у плашці з кнопками `Pause`, `Skip`, `Exit`. Дії виконуються через ті самі дії стору, що й UI:
  1. схема сервісів (Service view): «Design services, servers and networks»;
  2. перемикання в Topology: «See where every container really runs»;
  3. trace `https://<домен>` з анімацією пакета, «Reached»: «Trace a request hop by hop»;
  4. поломка: прибрати правило 443 з хмарного фаєрвола: «Break something…»;
  5. trace ще раз, пакет вибухає на фаєрволі, видно симптом: «…and see exactly where it stops»;
  6. виправлення: повернути правило, пакет доходить;
  7. вкладка Changes з diff згенерованих файлів: «Every fix changes real files»;
  8. Terminal: `curl -v https://<домен>`: «Debug it like on a real server»;
  9. фінальна картка з кнопками `Start Mission 1`, `Try an incident`, `Keep this project`.
- Якщо користувач клікає по полотну, демо стає на паузу. При `prefers-reduced-motion` анімація пакета вимкнена (як зараз), а кроки йдуть далі. `Exit` повертає попередній проєкт, якщо він був, і видаляє `Demo`, якщо не обрано `Keep this project`.
- Логіку кроків тримати чистою (`src/ui/demo/script.ts`: список кроків із `apply(store)`), щоб її можна було перевірити тестом: усі кроки застосовуються до стору без винятків, trace на кроці 5 заблоковано, на кроці 6 досягнуто.

## G. Імпорт власного Caddyfile чи nginx.conf (ідея 9)

- Рушій: `src/engine/generators/importProxy.ts`, функція `importProxyConfig(graph, text, { engine: 'caddy' | 'nginx', hostId, environmentId }, random): { graph, nodeIds, notes }`, у стилі `importCompose`.
- **Caddyfile.** Підтримати:
  - сайти з кількома адресами (`a.com, b.com {`), `http://` (означає `tls off`) і `:80`/`:443`;
  - `reverse_proxy` з одним або кількома апстрімами (`api:8080`, `http://api:8080`, `localhost:3000`, `127.0.0.1:3000`);
  - `handle /path/*` і `handle_path /path/*`;
  - `tls internal` та `tls <cert> <key>` (= origin-ca, з нотаткою);
  - глобальний блок `{ … }` пропустити з нотаткою;
  - імпортні сніпети `(name)` і `import` пропустити з нотаткою.
- **nginx.conf.** Підтримати:
  - блоки `server` з `listen` (80, `443 ssl`) і `server_name`;
  - `location /prefix { proxy_pass http://upstream[:port]; }`;
  - `upstream name { server a:1; server b:2; }`, з якого виходить пул маршрутів;
  - `ssl_certificate` (letsencrypt-шлях = auto, інше = origin-ca з нотаткою);
  - `include` і `events`/`http`-обгортки пропустити з нотаткою.
- **Результат.** Один проксі-вузол із маршрутами. Апстрім `ім'я:порт` шукається серед сервісів середовища за іменем. Якщо його немає, створюється app з цим іменем і `listen` на порт (образ `nginx:alpine`-заглушка, нотатка «replace the image»). `localhost:<port>` або `127.0.0.1:<port>` — пастка: у контейнері це сам проксі. Для такого випадку створюється app з нотаткою, яка пояснює, що на справжньому сервері це означало б процес на хості, а в Docker треба імʼя сервісу.
- Помилки синтаксису дають зрозуміле повідомлення з номером рядка, і граф не змінюється.
- UI: у діалозі імпорту (`ImportComposeDialog.tsx`) перемикач `docker-compose.yml` / `Caddyfile` / `nginx.conf` з прикладом-заглушкою в textarea. Після імпорту видно нотатки, як для compose.
- Тести: кожна конструкція; імпорт згенерованого Caddyfile або nginx.conf зі снапшотів `proxy-caddy` і `proxy-nginx` дає ті самі маршрути (round-trip).

## Перевірка (Opus)

- Повний набір тестів в один потік, typecheck, lint, build.
- Регресія в браузері: 17 місій, аварії, демо від початку до кінця.
- `scripts/check-configs.sh` локально.
- Ручна перевірка в терміналі: `docker logs`, `iptables -S`.
- Вкладка Cost, імпорт Caddyfile.
