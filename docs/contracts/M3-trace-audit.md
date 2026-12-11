# Контракт M3 — Trace, матриця доступності, аудит

Джерело правди для реалізації M3. Типи зафіксовано:
`src/engine/reachability/types.ts`, `src/engine/audit/types.ts`; у
`src/engine/model/types.ts` розширено `PortPublish.hostAddress` до `string`
(див. коментар там). Змінювати типи — лише з погодження.

Ідея етапу: головна навчальна фіча. Користувач обирає звідки (інтернет, свій
ноут, сервіс) і куди (`https://api.example.com`, `ssh root@203.0.113.2`,
`postgres:5432`), а рушій проходить шлях хоп за хопом, як пройшов би справжній
пакет, і на кожному кроці каже ✅/⚠/❌, **чому** і **як виправити**. На хопі, де
впало, показуємо, що саме побачив би клієнт (`curl: (28) ... timed out`,
`Error 522`, `502 Bad Gateway`), щоб користувач учився читати справжні помилки.

Чесність моделі:
- Фаєрвол відкидає пакет мовчки → клієнт бачить **timeout**. Ніхто не слухає
  порт → **connection refused**. Docker прийняв, а контейнер не слухає → **reset**.
- Порти, опубліковані Docker, обходять `ufw` (правила Docker в iptables
  спрацьовують раніше). Хмарний фаєрвол Docker обійти не може — він поза сервером.
- Docker DNS (імʼя сервісу) працює лише в межах спільної Docker-мережі на
  одному сервері.
- `localhost` у контейнері — це сам контейнер.
- Хмарний фаєрвол Hetzner/DO фільтрує лише публічний трафік; AWS Security Group
  фільтрує й трафік у VPC.
- EC2 не бачить своєї публічної IP на інтерфейсі (AWS робить NAT), тож
  прибиндитись до неї не можна.

Усі тексти (title/detail/fix/symptom/message) — англійською, конкретні: з
іменами сервісів, серверів, IP і портами. Поради `fix` — що саме натиснути в UI
або що змінити в конфігу.

---

## Частина A — рушій (`src/engine/`, чистий TS, з тестами)

Правила ті самі: жодних React/DOM, жодного `any`, жодної випадковості чи часу.
Усі функції чисті й детерміновані. Кожна пастка з розділу «Чесність моделі» має
свій тест.

### A1. Мережеві утиліти

`src/engine/net/ipv4.ts` — додати:

```ts
/** Обʼєднання `allowed` покриває кожен CIDR з `required` (рахувати інтервалами uint32, а не «один правило — один діапазон»). */
export function rangesCover(allowed: readonly string[], required: readonly string[]): boolean;
/** 10/8, 172.16/12, 192.168/16, 100.64/10, 127/8. */
export function isPrivateIpv4(ip: string): boolean;
```

`src/engine/net/cloudflare.ts`:

```ts
/** https://www.cloudflare.com/ips/ — 15 діапазонів IPv4. */
export const CLOUDFLARE_IPV4_RANGES: readonly string[];
/** https://developers.cloudflare.com/fundamentals/reference/network-ports/ */
export const CLOUDFLARE_HTTP_PORTS: readonly number[];   // 80, 8080, 8880, 2052, 2082, 2086, 2095
export const CLOUDFLARE_HTTPS_PORTS: readonly number[];  // 443, 2053, 2083, 2087, 2096, 8443
```

Діапазони: `173.245.48.0/20`, `103.21.244.0/22`, `103.22.200.0/22`, `103.31.4.0/22`,
`141.101.64.0/18`, `108.162.192.0/18`, `190.93.240.0/20`, `188.114.96.0/20`,
`197.234.240.0/22`, `198.41.128.0/17`, `162.158.0.0/15`, `104.16.0.0/13`,
`104.24.0.0/14`, `172.64.0.0/13`, `131.0.72.0/22`.

### A2. Публікація на конкретну адресу — `src/engine/graph/validation.ts`

- Схема: `hostAddress` — будь-яка валідна IPv4 (`parseIpv4 !== null`), не enum.
  Версія схеми лишається 2 (розширення, старі файли валідні).
- `publishConflicts` — логіка перетину та сама (рівні або один із них `0.0.0.0`).

```ts
/** null — Docker прибиндиться. Інакше текст помилки, як її покаже Docker, плюс пояснення. */
export function publishAddressProblem(host: Host, publish: PortPublish): string | null;
```

- `0.0.0.0`, `127.0.0.1` → `null`.
- не IPv4 → `"<x> isn't an IPv4 address."`
- AWS і `x === publicIp` → `Error starting userland proxy: listen tcp4 <x>:<port>: bind: cannot assign requested address. EC2 instances don't have their public IP on any interface (AWS maps it with NAT), so nothing can bind to it. Use 0.0.0.0.`
- `x === publicIp` (не AWS) або `x` — IP одного з `interfaces` хоста → `null`.
- інакше → `Error starting userland proxy: listen tcp4 <x>:<port>: bind: cannot assign requested address. <host> has no such address.`

Публікація з проблемою вважається неіснуючою: контейнер не стартував.

### A3. Розбір цілі — `src/engine/reachability/target.ts`

```ts
/** Рядок — текст помилки. */
export function parseTarget(text: string): ParsedTarget | string;
```

- `trim`; порожньо → `Enter where the request goes, e.g. https://api.example.com or postgres:5432.`
- `ssh [user@]host[:port]` (через пробіл) і `ssh://[user@]host[:port]` → `ssh`.
- `scheme://[userinfo@]host[:port][/path][?query][#hash]`; схема без регістру;
  `postgresql` → `postgres`; інші невідомі → `Unknown scheme "ftp". Supported: http, https, ssh, tcp, postgres, mysql, redis, mongodb.`
- `host:port` без схеми → `tcp`. Просто `host` → `http` (як `curl`).
- Порти за замовчуванням: http 80, https 443, ssh 22, postgres 5432, mysql 3306,
  redis 6379, mongodb 27017; `tcp` без порту → `tcp:// needs a port, e.g. tcp://db-1:5432.`
- host — IPv4, `localhost` або `isHostname`; у нижньому регістрі; інакше
  `"<host>" isn't a valid host name or IPv4 address.` Порт 1–65535.
- path — з URL (без query/hash), за замовчуванням `/`.
- `display` — `scheme://host[:port][path]`: порт пропускаємо, якщо він дефолтний
  для схеми, path — якщо `/`. Ніколи не містить userinfo (там паролі).

### A4. Трасування — `src/engine/reachability/trace.ts`

```ts
export function trace(graph: InfraGraph, request: TraceRequest): TraceResult;
```

Хопи йдуть по порядку; на першому `fail` трасування зупиняється
(`outcome: blocked` з `symptom`). `warn` не зупиняє. Дійшли до цілі → `reached`.
Невалідний запит (ціль не розбирається, невалідна IP ноута, сервісу-джерела не
існує) → `invalid` і порожні hops.

**Стиль симптомів.** Залежить від клієнта:
`node` — джерело-сервіс; `ssh` — схема ssh; `curl` — http/https;
`nc` — решта. Через Cloudflare (крок 3) після CDN-хопа — стиль `cloudflare`.
Таблиця (`{host}` — як ввів користувач, `{ip}`/`{port}` — куди реально стукали):

| Подія | curl | ssh | nc | node | cloudflare |
| --- | --- | --- | --- | --- | --- |
| dns | `curl: (6) Could not resolve host: {host}` | `ssh: Could not resolve hostname {host}: Name or service not known` | `nc: getaddrinfo for host "{host}" port {port}: Name or service not known` | `Error: getaddrinfo ENOTFOUND {host}` | — |
| timeout | `curl: (28) Failed to connect to {host} port {port}: Connection timed out` | `ssh: connect to host {host} port {port}: Connection timed out` | `nc: connect to {host} port {port} (tcp) failed: Connection timed out` | `Error: connect ETIMEDOUT {ip}:{port}` | `Error 522: Connection timed out` |
| refused | `curl: (7) Failed to connect to {host} port {port}: Connection refused` | `ssh: connect to host {host} port {port}: Connection refused` | `nc: connect to {host} port {port} (tcp) failed: Connection refused` | `Error: connect ECONNREFUSED {ip}:{port}` | `Error 521: Web server is down` |
| reset | `curl: (56) Recv failure: Connection reset by peer` | `kex_exchange_identification: read: Connection reset by peer` | `Connection to {host} port {port} succeeded, then reset by peer` | `Error: read ECONNRESET` | `Error 521: Web server is down` |
| tls | `curl: (35) OpenSSL/3: error:0A00010B:SSL routines::wrong version number` | — | — | `Error: write EPROTO ... wrong version number` | `Error 525: SSL handshake failed` |
| bad-gateway | `HTTP/1.1 502 Bad Gateway` у всіх стилях |
| no-route | залежить від проксі (крок 8) |
| not-deployed | `Nothing runs: <name> isn't deployed.` |

Для `node` без відомої IP (dns) — `{host}`.

**Кроки:**

**1. Клієнт** (`layer: client`).
- internet → pass `Client on the internet (any address)`.
- laptop → IP невалідна → `invalid`. Інакше pass `Your laptop (<ip>)`.
- service S: немає → `invalid`. Не розміщений → fail `<S> isn't deployed`,
  detail `It has no server and no network to send from.`, fix
  `Place it on a server in the Topology view or in its Deploy tab.`, symptom not-deployed.
  Інакше pass `<S> on <host> (<container IP у першій мережі>)`, at service.

Джерельні діапазони (для фаєрволів): internet → `0.0.0.0/0`; laptop → `<ip>/32`;
service на хості H → `<H.publicIp>/32` для публічного шляху (або `0.0.0.0/0`,
якщо в H немає publicIp — домашній NAT), `<IP H у мережі P>/32` для приватного.

**2. Імʼя → адреса.**
- host — IPv4 → одразу крок 4, без DNS-хопа.
- `localhost` або `127.x` → від сервісу: pass `routing` `localhost inside a container is the container itself`
  (detail: не сервер і не інші контейнери) → крок 7 для самого S з `via: loopback`.
  Від internet/laptop: fail `localhost is your own machine`, symptom refused.
- Від сервісу і host === імʼя сервісу N → крок 9 (Docker DNS).
- Інакше `resolveDnsName`. Хоп `dns`, at — зона останнього кроку (або null):
  - `nxdomain`: fail `<host> doesn't resolve`. detail уточнюємо:
    - host — імʼя сервісу (від internet/laptop): `<host> is a Docker service name. Docker's embedded DNS answers it only for containers on the same Docker network on the same server; the rest of the world has never heard of it.`
    - host — імʼя сервера: `<host> is a server's name in this project, not a DNS name. Nothing resolves it unless you add a record.`
    - жодна зона не покриває: `No DNS zone in this project covers <host>.`
    - інакше: `The <zone> zone has no record for <host>.`
    symptom dns.
  - `cname-loop` → fail з ланцюжком; `external` → fail `<host> is a CNAME to <target>, outside this project's zones; the trace can't follow it.`
  - немає адрес (лише TXT) → fail `<host> has no A record`.
  - ок → pass `<host> → <ip>` (detail: ланцюжок CNAME, TTL; якщо адрес кілька —
    `round-robin across N addresses; tracing the first`). Proxied → title
    `<host> → Cloudflare (proxied)`, detail `Cloudflare answers with its own edge IPs and hides the origin <ip>.` → крок 3.

**3. Cloudflare** (`layer: cdn`, at — зона).
- схема не http/https, або порт не з `CLOUDFLARE_HTTP_PORTS`/`CLOUDFLARE_HTTPS_PORTS`
  → fail `Cloudflare doesn't proxy <scheme> on port <port>`, detail
  `The proxy only forwards HTTP and HTTPS on specific ports. Everything else sent to a proxied name goes nowhere.`,
  fix `Connect to the server's IP, or add a separate DNS-only record (grey cloud), e.g. ssh.<zone>.`,
  symptom timeout (стиль клієнта), docs network-ports.
- інакше pass `Cloudflare edge → origin <ip>:<port>`, detail
  `Cloudflare terminates the client's connection and opens its own to the origin. The origin sees Cloudflare's IPs, not the client's, so its firewall must allow https://www.cloudflare.com/ips/.`
  Далі крок 4 з джерелом `CLOUDFLARE_IPV4_RANGES` і стилем симптомів `cloudflare`.

**4. Маршрутизація** (`layer: routing`) для IP:
- `127.x` → як `localhost` у кроці 2.
- publicIp хоста T → pass `<ip> is <T>'s public IP` → крок 6 (публічний шлях, хмарний фаєрвол діє).
- IP інтерфейсу хоста T у мережі P:
  - від internet/laptop/Cloudflare → fail `<ip> is a private address on <P>`, detail `Private addresses aren't routable on the internet.`, fix `Use <T>'s public IP or a DNS record that points at it.`, symptom timeout.
  - від S на H, H не в P → fail `<H> isn't on <P>`, fix `Attach <H> to <P> in its Networks tab.`, at network, symptom timeout.
  - H === T → pass (своя адреса), без тунелю й хмарного фаєрвола → крок 6.
  - інакше pass `<H> → <T> over <P> (<ip H> → <ip>)`, at network; якщо P — WireGuard → крок 5;
    → крок 6 з джерелом `<ip H у P>/32`; хмарний фаєрвол діє лише для `vpc` + AWS
    (інакше detail хопа routing згадує: `<provider> Cloud Firewalls only filter public traffic.`).
- IP контейнера (`containerAddresses`) сервісу N у Docker-мережі D хоста T:
  - S на T і S у D → warn `docker-network` `Direct container IP of <N>`, detail `Container IPs change whenever the container is recreated.`, fix `Use the service name <N> instead.` → крок 7 з `via: docker-network`.
  - інакше fail `<ip> is a Docker-internal address of <N> on <T>`, detail `Only containers on the same Docker network on that server can reach it.`, symptom timeout.
- інша приватна (`isPrivateIpv4`) → fail `No server in this project has <ip>`, symptom timeout.
- інше → fail `No server in this project has <ip>`, detail `If a DNS record points here it's stale: servers get new IPs, records don't follow.`, symptom timeout.

**5. WireGuard-тунель** (`layer: tunnel`, at network). H — відправник, T — отримувач.
Точка входу E = T, якщо в T є publicIp, інакше H, якщо в H є; інакше fail
`Neither <H> nor <T> has a public IP`, detail `WireGuard peers need at least one endpoint they can reach.`.
Пір — інший хост; джерело — `<peer.publicIp>/32` або `0.0.0.0/0`.
E має пропускати `51820/udp` від піра: хмарний фаєрвол (якщо є і ввімкнений) і `ufw`
(якщо ввімкнений). Ні → fail `WireGuard handshake can't reach <E>`, detail називає
шар (`its Security group doesn't allow 51820/udp from <peer> (<ip>)`), fix
`Allow 51820/udp from <peer.publicIp> in <E>'s <layer>.`, symptom timeout.
Так → pass `WireGuard tunnel <H> ⇄ <T> is up`, detail `Handshake over 51820/udp on <E>.`.

**6. Прибуття на хост T** — `arrive(T, arrivalIp, port, sources, applyCloudFirewall)`:

a) **Хмарний фаєрвол** (`layer: cloud-firewall`, at host), якщо `applyCloudFirewall`
і `HOST_PROVIDERS[T.provider].cloudFirewall !== 'none'`:
   - вимкнений → pass `No <label> attached to <T>`, detail `The provider passes every port through to the server.`
   - правила з `protocol: tcp`, порт у діапазоні; `rangesCover(їхні source, sources)`:
     так → pass `<label> on <T> allows <port>/tcp from <опис джерела>`;
     ні, а джерело Cloudflare і частину діапазонів покрито → warn
     `<label> on <T> allows only some Cloudflare ranges`, detail `Requests through edges in the missing ranges get Error 522.`, fix `Allow all ranges from https://www.cloudflare.com/ips/.`;
     ні → fail `<label> on <T> blocks <port>/tcp from <опис>`, detail
     `Inbound traffic is denied unless a rule allows it, and the packet is dropped silently.`,
     fix `Add an inbound rule: <port>/tcp from <CIDR>.`, symptom timeout.
   - Опис джерела: `the whole internet`, `your laptop (<ip>)`, `Cloudflare`, `<H> (<ip>)`.
   - docs: AWS `https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html`,
     Hetzner `https://docs.hetzner.com/cloud/firewalls/overview/`,
     DO `https://docs.digitalocean.com/products/networking/firewalls/`.

b) **Хто слухає** `arrivalIp:port/tcp` на T: публікації сервісів на T з
`hostPort === port`, `protocol tcp`, без `publishAddressProblem`, і
`hostAddress` — `0.0.0.0` або `=== arrivalIp`. Немає, а порт 22 → sshd хоста.
Інакше — ніхто (запамʼятати, чи є така публікація на `127.0.0.1` або з проблемою адреси — для detail).

c) **ufw** (`layer: host-firewall`, at host):
   - вимкнений → pass `ufw is inactive on <T>`, detail `The server itself filters nothing.`
   - слухач — Docker-публікація: правило дозволяє → pass; ні → **warn**
     `ufw doesn't allow <port>/tcp, but Docker does`, detail
     `Docker publishes ports with its own iptables rules, which packets hit before ufw's. The port is open anyway.`,
     fix `If it shouldn't be public, publish on 127.0.0.1 (and put a proxy in front) or close it in the cloud firewall, which sits outside the server.`,
     docs `https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw`.
   - інакше: правило дозволяє → pass; ні → fail `ufw on <T> drops <port>/tcp`,
     detail `ufw is enabled and no rule allows it; enabling ufw without an SSH rule locks you out.` (друга частина — лише для 22),
     fix `ufw allow <port>/tcp` (з `from <CIDR>`, якщо джерело не весь інтернет), symptom timeout,
     docs `https://help.ubuntu.com/community/UFW`.

d) **Слухач** (`layer: listener` / `docker-publish`):
   - ніхто → fail `Nothing on <T> listens on <port>/tcp`, symptom refused; detail/fix:
     публікація на `127.0.0.1` → `<N> is published on 127.0.0.1:<port>, which only accepts connections from <T> itself.` / `Publish on 0.0.0.0 or on <arrivalIp>.`;
     публікація з проблемою адреси → текст `publishAddressProblem`;
     інакше → `Publish the port in the service's Deploy tab.`
   - sshd → pass `listener` `sshd on <T> accepts SSH on port 22` → reached host.
     Схема не ssh/tcp → той самий reached, але warn `sshd speaks SSH, not <scheme>`.
   - Docker → pass `docker-publish` `<hostAddress>:<port> → <N>:<containerPort>`, at service N,
     detail `Docker forwards the port into the container (docker-proxy / iptables DNAT).` → крок 7, `via: publish`.

**7. Контейнер N, порт p, via** (`layer: container`, at service):
- немає `listen` з портом p → fail `<N> doesn't listen on <p>`, detail
  `It listens on <порти>.` (або `on no port at all`); якщо p — опублікований
  hostPort N: `<p> is the published host port; other containers use the container port <c>.`
  symptom: via publish → reset, інакше refused.
- address `127.0.0.1` і via ≠ loopback → fail `<N> listens on 127.0.0.1:<p>`, detail
  `It only accepts connections from inside its own container. Traffic from Docker arrives on the container's network interface, which 127.0.0.1 doesn't cover.`,
  fix `Listen on 0.0.0.0 (e.g. HOST=0.0.0.0, --host 0.0.0.0, listen_addresses='*' for Postgres).`,
  symptom як вище, docs `https://docs.docker.com/engine/network/port-publishing/`.
- `::` → у detail `On Linux :: also accepts IPv4 (dual-stack).`
- https і N не proxy → fail `<N> serves plain HTTP on <p>`, detail `TLS is terminated by a reverse proxy, not by the app.`, fix `Use http:// for direct access, or go through the proxy.`, symptom tls.
- http/https і N — база → warn `<N> speaks the <engine> protocol, not HTTP` і reached.
- N — proxy і http/https → крок 8.
- інакше pass `<N> accepts the connection on <address>:<p>` → reached service N.

**8. Reverse proxy** P (`layer: proxy`, at P). Host-заголовок = `target.host`.
- Маршрут: `host` порожній або збігається (без регістру), або wildcard `*.x`, що
  покриває рівно одну мітку; `pathPrefix` — префікс шляху. Пріоритет: точний host >
  wildcard > порожній, далі найдовший `pathPrefix`.
- немає → fail `<P> has no route for <host><path>`, fix `Add a route for <host> in <P>'s Networking tab.`;
  якщо host — IP: detail додає `You connected by IP, so the Host header is <ip>; proxies route by the name in that header.`
  symptom: caddy https → `curl: (35) TLS alert, internal error (Caddy has no certificate for <host>)`,
  caddy http → `HTTP/1.1 200 OK with an empty body (Caddy has no site for <host>)`,
  nginx → `HTTP/1.1 404 Not Found from nginx's default server`, traefik → `404 page not found`.
  docs: caddy `https://caddyserver.com/docs/caddyfile/directives/reverse_proxy`,
  nginx `https://nginx.org/en/docs/http/request_processing.html`,
  traefik `https://doc.traefik.io/traefik/routing/routers/`.
- є → pass `<P> routes <host|*><prefix> → <T>:<targetPort>`. Далі upstream від P до
  T за Docker-іменем (крок 9 від P), схема `http`; будь-який fail там має symptom
  bad-gateway. Ціль маршруту не існує → fail bad-gateway. Глибина проксі > 5 → fail `Proxy loop`.

**9. Docker DNS** від S (на H) до імені N, порт p (`layer: docker-dns`, at N):
- N не розміщений → fail `<N> isn't deployed`, symptom dns.
- N на іншому хості → fail `Docker DNS can't see <N> from <S>`, detail
  `Docker's embedded DNS (127.0.0.11) only knows containers on the same Docker network on the same server. <N> runs on <T>, <S> runs on <H>.`,
  fix: якщо H і T мають спільну приватну мережу P — `Publish <N>'s port on <T>'s <P> address (<ip>) and connect to <ip>:<port> instead of the name.`,
  інакше — `Join both servers with a private network (WireGuard across providers), then connect by <T>'s private IP. Or run both on one server.`;
  symptom dns, docs `https://docs.docker.com/engine/network/#dns-services`.
- той самий хост, без спільної Docker-мережі → fail `<S> and <N> share no Docker network`, fix `Attach both to the same Docker network in their Deploy tabs.`, symptom dns.
- ок → pass `<N> → <ip> via Docker DNS on <мережа>` → крок 7, `via: docker-dns`.

### A5. Підказки цілей і цілі звʼязків — `src/engine/reachability/suggest.ts`

```ts
export function suggestTargets(graph: InfraGraph, source: TraceSource): TargetSuggestion[];
/** Запит, що перевіряє ребро залежності: ті самі змінні/маршрути, якими сервіс реально користується. */
export function connectionRequest(graph: InfraGraph, edge: DependencyEdge): TraceRequest | null;
```

`suggestTargets`, без дублікатів за `target`, у такому порядку:
- internet/laptop: `https://<fqdn>` для кожного A/CNAME без wildcard (label — fqdn);
  `ssh root@<ip>` для кожного хоста з publicIp (label `SSH to <host>`);
  кожна публікація `0.0.0.0` або `=publicIp` на хості з publicIp: `http://<ip>:<hostPort>`
  (для баз — `tcp://`), label `<N> via <host>:<hostPort>`.
- service S: його власні змінні (після `resolveNodeVariables`), значення яких
  містить `://` і проходить `parseTarget` → target = `display` (без паролів),
  label — ключ; потім кожен інший розміщений сервіс × порт: `http://<N>:<port>`
  для `protocol: http`, інакше `tcp://<N>:<port>`, label `<N>:<port>`.

`connectionRequest`: reference-ребро → перша змінна джерела, що посилається на ціль
і чиє розвʼязане значення проходить `parseTarget` (з `://`), інакше
`tcp://<target>:<перший порт>`; route-ребро → `http://<target>:<targetPort>` першого
маршруту. Джерело — `service`. Немає порту → `null`.

### A6. Матриця доступності — `src/engine/reachability/matrix.ts`

```ts
export function reachabilityMatrix(graph: InfraGraph): ReachabilityMatrix;
```

Рядки — `internet`, далі розміщені сервіси. Колонки — розміщені сервіси × їхні порти.
Клітинка — перший запит, що доходить (`trace(...).outcome.kind === 'reached'`
і ціль — саме цей сервіс), у порядку пріоритету:

- **internet:** `public` — для кожної валідної публікації N з `containerPort === port`
  на хості з publicIp (адреса `0.0.0.0` або `=publicIp`): `tcp://<publicIp>:<hostPort>`.
  `via-proxy` — для кожного маршруту проксі P на N:port: host = `route.host`
  (якщо непорожній і без `*`) або publicIp хоста P; пробуємо
  `https://<host><prefix>`, потім `http://<host><prefix>`.
- **service S:** `docker-dns` — `tcp://<N>:<port>`; `private-network` — для кожного
  інтерфейсу хоста N і публікації N на `0.0.0.0`/цю IP: `tcp://<ip>:<hostPort>`;
  `public` — як в internet, але від S.

Свої колонки сервісу в його рядку — `null`. Тест: шаблон multi-cloud дає
internet → caddy:443 `public`, internet → api:3000 `via-proxy`, caddy → api
`docker-dns`, api → postgres `null`.

### A7. Аудит — `src/engine/audit/`

```ts
export const AUDIT_RULES: readonly AuditRule[];      // audit/rules/index.ts, порядок нижче
/** Матриця рахується один раз. Сортування: error → warning → tip, далі порядок правил. */
export function runAudit(graph: InfraGraph, disabled: ReadonlySet<string>): AuditFinding[];
```

Кожне правило — окремий файл `audit/rules/<id>.ts` з тестом (знаходить пастку і
мовчить на виправленому варіанті). Тільки розміщені сервіси, якщо не сказано інше.

| id | severity | Коли | message (приклад) |
| --- | --- | --- | --- |
| `unreachable-dependency` | error | Змінна S посилається на X і її значення — ціль (як у `connectionRequest`), а `trace` від S блокується. Також маршрут проксі на розміщену ціль, upstream якого падає. Один finding на пару (S, X). | `api can't reach postgres: Docker DNS can't see postgres from api.` fix і docs — з хопа, що впав; trace — цей запит |
| `broken-reference` | error | `resolveNodeVariables` має problems (усі сервіси) | `api.DATABASE_URL references db.DATABASE_URL, which doesn't exist.` |
| `database-exposed` | error | матриця internet → база `public` | `postgres on db-1 is reachable from the whole internet at 203.0.113.3:5432.` |
| `dead-publish` | error | публікація з `publishAddressProblem`, або `containerPort` не в `listen`, або слухає на `127.0.0.1` | `api publishes 0.0.0.0:8080 → 8080, but it listens on 3000.` |
| `ssh-open-to-world` | warning | `trace(internet, ssh root@<publicIp>)` доходить | `SSH on app-1 is open to the whole internet.` fix: дозволити 22 лише зі свого IP або через VPN, вхід лише за ключем |
| `docker-bypasses-ufw` | warning | ufw увімкнений, публікація не дозволена ufw, а `trace(internet, tcp://<publicIp>:<hostPort>)` доходить | `ufw on app-1 doesn't allow 8080/tcp, yet api is reachable there: Docker's rules bypass ufw.` |
| `no-firewall` | warning | хост із publicIp, хмарного фаєрвола немає/вимкнений і ufw вимкнений | `db-1 has a public IP and no firewall at all.` |
| `proxy-bypass` | warning | N — ціль маршруту проксі, а матриця internet → N `public` | `api is behind caddy, but 203.0.113.2:3000 also exposes it directly, skipping TLS and whatever caddy enforces.` |
| `stale-dns-record` | warning | A-запис, IP якого немає в жодного хоста | `api.example.com points at 203.0.113.99, which no server in this project has.` |
| `plain-secret` | warning | власна змінна, `secret: false`, ключ закінчується на `PASSWORD`, `PASS`, `SECRET`, `TOKEN`, `API_KEY`, `PRIVATE_KEY` або `CREDENTIALS`, значення без посилань (усі сервіси) | `api.JWT_SECRET looks like a secret but isn't marked secret.` |
| `database-no-volume` | warning | база з `volume: null` (усі сервіси) | `postgres has no volume: its data is gone when the container is recreated.` |
| `no-healthcheck` | tip | app з `healthcheck: null`, доступний з інтернету (будь-яка непорожня клітинка internet) | `api has no healthcheck: if it hangs, traffic keeps flowing to it.` |

docs правил: ufw/Docker — як у кроці 6c; exposed/dead-publish/proxy-bypass —
`https://docs.docker.com/engine/network/port-publishing/`; ssh —
`https://man.openbsd.org/sshd_config`; no-firewall — docs хмарного фаєрвола
провайдера; stale-dns — `https://developers.cloudflare.com/dns/manage-dns-records/`;
volume — `https://docs.docker.com/engine/storage/volumes/`; healthcheck —
`https://docs.docker.com/reference/dockerfile/#healthcheck`; змінні — як у `help.ts`.

### A8. Шаблони

- `multi-cloud`: у Security group `app-1` додати `80/tcp` і `443/tcp` від
  `0.0.0.0/0` (description `HTTP`, `HTTPS`), щоб веб-шлях працював, а пастка
  лишилась одна — `api → postgres`.
- Тести: multi-cloud — `trace(internet, https://api.example.com)` доходить до `api`
  через Cloudflare і caddy; єдина error в аудиті — `unreachable-dependency`
  api → postgres. fullstack — нуль error; `trace(internet, http://<ip>)` доходить до
  сервісу маршруту `/`.

### A9. Експорт

Усе нове — через `src/engine/index.ts` (типи reachability й audit теж).

---

## Частина B — стор і UI

### B1. Стор

- `trace: TraceRequest | null` — поза історією; скидається при відкритті/створенні проєкту.
- `bottomPanel: { open: boolean; tab: 'audit' | 'trace' | 'reachability' }` —
  `localStorage['infra-lab:bottom-panel']`.
- `auditDisabled: string[]` — `localStorage['infra-lab:audit-disabled']`.
- `laptopIp` — `localStorage['infra-lab:laptop-ip']`, за замовчуванням `192.0.2.10`.
- Дії: `setTrace(request)`, `openTrace(request)` (ставить trace, відкриває панель на
  Trace), `setBottomPanel(patch)`, `toggleAuditRule(id)`, `setLaptopIp(ip)`. Жодна не пише в історію.
- Тести: ці дії не пишуть в історію; trace скидається при newProject; localStorage
  читається й пишеться.

### B2. Похідні дані — `src/ui/analysis.ts`

Хуки `useTraceResult()`, `useAudit()`, `useMatrix()`. Мемоізація за посиланням на
`graph` (immer дає нове посилання лише при зміні): матриця й аудит рахуються раз
на зміну графа, спільно для всіх компонентів. Trace перераховується наживо —
виправив фаєрвол, і хоп одразу зелений.

### B3. Нижня панель — `src/ui/bottom/`

Під канвасом (між AddPanel та Inspector), в обох видах. Згорнута — смужка 32px з
вкладками `Audit` (лічильники ✖ ⚠ 💡 кольорові, через lucide-іконки), `Trace`,
`Reachability`; клік відкриває. Відкрита — ~300px, кнопка згорнути.

**Trace:**
- Ліворуч форма: Source (select: Internet, My laptop, розміщені сервіси;
  нерозміщені — disabled з `not deployed`), поле IP ноута, коли вибрано laptop;
  Target (input + `datalist` із `suggestTargets`), під ним до 6 чипів-підказок;
  кнопка `Trace` (і Enter).
- Праворуч результат: банер — зелений `Reached <service|server>` або червоний
  `Blocked` з `symptom` у mono-блоці `What the client sees`. Далі список хопів:
  іконка статусу, бейдж шару, title, detail, `Fix:` (якщо є), посилання `Docs`.
  Клік по хопу з `at` → виділяє сутність (якщо це host/network/dnsZone, а вид —
  Services, перемикає на Topology).
- `invalid` → текст причини під полем.

**Reachability:** таблиця: рядки — джерела, колонки — `service:port`. Клітинка —
чип: `public` (червоний для баз, помаранчевий для решти), `proxy` (зелений),
`private` (синій), `docker` (блакитний), `—` (сірий). Tooltip — запит. Клік —
`openTrace(cell.request)`. Під таблицею легенда й примітка про нерозміщені сервіси.

**Audit:** зверху лічильники й кнопка `Rules` (popover з чекбоксами правил,
іконка severity, `rationale` як підказка). Список findings: іконка, message, fix
(приглушено), `Docs`, кнопки `Show` (виділити `at[0]`, з перемиканням виду як
вище) і `Trace` (якщо є `trace`). Порожньо → `No problems found.`

### B4. Підсвітка шляху на канвасах

Із результату trace будуємо шлях — `at` хопів по порядку, без підряд повторів;
для internet/laptop на початку — вузол Internet (у Topology). Статус локації —
найгірший статус її хопів.

- Topology: кільце навколо хоста/сервісу/мережі/зони/Internet — зелене (pass),
  жовте (warn), червоне (fail). Ребра між сусідніми локаціями шляху (Internet→хост,
  зона→хост, хост↔мережа, залежність сервісів) — `animated` і кольорові.
- Services: те саме для карток сервісів і ребер залежностей.
- Без активного trace — нічого не підсвічуємо.

### B5. Інспектор ребра

Виділене ребро залежності (зараз інспектор порожній) → панель: `api → postgres`,
вид (`reference`/`route`), змінні/маршрути з ребра, кнопка
`Trace this connection` → `openTrace(connectionRequest(...))`.

### B6. Deploy tab

Host address у публікації — select: `0.0.0.0 (all interfaces)`,
`127.0.0.1 (this server only)`, publicIp хоста, IP інтерфейсів із назвою мережі
(`10.100.0.3 (wg)`). Під рядком — `publishAddressProblem` червоним.

### B7. Довідка

Нові теми в `help.ts`: `trace`, `reachabilityMatrix`, `dockerUfw`,
`cloudflareProxy`, `dockerDns`. Коротко, англійською, з посиланнями.

---

## Готово, коли

- lint, typecheck, тести, build — зелені.
- Multi-cloud: аудит показує одну error `api can't reach postgres` з поясненням про
  Docker DNS; `Trace` з неї показує fail на `docker-dns`. Після виправлення
  (публікація postgres на `10.100.0.x:5432` і `DATABASE_URL` на цю IP) error зникає,
  і `database-exposed` не зʼявляється.
- Сценарії місій 1, 2, 4, 5 проходяться вручну, рушій пояснює кожну помилку:
  1. сервіс на `:3000` стає доступним з інтернету після публікації;
  2. `listen 127.0.0.1` → fail на контейнері з поясненням;
  4. postgres доступний лише для `api` (матриця);
  5. `ufw` увімкнений без правила, а порт опублікований → warn і finding `docker-bypasses-ufw`.
- Підсвітка шляху в обох видах, клік у матриці відкриває trace.
