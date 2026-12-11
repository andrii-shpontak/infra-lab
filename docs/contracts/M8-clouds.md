# Контракт M8 — Хмари детальніше: Cloudflare і AWS, місія 12

Джерело правди для M8. Типи додаються в `src/engine/model/types.ts`
(`schemaVersion: 5`) перед стартом виконавця — див. блоки `ts` нижче, вони
переносяться туди дослівно. Змінювати — лише з погодження.

Ідея етапу: дві найчастіші «хмарні» теми, де фулстек-розробник губиться.
1. Cloudflare: що означають режими SSL (Off / Flexible / Full / Full
   (strict)), чому `Flexible` + Caddy дає нескінченний редірект, чому
   `Full (strict)` хоче справжній сертифікат на origin, що таке WAF і кеш на
   краю, і як Tunnel відкриває сайт з **нулем** вхідних портів.
2. AWS: VPC, public/private subnet (це лише маршрут до IGW!), NAT для
   вихідного трафіку, Security Group, що посилається на іншу SG, ALB перед
   інстансами, RDS у приватних підмережах.

Чесність (кожен пункт — тест):
- Cloudflare `Off` → HTTPS на краю немає; `Flexible` → край ходить на origin
  по HTTP :80; `Full` → HTTPS :443, будь-який сертифікат; `Full (strict)` →
  HTTPS :443 і валідний сертифікат (публічний або Cloudflare Origin CA).
- Помилки Cloudflare: origin не відповідає на 443 → `521`; TLS не
  домовився (origin без TLS на 443) → `525`; сертифікат невалідний у strict →
  `526`; таймаут → `522`; `Flexible` + origin, що редіректить HTTP→HTTPS
  (Caddy з іменем сайту) → браузер `ERR_TOO_MANY_REDIRECTS`.
- WAF-правило спрацьовує до origin: клієнт бачить `403` від Cloudflare, origin
  нічого не бачить. Cache HIT — запит не доходить до origin.
- Tunnel: `cloudflared` сам підключається назовні; DNS — CNAME на
  `<id>.cfargotunnel.com` (proxied); на сервері не треба жодного відкритого
  вхідного порту; фаєрвол може бути «deny all inbound».
- AWS: «public subnet» = у її route table є `0.0.0.0/0 → igw`. Інстанс без
  публічної IP або в підмережі без IGW-маршруту не досяжний з інтернету.
  Вихід в інтернет з приватної підмережі — лише через NAT gateway (а сам NAT
  стоїть у публічній підмережі).
- SG — stateful, лише allow; джерелом може бути інша SG (`sg:<host>`), тоді
  дозволено трафік від інстансів з тією SG через приватну IP.
- ALB: потребує ≥ 2 підмереж у різних AZ, власну SG, target group з
  health check; цілі — інстанси (порт на хості). Інстанси за ALB можуть бути в
  приватних підмережах.
- RDS: керована база, без SSH/Docker/ufw; endpoint — DNS-імʼя, що резолвиться
  в приватну IP у VPC; `publiclyAccessible: false` → ззовні недосяжна навіть з
  відкритою SG.

---

## Модель v5

```ts
export type CloudflareSslMode = 'off' | 'flexible' | 'full' | 'strict';

export interface WafRule {
  id: string;
  description: string;
  /** Empty matches every path. */
  pathPrefix: string;
  /** IPv4 CIDR; empty matches every client. */
  sourceCidr: string;
  action: 'block' | 'challenge' | 'skip';
}

export interface CacheRule {
  id: string;
  pathPrefix: string;
  edgeTtlSec: number;
  /** Simulated share of requests answered from the edge. */
  hitRatioPercent: number;
}

export interface CloudflareSettings {
  sslMode: CloudflareSslMode;
  alwaysUseHttps: boolean;
  wafRules: WafRule[];
  cacheRules: CacheRule[];
}

DnsZone += { cloudflare: CloudflareSettings | null }   // не null рівно тоді, коли provider === 'cloudflare'
  // дефолт для нових і мігрованих cloudflare-зон: { sslMode: 'full', alwaysUseHttps: false, [], [] }
  // (Cloudflare за замовчуванням ставить Full для нових зон з 2022 — перевірити й дати посилання в help)

/** What a proxy presents on 443. `auto`: a publicly trusted certificate (ACME); `internal`: self-signed. */
export type OriginTls = 'auto' | 'internal' | 'origin-ca' | 'off';
ProxyNode += { tls: OriginTls }   // дефолти: caddy 'auto', traefik 'auto', nginx 'off', cloudflared 'off'
ProxyEngine += 'cloudflared'      // routes = ingress rules; з'єднується назовні, не публікує портів

export interface Subnet {
  id: string;
  name: string;
  cidr: string;
  availabilityZone: string;       // 'eu-central-1a'
  /** Default route of the subnet's route table. */
  route: 'internet-gateway' | 'nat-gateway' | 'none';
}
PrivateNetwork += {
  /** AWS VPC only; empty for other kinds. */
  subnets: Subnet[];
  internetGateway: boolean;
  /** Subnet ids that hold a NAT gateway (must be internet-gateway subnets). */
  natGatewaySubnetIds: string[];
}
NetworkInterface += { subnetId: string | null }   // обовʼязково для AWS VPC, null для решти

export type HostKind = 'server' | 'managed-database' | 'load-balancer';
Host += {
  kind: HostKind;
  /** managed-database: `postgres.c9x.eu-central-1.rds.amazonaws.com`; load-balancer: ALB DNS name. Null for servers. */
  endpoint: string | null;
  /** managed-database only. */
  publiclyAccessible: boolean;
  /** load-balancer only. */
  listeners: AlbListener[];
}
export interface AlbListener {
  id: string;
  port: number;
  protocol: 'http' | 'https';
  /** For https: an ACM certificate exists for this name. */
  certificateDomain: string | null;
  /** HTTP listener that only redirects to HTTPS. */
  redirectToHttps: boolean;
  targets: { hostId: HostId; port: number }[];
  healthCheckPath: string;
}
FirewallRule.source += може бути `sg:<host name>` (AWS: SG іншого інстансу)
```

Обмеження (`schema.ts` / `validation.ts`, з поясненнями): `managed-database`
і `load-balancer` — лише provider `aws`; на `managed-database` можна розмістити
рівно одну базу (без `publish`, без Docker-мереж); на `load-balancer` —
нічого; ALB ≥ 2 інтерфейси в підмережах різних AZ; NAT лише в IGW-підмережі;
інтерфейс AWS VPC — з `subnetId` цієї VPC, IP з CIDR підмережі.

Міграція v4 → v5 з дефолтами, фікстура v4. AWS EC2, як і раніше,
створюється без мережі; `Add AWS VPC` створює
VPC `10.0.0.0/16` з двома публічними (`10.0.1.0/24` a, `10.0.2.0/24` b) і двома
приватними (`10.0.11.0/24` a, `10.0.12.0/24` b) підмережами, IGW і без NAT.
Нові фабрики: `createManagedDatabase` (RDS), `createLoadBalancer` (ALB).

---

## Частина A — рушій

### A1. Trace: Cloudflare
- `cloudflare()` враховує `sslMode`, `alwaysUseHttps` (http → 301 на https,
  warn-хоп), WAF (перше правило, що збіглося за path і джерелом: laptop IP
  або internet = «any»; `block`/`challenge` → fail `cdn`, симптом
  `HTTP 403` з тілом Cloudflare; `skip` — pass із приміткою), cache rules
  (GET з відповідним шляхом → pass-хоп `Served from Cloudflare's cache (HIT
  for N% of requests)`, trace продовжує до origin, щоб показати MISS-шлях).
- Край → origin: схема й порт за режимом; на origin перевіряється `tls`
  проксі, що слухає (через наявний шлях arrive → proxy): `off` на 443 →
  `525`, ніхто на 443 → `521`, `internal` у strict → `526`, `origin-ca` поза
  Cloudflare (клієнт напряму) → warn у curl `SSL certificate problem`.
  `flexible` + проксі з `tls: 'auto'` → fail `ERR_TOO_MANY_REDIRECTS`
  (з поясненням петлі).
- Симптоми (`symptoms.ts`): `cloudflare` стиль доповнити `Error 525 SSL
  handshake failed`, `Error 526 Invalid SSL certificate`, `403 Forbidden`,
  `ERR_TOO_MANY_REDIRECTS`.

### A2. Trace: Tunnel
- DNS CNAME на `*.cfargotunnel.com` у Cloudflare-зоні — не «external»: шукаємо
  проксі `cloudflared`, у якого є маршрут на цей host (ідентифікатор тунелю =
  id вузла cloudflared; генератор пише `<node id>.cfargotunnel.com`).
- Хопи: `dns` → `cdn` (Cloudflare edge) → `tunnel` pass `Through the
  outbound tunnel from cloudflared on app-1: no inbound port is opened` →
  `proxy` (маршрути cloudflared) → далі як звичайний upstream (Docker DNS).
  Хмарний фаєрвол/ufw/публікації не перевіряються — їх оминає вихідне
  з'єднання. cloudflared без розміщення → fail `Error 1033 Argo Tunnel
  error`.
- `suggestTargets`: імена tunnel-маршрутів.

### A3. Trace: AWS
- Маршрутизація з інтернету на публічну IP інстансу вимагає: інтерфейс у
  VPC-підмережі з `route: 'internet-gateway'` і `internetGateway: true`; інакше
  fail `routing` з поясненням «public subnet = route to an internet gateway».
- SG з джерелом `sg:<host>` дозволяє, якщо джерело — сервіс/хост із цим
  іменем через приватну IP у тій самій VPC.
- `load-balancer`: DNS CNAME на `endpoint` ALB → хоп `cloud-firewall` (SG
  ALB) → новий шар `load-balancer`: listener на порт (немає — fail
  `Connection refused`/timeout як у AWS), `redirectToHttps` → 301-warn,
  https без `certificateDomain` для імені → fail `SSL: no alternative
  certificate subject name matches`, далі цілі: перша здорова (health check —
  чи доходить trace `http://<target private ip>:<port><healthCheckPath>` від
  ALB); жодної здорової → fail `502 Bad Gateway` (ALB) / `503` (порожня target
  group). ALB → ціль іде приватною IP (SG цілі має дозволити джерело `sg:<alb>`
  або CIDR VPC).
- `managed-database`: endpoint резолвиться (як DNS-імʼя, без зони) у приватну
  IP з VPC; ззовні — лише якщо `publiclyAccessible` і підмережа з IGW. Прибуття:
  SG → listener бази (без ufw і Docker).
- Вихідний трафік: ціль поза проєктом (будь-яке імʼя без зони в проєкті, напр.
  `https://api.stripe.com`, `https://registry-1.docker.io`) від сервісу —
  новий шлях `egress`: публічна IP хоста → pass; AWS приватна підмережа з
  NAT → pass `via NAT gateway`; без NAT/IGW → fail `timeout` з поясненням
  (саме тому `docker pull` висне на приватному EC2). Не AWS без публічної IP
  (home) → pass через NAT роутера. Хоп-шар — `routing`.

### A4. Матриця, аудит
- Матриця враховує все вище автоматично (вона — лише trace).
- Нові правила (файл + тест + реєстрація):
  - `cloudflare-flexible` (warning): proxied-запис у зоні з `flexible` —
    «трафік від Cloudflare до origin іде відкритим текстом».
  - `cloudflare-origin-open` (warning): proxied-імʼя, а origin (443/80)
    досяжний напряму з інтернету в обхід Cloudflare (trace з internet на
    `https://<origin ip>` з Host доходить до того ж сервісу) — WAF і кеш
    можна оминути.
  - `rds-public` (error): `managed-database` з `publiclyAccessible`.
  - `private-subnet-no-egress` (warning): сервіс на інстансі в приватній
    підмережі без NAT — образи не завантажаться, зовнішні API недоступні.
  - `alb-single-az` — не потрібне: це помилка валідації.

### A5. Генератори
- `cloudflared`: сервіс compose `cloudflare/cloudflared:2025.1.0` з
  `command: tunnel --no-autoupdate run`, `TUNNEL_TOKEN: ${CLOUDFLARED_TUNNEL_TOKEN}`
  у `.env` (порожнє + нотатка «створи тунель у Zero Trust → Networks →
  Tunnels»), `config.yml` з `ingress:` (для локально керованого варіанту, з
  коментарем). Без `ports`.
- Caddy з `tls: 'internal'` → `tls internal` у сайті; `origin-ca` → `tls
  /etc/caddy/origin.pem /etc/caddy/origin-key.pem` + нотатка; nginx з `tls`
  ≠ off → `listen 443 ssl` з шляхами сертифікатів і нотаткою.
- `cloudflare.md` на зону: режим SSL, правила WAF/кешу людською мовою і де їх
  клацнути в дашборді.
- AWS: `aws/<vpc>.md` — опис VPC/підмереж/route tables/NAT/ALB/RDS і
  відповідні команди AWS CLI (`aws ec2 create-vpc`, `create-subnet`,
  `create-route`, `elbv2 create-load-balancer`, `rds create-db-instance`) як
  довідка. Сервіси на RDS не потрапляють у compose (база керована) —
  змінні зʼєднання з endpoint.
- Снапшоти, справжні інструменти (`compose config`, `caddy validate`).

### A6. Місія 12 — **aws-style — The AWS way**
Старт: VPC з 2 публічними й 2 приватними підмережами, IGW, без NAT; EC2
`web-1` у **публічній** підмережі з публічною IP, на ньому caddy + api +
postgres у Docker, SG відкрита 22/80/443/5432 з усього світу; зона
`example.com` (route53) із записом `app` → IP web-1.
Цілі: `https://app.example.com` доходить до api **через ALB**; api стоїть
на інстансі в **приватній** підмережі без публічної IP; база — `managed-database`
(RDS), недосяжна з інтернету, і api до неї доходить; api може вийти в
інтернет (`https://registry-1.docker.io` від api — pass через NAT).
Keep: немає. Розвʼязок (тест): створити ALB у двох публічних підмережах із
сертифікатом на `app.example.com` і listener 443 → app-1:3000, перенести api
на новий EC2 у приватній підмережі (SG: 3000 від `sg:alb`), RDS у приватних
підмережах, NAT у публічній підмережі, приватні route tables → NAT, запис
`app` → CNAME на ALB.

Місія 8 отримує додаткові цілі (оновити тест і тексти): `Full (strict)`
і `Always Use HTTPS`; бонус-місія **8b tunnel — Zero open ports**: той самий
сайт через cloudflared, хмарний фаєрвол «нуль вхідних правил», SSH лише
з ноута; ціль — сайт працює, а `https://<IP>` і `http://<IP>` з інтернету
заблоковані.

---

## Частина B — UI

- DNS-зона Cloudflare: секції `SSL/TLS` (режим з поясненням кожного рядком і
  схемою «browser → Cloudflare → origin» з замком/відкритим замком на кожній
  ділянці), `Always Use HTTPS`, `WAF custom rules` (таблиця з add/remove),
  `Cache rules`.
- Proxy: `TLS on the origin` (селект з поясненням), engine `cloudflared` у
  панелі додавання (іконка хмари), для нього — «Ingress rules» замість Routes.
- Topology: VPC рендериться як група з підгрупами підмереж (public — з
  позначкою IGW, private — з NAT/без), інстанси — у своїй підмережі; ALB —
  вузол-«шлюз» над підмережами; RDS — вузол бази з хмарною іконкою;
  IGW/NAT — маленькі значки на межі VPC/підмережі. Elk: вкладені групи.
- Додавання: `AWS ALB`, `AWS RDS`, `Cloudflare Tunnel` у лівій панелі;
  інспектори: ALB (listeners, targets, health check path, підмережі), RDS
  (engine/version, publicly accessible, підмережі), VPC (підмережі з route,
  IGW, NAT), інтерфейс EC2 — вибір підмережі.
- Довідка: `cloudflareSsl`, `cloudflareWaf`, `cloudflareCache`,
  `cloudflareTunnel`, `awsVpc`, `awsSubnets`, `awsNat`, `awsSecurityGroups`,
  `awsAlb`, `awsRds` — з посиланнями на офіційні доки.

## Готово, коли
- lint, typecheck, тести, build — зелені; заборонені патерни відсутні.
- Згенеровані конфіги (з cloudflared і tls-варіантами) проходять справжні
  інструменти.
- У браузері пройдено місії 8 (оновлену), 8b і 12; trace показує 525/526,
  петлю редіректів, 403 від WAF, HIT кешу, тунель без відкритих портів, ALB
  → приватний інстанс, вихід через NAT.
