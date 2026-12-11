# Контракт M2 — Topology view

Джерело правди для реалізації M2. Типи зафіксовано в `src/engine/model/types.ts`
(`schemaVersion: 2`): `Host`, `PrivateNetwork`, `DnsZone`, `Placement`,
`PortPublish`, `Firewall`, `DockerNetwork`. Змінювати їх — лише з погодження.

Ідея етапу: під кожним сервісом зʼявляється «де він живе». Сервер у провайдера
й регіоні, його публічна IP, два шари фаєрволу (хмарний і `ufw`), Docker-мережі
на сервері, приватні мережі між серверами, DNS-записи. Цей етап **лише
моделює й показує**. Чи дійде запит, рахує M3 (trace), тож тут — тільки
валідація даних і очевидні конфлікти.

Чесність моделі важливіша за зручність:
- DNS-запис зберігає IP-літерал, а не посилання на сервер. Змінив IP сервера —
  запис і далі дивиться на старий, як у житті.
- Дефолти провайдерів відповідають реальним образам: у AWS Security Group
  завжди є, і майстер запуску відкриває SSH для `0.0.0.0/0`; у Hetzner і
  DigitalOcean хмарний фаєрвол за замовчуванням не підключений; `ufw` на
  стоковій Ubuntu неактивний.
- Публічні IP беремо з документаційних діапазонів (RFC 5737): `203.0.113.0/24`,
  потім `198.51.100.0/24`. Вони ніколи не належать реальним машинам.

---

## Частина A — рушій (`src/engine/`, чистий TS, з тестами)

Правила ті самі, що в M1: операції мутують граф, жодної випадковості чи часу
всередині (лише через `Random`/аргументи), тексти помилок англійською й
пояснюють «чому».

### A1. IPv4 — `src/engine/net/ipv4.ts`

```ts
export function parseIpv4(value: string): number | null;   // '10.0.0.1' → uint32; суворо 4 октети 0–255, без ведучих нулів
export function formatIpv4(value: number): string;
export interface Cidr { network: number; prefix: number }  // network уже вирівняна за маскою
export function parseCidr(value: string): Cidr | null;      // '10.0.0.0/16'; '10.0.0.5/16' — null (адреса не є адресою мережі)
export function cidrContains(cidr: string, ip: string): boolean;
export function cidrsOverlap(a: string, b: string): boolean;
/** Перша вільна адреса для хоста: пропускає адресу мережі, `.1` (шлюз) і broadcast. null — мережа заповнена. */
export function nextFreeIp(cidr: string, taken: readonly string[]): string | null;
```

### A2. Провайдери — `src/engine/providers.ts`

```ts
export interface HostProviderInfo {
  id: HostProvider;
  label: string;          // 'AWS', 'Hetzner', 'DigitalOcean', 'Home server'
  machineLabel: string;   // 'EC2 instance', 'Cloud server', 'Droplet', 'Home server'
  regions: readonly { code: string; label: string }[];
  /** always — не можна вимкнути (AWS SG); optional — можна (Hetzner, DO); none — немає (home). */
  cloudFirewall: 'always' | 'optional' | 'none';
  cloudFirewallLabel: string | null; // 'Security group', 'Cloud Firewall', 'Cloud Firewall', null
  vpcLabel: string | null;           // 'VPC', 'Private network', 'VPC', null — null: немає провайдерської приватної мережі
}
export const HOST_PROVIDERS: Readonly<Record<HostProvider, HostProviderInfo>>;
export const DNS_PROVIDERS: Readonly<Record<DnsProvider, { label: string; supportsProxy: boolean }>>;
```

Регіони: AWS — `eu-central-1` Frankfurt, `eu-west-1` Ireland, `us-east-1` N. Virginia;
Hetzner — `fsn1` Falkenstein, `nbg1` Nuremberg, `hel1` Helsinki, `ash` Ashburn;
DigitalOcean — `fra1` Frankfurt, `ams3` Amsterdam, `nyc3` New York; home — `home` Home.
DNS: `cloudflare` (proxy так), `route53`, `hetzner-dns` (proxy ні).

### A3. Схема v2 і міграція — `src/engine/model/schema.ts`, `src/engine/model/migrations.ts`

- `parseProject` приймає `schemaVersion` 1 і 2. Версію 1 мігрує: `graph.hosts = []`,
  `graph.networks = []`, `graph.dnsZones = []`, `placement: null` у кожного вузла.
  Далі валідація як v2. Невідома версія → помилка `Unsupported schemaVersion N`.
- Типова перевірка `z.infer` ↔ `LabProject` в обидва боки лишається.
- Додаткові інваріанти (помилка з шляхом, як у M1):
  - унікальні `id` і `name` серед hosts; так само серед networks (простори імен
    hosts / networks / services окремі);
  - `publicIp` — валідна IPv4 або `null`; `cidr` мереж — валідний `parseCidr`;
  - `interfaces[].networkId` існує, `ip` в CIDR мережі, IP унікальна в межах мережі;
  - `placement.hostId` існує, `dockerNetworkIds` належать цьому хосту;
  - порти в `publish` і `FirewallRule.ports` — 1–65535, `from <= to`; `source` — валідний CIDR;
  - DNS: `A` — валідна IPv4; `CNAME` — імʼя хоста; `domain` зони — імʼя хоста з крапкою.

### A4. Фабрики — `src/engine/graph/factories.ts` (доповнити)

`createNode` тепер ставить `placement: null`. `createEmptyProject` — `schemaVersion: 2`
і порожні `hosts`, `networks`, `dnsZones`.

```ts
export function createHost(provider: HostProvider, graph: InfraGraph, random: Random): Host;
export function createPrivateNetwork(kind: 'vpc' | 'wireguard', provider: HostProvider | null, graph: InfraGraph, random: Random): PrivateNetwork;
export function createDnsZone(provider: DnsProvider, graph: InfraGraph, random: Random): DnsZone;
export function createDockerNetwork(host: Host, random: Random): DockerNetwork;
```

| Що | Дефолти |
| --- | --- |
| host aws | імʼя `ec2`, перший регіон, 2 vCPU / 4096 MB, publicIp — наступна вільна з `203.0.113.0/24` → `198.51.100.0/24` серед усіх publicIp графа; cloudFirewall `enabled: true` з правилом `22/tcp` від `0.0.0.0/0`, description `SSH (launch wizard default)`; hostFirewall вимкнений, без правил; dockerNetworks `[default 172.18.0.0/16]` |
| host hetzner | імʼя `hetzner`, cloudFirewall вимкнений і порожній, решта як вище |
| host digitalocean | імʼя `droplet`, як hetzner |
| host home | імʼя `homelab`, `publicIp: null`, cloudFirewall вимкнений (його немає) |
| vpc | імʼя `vpc`, provider обовʼязковий і має `vpcLabel !== null`, cidr — перша вільна `10.N.0.0/16` (N від 0), що не перетинається з мережами графа |
| wireguard | імʼя `wg`, provider `null`, cidr — перша вільна `10.100+N.0.0/24` |
| dns zone | домен `example.com`, далі `example.net`, `example.org`, `example-2.com`…; records `[]` |
| docker network | імʼя `net`, `net-2`… (унікально в хості), cidr — перша `172.(18+N).0.0/16`, що не перетинається з Docker-мережами цього хоста |

Імена — через `uniqueName` у своєму просторі.

### A5. Операції — `src/engine/graph/topology.ts`

```ts
export function addHost(graph: InfraGraph, host: Host): void;
/** Сервіси з цього хоста стають `placement: null`. */
export function removeHost(graph: InfraGraph, id: HostId): void;
export function renameHost(graph: InfraGraph, id: HostId, name: string): OperationResult;
export function addNetwork(graph: InfraGraph, network: PrivateNetwork): void;
/** Прибирає інтерфейси хостів у цій мережі. */
export function removeNetwork(graph: InfraGraph, id: string): void;
export function renameNetwork(graph: InfraGraph, id: string, name: string): OperationResult;

/** IP — `nextFreeIp`. */
export function attachHost(graph: InfraGraph, hostId: HostId, networkId: string): OperationResult;
export function detachHost(graph: InfraGraph, hostId: HostId, networkId: string): OperationResult;

/** Переносить сервіс на хост. Новий хост → dockerNetworkIds = [перша Docker-мережа хоста]; publish зберігається. */
export function placeService(graph: InfraGraph, nodeId: NodeId, hostId: HostId): OperationResult;
export function unplaceService(graph: InfraGraph, nodeId: NodeId): OperationResult;
/** Прибирає мережу з placement усіх сервісів цього хоста. */
export function removeDockerNetwork(graph: InfraGraph, hostId: HostId, dockerNetworkId: string): OperationResult;
```

Правила `attachHost`:
- vpc іншого провайдера → «AWS VPC only accepts AWS machines. Join servers across providers with a WireGuard network instead.» (назви з `HOST_PROVIDERS`);
- уже в мережі → помилка; мережа заповнена → помилка.

Правила `placeService`:
- хост без Docker-мереж → «<host> has no Docker network. Add one first.»;
- той самий хост → `ok` без змін.

### A6. Валідація (чисті функції, повертають текст або порожній список)

```ts
export interface PublishConflict { hostId: HostId; nodeIds: [NodeId, NodeId]; message: string }
/** Однаковий hostPort+protocol і адреси перетинаються (0.0.0.0 перетинається з усім). Текст як у Docker: "Bind for 0.0.0.0:80 failed: port is already allocated". */
export function publishConflicts(graph: InfraGraph): PublishConflict[];
export function validateFirewallRule(rule: FirewallRule): string | null;
/** У CIDR, не адреса мережі, не `.1`, не broadcast, не зайнята іншим хостом у цій мережі. */
export function validateInterfaceIp(graph: InfraGraph, hostId: HostId, networkId: string, ip: string): string | null;
export function validateDnsRecord(zone: DnsZone, record: DnsRecord): string | null;
export function validateHostName(name: string, graph: InfraGraph, selfId?: HostId): string | null;
```

`validateDnsRecord`:
- `A` — IPv4; `CNAME` — імʼя хоста;
- `CNAME` на `@` — помилка «A CNAME can't live at the zone apex because the apex also needs SOA and NS records.», але для `cloudflare` дозволено (CNAME flattening);
- `proxied` — лише для провайдера з `supportsProxy` і типів A/AAAA/CNAME;
- `ttl` — ціле ≥ 60, або `1` у Cloudflare (Auto);
- `CNAME` з тим самим імʼям, що й інший запис зони, — помилка (CNAME не може співіснувати з іншими записами).

### A7. Похідні дані

```ts
/** Детерміновано: у кожній Docker-мережі хоста сервіси за порядком `graph.nodes` отримують .2, .3…; .1 — шлюз. */
export function containerAddresses(graph: InfraGraph): Map<NodeId, { dockerNetworkId: string; ip: string }[]>;

export interface DnsStep { fqdn: string; zoneId: string; record: DnsRecord }
export interface DnsResolution {
  fqdn: string;
  steps: DnsStep[];
  addresses: string[];          // кінцеві A-записи
  proxied: boolean;             // хоч один крок proxied
  problem: null
    | { kind: 'nxdomain' }                       // зону знайдено, запису немає / зони немає
    | { kind: 'cname-loop'; chain: string[] }
    | { kind: 'external'; target: string };      // CNAME веде за межі зон проєкту
}
/** Зона — найдовший суфікс; запис — точний, потім wildcard `*.x`; CNAME-ланцюжок до 8 кроків. */
export function resolveDnsName(graph: InfraGraph, fqdn: string): DnsResolution;
export function fqdnOf(zone: DnsZone, record: DnsRecord): string; // '@' → домен
export function hostByPublicIp(graph: InfraGraph, ip: string): Host | null;
```

### A8. Шаблони — `src/content/templates.ts`

- `fullstack`: розмістити все на одному хості Hetzner `app-1`; `caddy` публікує
  `0.0.0.0:80→80` і `0.0.0.0:443→443`; решта без publish.
- `node-postgres`: лишається нерозміщеним (видно лейн «Not deployed»).
- Новий `multi-cloud` («Two clouds, one app»): AWS `app-1` (eu-central-1) з `caddy` і
  `api`; Hetzner `db-1` (fsn1) з `postgres`; WireGuard-мережа `wg`, обидва хости
  в ній; `caddy` → `api`, `api` → `postgres`; Cloudflare-зона `example.com` з
  `A @` і `A api` → publicIp `app-1`, `proxied: true`.
  Тут `api.DATABASE_URL` резолвиться в `postgres:5432` — і це навмисно: Docker-DNS
  не працює між різними серверами. Це пастка для M3, зараз нічого не виправляємо.
- Тест: кожен шаблон проходить `parseProject`, нуль `publishConflicts`, нуль
  проблем резолвінгу змінних, усі DNS-записи проходять `validateDnsRecord`.

---

## Частина B — стор і UI

### B1. Стор

- `view: 'services' | 'topology'` — у сторі й у `localStorage['infra-lab:view']`, поза історією.
- Виділення узагальнити: `selection: { type: 'service' | 'host' | 'network' | 'dnsZone' | 'edge'; id: string } | null`
  замість `selectedNodeId`/`selectedEdgeId`. Поза історією; після undo/redo/видалення
  виділення, що вказує на неіснуюче, скидається (як зараз).
- Нові дії стору — тонкі обгортки над операціями A5 через `commit`; неуспішний
  `OperationResult` не пише в історію і показує toast (як у M1).
- Тести стору: removeHost робить сервіси нерозміщеними й undo повертає все;
  невдалий `attachHost` не пише в історію; перемикання view не пише в історію.

### B2. Перемикач видів

У верхній панелі — сегментований перемикач `Services | Topology`. Ліва панель
«Add» залежить від виду: у Topology зверху — Servers (AWS EC2, Hetzner Cloud,
DigitalOcean Droplet, Home server), Networks (VPC — підменю провайдера, WireGuard),
DNS (Cloudflare, Route 53, Hetzner DNS); нижче — ті самі сервіси, що й у Services
(додаються нерозміщеними). У Services view картка сервісу показує маленький
бейдж хоста (`on app-1`) або сірий `not deployed`.

### B3. Topology canvas — `src/ui/topology/`

Автолейаут `elkjs` (`elkjs/lib/elk.bundled.js`, layered, `hierarchyHandling: INCLUDE_CHILDREN`),
перераховується при зміні графа. Позиції в Topology **не зберігаються** — тільки авто.

Вузли React Flow (вкладені через `parentId`):
- **Internet** — вузол угорі.
- **Група провайдер+регіон** — `Hetzner · fsn1 Falkenstein`.
- **Хост** — група всередині: заголовок з імʼям, `machineLabel`, публічна IP або
  `no public IP`, бейджі фаєрволів (`SG: 1 rule`, `ufw: off`).
- **Сервіс** — компактна картка в хості: імʼя, Docker-мережі з IP
  (`default · 172.18.0.2`), публікації (`0.0.0.0:443 → 443`). Конфлікт публікації —
  червона рамка й текст з `publishConflicts`.
- **Not deployed** — окрема група для нерозміщених сервісів.
- **Приватна мережа** — вузол-«шина»: `wg · WireGuard · 10.100.0.0/24`.
- **DNS-зона** — вузол зі списком записів: `api.example.com A 203.0.113.10 (proxied)`;
  запис, IP якого не належить жодному хосту, — жовтим.

Ребра:
- Internet → хост із публічною IP (підпис — IP).
- Хост ↔ приватна мережа (підпис — IP інтерфейсу).
- DNS-зона → хост для кожного A-запису на його IP (підпис — FQDN; proxied — помаранчевим).
- Залежності сервісів (`deriveEdges`) — тонкий пунктир; перемикач `Show dependencies`
  у кутовій панелі (за замовчуванням увімкнений).

Взаємодія:
- Перетягування картки сервісу на інший хост → `placeService`; на `Not deployed` →
  `unplaceService`; кинули в порожнечу — картка повертається на місце (авто-лейаут).
- Клік по хосту / мережі / зоні / сервісу виділяє і відкриває відповідний інспектор.
- `Delete` видаляє виділене (хост, мережу, зону, сервіс, ребро залежності).

### B4. Інспектори

**Сервіс — нова вкладка Deploy:** хост (select, включно з `Not deployed`);
Docker-мережі хоста — чекбокси з IP контейнера; публікації портів: host address
(`0.0.0.0` / `127.0.0.1`), host port, container port (select із портів `listen` +
довільне), protocol; конфлікти з `publishConflicts` червоним під рядком; підказка,
якщо container port не слухається сервісом.

**Хост:** вкладки
- *Settings* — імʼя, провайдер (лише показ), регіон (select), CPU, RAM, публічна IP
  (вкл/викл + значення з валідацією), кнопка Delete server.
- *Firewall* — дві секції: cloud (назва з `cloudFirewallLabel`; перемикач вимкнений
  при `always`/`none` з поясненням) і host (`ufw`). Таблиця правил: ports
  (`22` або `8000-8100`), protocol, source CIDR, description; швидкі кнопки
  `SSH 22`, `HTTP 80`, `HTTPS 443`. Валідація `validateFirewallRule`.
- *Networks* — приватні мережі (приєднати select → `attachHost`, IP з
  `validateInterfaceIp`, відʼєднати); Docker-мережі (додати, перейменувати, CIDR,
  видалити через `removeDockerNetwork`).
- *Services* — список розміщених сервісів з переходом до них.

**Приватна мережа:** імʼя, вид (показ), провайдер, CIDR (редагується лише без
учасників), список хостів з IP.

**DNS-зона:** домен, провайдер, таблиця записів: name, type, value (для `A` —
select із публічних IP хостів або вільний ввід), TTL, proxied (лише Cloudflare).
Під рядком — повний FQDN і куди він веде за `resolveDnsName`
(`→ app-1 (203.0.113.10)` / `⚠ no server in this project has 203.0.113.99`).
Валідація `validateDnsRecord`.

### B5. Пояснення — `src/content/help.ts`

Нові теми: `publicIp`, `cloudFirewall`, `hostFirewall` (згадати, що порти,
опубліковані Docker, обходять `ufw` — детально в M3), `dockerNetwork` (контейнери
бачать одне одного за імʼям лише в спільній мережі й лише на одному сервері),
`privateNetwork` (VPC проти WireGuard), `portPublish` (`0.0.0.0` проти `127.0.0.1`
на хості), `dnsRecord`, `dnsProxied`, `dnsTtl`. Коротко, англійською, з
посиланнями на офіційну документацію.

---

## Готово, коли

- lint, typecheck, тести, build — зелені.
- Шаблон `multi-cloud`: у Topology видно AWS-групу з `app-1` (caddy, api),
  Hetzner-групу з `db-1` (postgres), мережу `wg` між ними, Internet → `app-1`,
  DNS-зону → `app-1`.
- Перетягування `api` на `db-1` переносить його, undo повертає.
- Дві публікації `0.0.0.0:80` на одному хості показують конфлікт.
- Проєкт, збережений у M1 (v1), відкривається без втрат (міграція).
