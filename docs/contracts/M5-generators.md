# Контракт M5 — Генератори конфігів, Config view, ZIP, імпорт compose

Джерело правди для реалізації M5. Типи зафіксовано в
`src/engine/generators/types.ts`. Змінювати типи — лише з погодження.
Нові залежності вже встановлено: `yaml` (парсинг і серіалізація YAML), `fflate`
(ZIP). CodeMirror **не** беремо: переглядач лише для читання з номерами рядків
і підсвіткою — власний компонент, так легше й без зайвих сотень кілобайт.

Ідея етапу: симулятор — карта, локальний Docker — місцевість. З моделі
генеруються **справжні** файли, які можна скопіювати на сервер або запустити
в себе: `docker compose up`, `curl`, браузер. Користувач клацає на `api` — і
бачить рядки, що його описують, у compose, Caddyfile, `.env`.

Чесність:
- Конфіги валідні для справжніх інструментів. Перевіряємо справжнім Docker
  (є на машині): `docker compose config`, `caddy validate`, `nginx -t`,
  `traefik` — див. «Готово, коли».
- Секрети не потрапляють у compose: там `${API_JWT_SECRET}`, значення — у
  `.env`, а `.env` — у `.gitignore`.
- Що генератор не може виразити (код застосунку з репозиторію, CNAME поза
  проєктом, Cloudflare proxied), стає нотаткою, а не мовчазною помилкою.

---

## Частина A — рушій (`src/engine/generators/`, чистий TS, з тестами)

Без React/DOM, без випадковості й часу: однаковий проєкт → байт-у-байт
однаковий результат. YAML пишемо через `yaml` (`stringify` з контрольованим
порядком ключів), а не конкатенацією рядків; Caddyfile/nginx/shell —
рядковим писачем. Спільний писач рядків (`writer.ts`) уміє позначати діапазон
рядків для `LineSpan` (наприклад `writer.span(at, () => { ... })`). Для YAML
діапазони сервісів знаходимо після серіалізації (за ключем сервісу верхнього
рівня в `services:`) — або будь-яким іншим надійним способом з тестом.

### A1. Структура експорту — `generateProject(project: LabProject): GeneratorOutput`

```
README.md
.gitignore                                   (.env, **/.env)
servers/<host>/firewall/ufw.sh               якщо hostFirewall.enabled
servers/<host>/firewall/cloud-firewall.sh    якщо cloudFirewall.enabled і provider ≠ home
servers/<host>/<env>/docker-compose.yml      для кожної пари (сервер, середовище) з сервісами
servers/<host>/<env>/docker-compose.local.yml
servers/<host>/<env>/.env                    якщо є хоч одна змінна, що йде в .env
servers/<host>/<env>/<proxy>/Caddyfile       + Caddyfile.local      (caddy)
servers/<host>/<env>/<proxy>/nginx.conf      + nginx.local.conf     (nginx)
servers/<host>/<env>/<proxy>/traefik.yml     + dynamic.yml + dynamic.local.yml (traefik)
undeployed/<env>/docker-compose.yml          (+ .local, .env, конфіги проксі) — сервіси без розміщення
```

`<host>`, `<env>`, `<proxy>` — імена з моделі. Файли сортовані за `path`.

### A2. `docker-compose.yml`

- Верхній рівень: `name: <env>` для `servers/...` (проєкт compose = середовище,
  як на справжньому сервері в окремій теці), далі `services`, `networks`,
  `volumes`. Без застарілого `version:`.
- Сервіс (ключ — імʼя вузла), порядок ключів: `image` або `build`, `command`,
  `restart: unless-stopped`, `environment`, `env_file` не використовуємо,
  `ports`, `volumes`, `networks`, `healthcheck`, `deploy`.
  - app: `image` з `source.image`; repo-джерело → `build: { context:
    ./<name>, dockerfile: <dockerfile> }` + нотатка `<name> builds from
    <repo>: clone it into ./<name> before running.`
  - database: `image: postgres:<version>` / `mysql:` / `redis:` / `mongo:`;
    `volume` → іменований том `<name>-data` на шлях даних рушія
    (`/var/lib/postgresql/data`, `/var/lib/mysql`, `/data`, `/data/db`).
  - proxy: `caddy:2-alpine` + `./<proxy>/Caddyfile:/etc/caddy/Caddyfile:ro` і
    томи `<proxy>-data:/data`, `<proxy>-config:/config`;
    `nginx:1.27-alpine` + `./<proxy>/nginx.conf:/etc/nginx/nginx.conf:ro`;
    `traefik:v3.3` + `./<proxy>/traefik.yml:/etc/traefik/traefik.yml:ro`,
    `./<proxy>/dynamic.yml:/etc/traefik/dynamic.yml:ro`.
  - `command` — `startCommand`, якщо не `null`.
  - `environment` — власні змінні вузла (без вбудованих HOST/PORT), значення
    розвʼязані (`resolveNodeVariables`). Якщо розвʼязане значення секретне —
    `KEY: ${<NAME>_<KEY>}` (NAME — імʼя вузла у UPPER_SNAKE), а значення йде в
    `.env`. Невирішені посилання → значення як є + нотатка. `$` у звичайних
    значеннях екранувати як `$$` (інтерполяція compose).
  - `ports` — з `placement.publish`: `"<hostAddress>:<hostPort>:<containerPort>"`,
    `/udp` для UDP. Рядки в лапках.
  - `networks` — імена Docker-мереж з `dockerNetworkIds`.
  - `healthcheck` (app з healthcheck): `test: ["CMD-SHELL", "wget -qO-
    http://127.0.0.1:<port><path> || exit 1"]`, `interval: <n>s`.
  - `deploy`: `replicas`, якщо > 1; `resources.limits: { cpus: "<cpu>",
    memory: <memoryMb>M }` для app.
- `networks:` — кожна використана мережа: `name: <network.name>` явно (тоді
  кілька проєктів compose на одному сервері справді ділять мережу, як у моделі).
- `volumes:` — використані іменовані томи.
- `undeployed/<env>`: усі сервіси в одній мережі `default`, без `ports`, крім
  проксі (80/443 як `0.0.0.0`), щоб дизайн можна було запустити локально.

### A3. `docker-compose.local.yml` — щоб запустити на ноуті

Override-файл (`docker compose -f docker-compose.yml -f docker-compose.local.yml
up`), коментар зверху пояснює, навіщо він:
- кожен app → `image: traefik/whoami`, `build: !reset null`, `command: !reset
  null`, `healthcheck: { disable: true }`, `environment: { WHOAMI_PORT_NUMBER:
  "<перший listen-порт>" }` (решта змінних лишається). Коментар: whoami
  відповідає заголовками запиту — видно, що проксі передав.
- `ports: !override [...]` — кожна публікація на `127.0.0.1:<hostPort>:<cp>`
  (приватні IP сервера на ноуті не існують, а `0.0.0.0` на ноуті не потрібен).
- проксі → монтує локальний варіант конфігу (`!override` для `volumes`).
Перевірити, що ваша версія compose (v2.24+) приймає `!reset`/`!override`.

### A4. Конфіги проксі

Маршрути групуються за `host`. Порядок — як у моделі; у межах хоста довші
`pathPrefix` першими. Ціль маршруту: `<targetName>:<targetPort>` (Docker DNS),
якщо ціль на тому ж сервері й у спільній Docker-мережі; інакше — IP цілі за
тим, що бачить trace (публічна/приватна IP сервера цілі + опублікований порт),
а якщо дістатися не можна — нотатка й `<targetName>:<targetPort>` з коментарем
`# unreachable: see the audit`. Простий шлях: використати `connectionRequest`/
trace, щоб дізнатися, чи досяжно і як.

Caddy (`Caddyfile`):
```
api.example.com {
	handle /api/* {
		reverse_proxy api:3000
	}
	handle {
		reverse_proxy web:80
	}
}
```
- `pathPrefix` `/` → `handle {`; інакше `handle <prefix>*` (з `/` наприкінці —
  `handle /api/*`).
- Маршрути з порожнім host → блок `:80 { ... }` (HTTP; коментар: без імені
  Caddy не може отримати сертифікат).
- `Caddyfile.local`: ті самі блоки, але імена `<host>.localhost` (браузери й
  curl резолвлять `*.localhost` у 127.0.0.1, а Caddy сам видає локальний
  сертифікат).

nginx (`nginx.conf`): повний файл (`events {}`, `http { ... }`), `server` на
кожен host (`listen 80; server_name <host>;`, порожній host → `default_server`
і `server_name _;`), `location <prefix>` з `proxy_pass` через змінну і
`resolver 127.0.0.11 valid=10s;` — коментар: інакше nginx резолвить імʼя лише
на старті й падає, якщо контейнер ще не піднявся. Заголовки `Host`,
`X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`. Коментар про TLS: nginx
сам сертифікати не отримує (certbot або Cloudflare попереду).
`nginx.local.conf` — `server_name <host>.localhost`.

Traefik: `traefik.yml` (entryPoints `web` :80 і `websecure` :443,
`providers.file.filename: /etc/traefik/dynamic.yml`, `certificatesResolvers.
letsencrypt.acme.httpChallenge.entryPoint: web`, email-плейсхолдер), `dynamic.yml`
(routers `Host(\`api.example.com\`) && PathPrefix(\`/api\`)`, `tls.certResolver`,
services `loadBalancer.servers[].url`). `dynamic.local.yml` — `.localhost`
імена, `tls: {}`. Local-override монтує `dynamic.local.yml` як `dynamic.yml`.

### A5. `.env`

```
# Secrets for production on app-1. Never commit this file.
API_JWT_SECRET=...
POSTGRES_POSTGRES_PASSWORD=...
```
Рядки сервісу — `LineSpan` на нього. Значення з пробілами/`#`/лапками — у
одинарних лапках.

### A6. Фаєрволи

`ufw.sh`: `#!/usr/bin/env sh`, `set -eu`, `ufw --force reset`, `ufw default
deny incoming`, `ufw default allow outgoing`, на кожне правило `ufw allow from
<source> to any port <from[:to]> proto <tcp|udp> comment '<description>'`
(`0.0.0.0/0` → `ufw allow <port>/<proto>`; діапазон — `from:to`), `ufw --force
enable`. Наприкінці коментар: які порти на цьому сервері опубліковані Docker і
обходять ці правила (якщо є), з посиланням на документацію.

`cloud-firewall.sh` — команди CLI провайдера (коментар: це довідка, а не
те, що треба запускати наосліп):
- hetzner: `hcloud firewall create --name <host>-fw`, `hcloud firewall add-rule
  <host>-fw --direction in --protocol tcp --port 22 --source-ips 0.0.0.0/0
  --description '...'`, `hcloud firewall apply-to-resource <host>-fw --type
  server --server <host>`;
- aws: `aws ec2 authorize-security-group-ingress --group-id "$SECURITY_GROUP_ID"
  --protocol tcp --port 22 --cidr 0.0.0.0/0` (діапазон — `--port 8000-8100`);
- digitalocean: `doctl compute firewall create --name <host>-fw --inbound-rules
  "protocol:tcp,ports:22,address:0.0.0.0/0 ..." --droplet-ids "$DROPLET_ID"`.

### A7. `README.md` (генерований, англійською)

1. Заголовок — імʼя проєкту, абзац «що це».
2. Дерево файлів.
3. **Run it locally** — для кожної пари сервер/середовище: `cd ...`,
   `docker compose -f docker-compose.yml -f docker-compose.local.yml up`,
   і перевірки, згенеровані з моделі: для кожного маршруту з host —
   `curl -k https://<host>.localhost<prefix>` (caddy/traefik) або
   `curl http://<host>.localhost<prefix>` (nginx), для маршрутів без host —
   `curl http://localhost/`, для опублікованих не-проксі портів —
   `curl http://127.0.0.1:<port>/` або `nc -vz 127.0.0.1 <port>` для баз;
   `docker compose ps`, `docker network inspect <network>`. Попередження:
   сервіси, що звертаються до інших серверів за IP, локально не дістануться.
4. **Deploy to the server** — `scp -r servers/<host>/<env> root@<ip>:/opt/<env>`,
   `ssh root@<ip> 'cd /opt/<env> && docker compose up -d'`; фаєрвол —
   `sh firewall/ufw.sh`.
5. **DNS records** — таблиця з усіх зон: name, type, value, proxied, TTL.
6. **Notes** — нотатки генератора.

### A8. Імпорт compose — `importCompose(graph, yamlText, environmentId, options, random): ComposeImportResult | { error: string }`

Мутує чернетку графа. Розбір через `yaml`; не обʼєкт або немає `services` →
`error` з поясненням.
- Тип вузла за образом: `postgres*`/`postgis*` → database postgres,
  `mysql*`/`mariadb*` → mysql, `redis*`/`valkey*` → redis, `mongo*` → mongo
  (версія — тег образу або дефолт), `caddy*`/`nginx*`/`traefik*` → proxy
  (маршрути не відновлюються — нотатка), інакше app (`build:` → repo-джерело з
  нотаткою).
- Імена: імʼя сервісу compose → `NODE_NAME_PATTERN`-сумісне, унікальне в
  середовищі (`uniqueName`).
- `environment` (обʼєкт або список `KEY=value`) → змінні; секрет, якщо ключ
  схожий на секрет (той самий регекс, що в правилі `plain-secret` — винести в
  спільне місце). Входження `//<service>:` або `@<service>:` або значення,
  рівне імені іншого імпортованого сервісу, → `${{<service>.HOST}}`, щоб
  зʼявилися ребра. `${VAR}` з compose лишається як є + нотатка `Set <KEY>: it
  came from the compose interpolation ${VAR}.`
- `ports` (короткий і довгий синтаксис) → `listen` контейнера (0.0.0.0, http
  для 80/443/3000/8000/8080, інакше tcp) і, якщо `options.hostId !== null`,
  `placement.publish`.
- `networks` → якщо є сервер: Docker-мережі сервера з тим самим імʼям
  (створити, якщо немає; `default`, якщо не вказано); `volumes` бази →
  `volume: { sizeGb: 10 }`.
- `healthcheck`, `deploy.replicas`, `command` — переносимо, що можна.
- Невідомі ключі (`depends_on`, `labels`, `extra_hosts`, ...) — одна нотатка на
  ключ: `Skipped depends_on on api: the lab draws edges from variables.`
- Позиції на канвасі — справа UI (сітка).

### A9. Тести

- Snapshot-тести (`toMatchFileSnapshot` у `__snapshots__/<template>/...`) усіх
  файлів для кожного шаблону + проєкту з двома середовищами на спільному
  сервері + nginx + traefik + ufw/cloud firewall трьох провайдерів.
- Детермінізм: два виклики → рівні результати.
- Спани: для `api` у Full stack діапазон у compose покриває рівно його блок;
  у Caddyfile — рядки маршруту на нього; у `.env` — його рядки.
- Імпорт: справжні compose-файли (кілька фікстур: postgres+api+redis, nginx
  з build, list-синтаксис environment) → очікувані вузли, ребра, нотатки;
  roundtrip: `generateProject` → `importCompose` того самого compose дає ті
  самі імена, образи, змінні (з точністю до секретів).

---

## Частина B — UI

### B1. Config view

- Третій вид `Config` у перемикачі (поруч із Services і Topology), зберігається
  як і інші.
- Ліворуч — дерево файлів (теки згортаються; іконка за мовою), праворуч —
  переглядач: номери рядків, моноширинний шрифт, легка підсвітка синтаксису
  (коментарі, ключі YAML, рядки), підсвітка `LineSpan` виділеного вузла або
  сервера (фон + смуга ліворуч), прокрутка до першого спану.
- Клік по рядку в спані → виділяє цей вузол/сервер (інспектор відкривається
  як завжди). Зміна виділення ззовні: якщо поточний файл не містить його
  спанів — перейти до першого файлу, що містить (пріоритет: compose →
  конфіг проксі → `.env`).
- Зверху: шлях файлу, `Copy` (буфер), `Download ZIP`. Нотатки генератора —
  згортаємий блок над деревом.
- Секрети в переглядачі `.env` масковані, поки не натиснути `Reveal` (як у
  Variables tab); у ZIP — справжні значення.
- Генерація — мемоізовано за графом (як `analysis.ts`).

### B2. ZIP

`Download ZIP` (Config view і меню проєкту в TopBar): `fflate.zipSync`, імʼя
`<project-name>.zip`, усі файли в теці `<project-name>/`, `ufw.sh` і
`cloud-firewall.sh` з правами 755 (атрибути fflate).

### B3. Імпорт compose

Меню проєкту → `Import docker-compose.yml…`: діалог з textarea (вставити) або
кнопкою вибору файлу, селект `Place on` (`Nothing — design only` / сервери),
прев'ю «що буде створено» (запуск імпорту на копії графа: список сервісів з
типом і нотатки), кнопка `Import N services` → у активне середовище з
історією, нові картки сіткою праворуч від наявних, тост з кількістю нотаток.

### B4. Довідка

`configView` (що генерується, чим локальний override відрізняється від
серверного), `composeImport`.

---

## Готово, коли

- lint, typecheck, тести (по одному воркеру), build — зелені; заборонені
  патерни відсутні.
- Згенеровані файли проходять справжні інструменти (Docker на машині):
  `docker compose -f docker-compose.yml -f docker-compose.local.yml config`,
  `docker run --rm -v ...:/etc/caddy caddy:2-alpine caddy validate --config
  /etc/caddy/Caddyfile`, `docker run --rm -v ...:/etc/nginx/nginx.conf:ro
  nginx:1.27-alpine nginx -t` — для шаблонів і для nginx/traefik-проєктів.
- Місія 3 наживо: експорт Full stack з маршрутом `api.example.com` → ZIP →
  розпакувати → `docker compose -f ... -f ...local.yml up -d` →
  `curl -k https://api.example.com.localhost/` повертає відповідь whoami з
  `X-Forwarded-For` → відкривається в браузері.
- Імпорт справжнього compose-файлу показує граф з ребрами.
