# Контракт M10 — експерименти

Джерело правди для M10. Усе — статично, без бекенду; кожна частина
незалежна й не ламає ядро, якщо не завантажилась.

Що взято і чому:

| Ідея з плану | Рішення | Чому |
|---|---|---|
| Terraform-генератор | **так** | чистий генератор, перевіряється справжнім `terraform validate` |
| PGlite-консоль | **так** | справжній Postgres у WASM (~3 МБ, ліниво), показує міграції наживо |
| v86-термінал | **замінено** на симульований термінал | образи v86 — десятки МБ; термінал, що відповідає з trace, вчить більше й важить нуль |
| WebContainers | ні | потребує COOP/COEP-заголовків (GitHub Pages їх не ставить) і має ліцензійні умови |
| Gist-синк | ні | потребує GitHub-токена в браузері; замість нього — посилання з проєктом у URL |

---

## 1. Terraform — `terraform/`

Генератор `src/engine/generators/terraform/` додає теку `terraform/` до
експорту:

```
terraform/versions.tf     (required_providers з pinned версіями: hcloud, digitalocean, aws, cloudflare — лише ті, що потрібні)
terraform/variables.tf    (токени провайдерів — sensitive, без значень)
terraform/<provider>.tf   (ресурси провайдера)
terraform/dns.tf          (зони і записи; proxied для Cloudflare)
terraform/outputs.tf      (публічні IP, endpoint-и)
terraform/README.md       (terraform init/plan/apply, що НЕ покрито: docker compose на сервері — це вже генератор compose)
```

- Hetzner: `hcloud_server`, `hcloud_firewall` (+ attachment), `hcloud_network`
  + `hcloud_network_subnet` + `hcloud_server_network`.
- DigitalOcean: `digitalocean_droplet`, `digitalocean_firewall`,
  `digitalocean_vpc`.
- AWS: `aws_vpc`, `aws_subnet`, `aws_internet_gateway`, `aws_nat_gateway` +
  `aws_eip`, `aws_route_table` (+ association), `aws_security_group` з
  правилами (`sg:<host>` → `source_security_group_id`), `aws_instance`,
  `aws_lb` + `aws_lb_listener` + `aws_lb_target_group` (+ attachment),
  `aws_db_instance` + `aws_db_subnet_group`.
- Cloudflare: `cloudflare_record` (proxied), `cloudflare_zone_settings_override`
  (ssl mode, always_use_https), WAF/cache — коментар з посиланням, якщо
  ресурс провайдера нестабільний.
- Kubernetes-кластер: керований (`aws_eks_cluster`/`digitalocean_kubernetes_cluster`)
  — ресурс; k3s — коментар «встанови k3s на сервер».
- Домашній сервер — коментар, що Terraform ним не керує.
- Секрети — лише `variable` з `sensitive = true`; жодних значень у файлах.
- Спани для Config view (рядок ресурсу → вузол/хост/правило).
- Валідація справжнім інструментом:
  `docker run --rm -v <dir>/terraform:/tf -w /tf hashicorp/terraform:1.9 init -backend=false`
  і `... validate` — мають пройти для всіх snapshot-проєктів (мережа до
  registry.terraform.io є). `terraform fmt -check` — теж.

## 2. PGlite — вкладка «SQL» у Postgres

- Залежність `@electric-sql/pglite` (ліниве завантаження через dynamic
  import, у web worker або головному потоці — як простіше; збірка Vite має
  це підтримати, `base` для GitHub Pages).
- Вкладка `SQL` в інспекторі Postgres-вузла: редактор (textarea з
  моноширинним шрифтом), `Run` (Ctrl+Enter), результат таблицею, помилки
  Postgres як є. База — в памʼяті, окрема на кожен Postgres-вузол, живе до
  перезавантаження сторінки; кнопка `Reset database`.
- Готові приклади (select): `Create a table`, `Expand-contract migration`
  (додати колонку → backfill → читати нову → видалити стару, з поясненням
  кожного кроку і чому старий код не ламається), `Breaking migration`
  (rename column — і запит «старого коду» падає з тією ж помилкою, що
  симуляція показує як 500), `Connection limit` (`SHOW max_connections`).
- Лінк з уроку місії 10 на цю вкладку (кнопка «Try it in SQL»).
- Якщо PGlite не завантажився (офлайн) — зрозуміле повідомлення, решта
  працює.

## 3. Посилання з проєктом

- `Share link` у меню проєкту: JSON проєкту → fflate deflate → base64url →
  `#p=<...>` у URL; копіювання в буфер. Відкриття такого URL — діалог
  «Open shared project "<name>"? It will be added as a new project», без
  перезапису поточного.
- Секрети (значення змінних з `secret`) **не** потрапляють у посилання:
  замінюються на порожні, діалог про це каже.
- Ліміт: якщо URL довший за ~64 КБ — повідомлення «project too large for
  a link, use Export».
- Тести: round-trip, вирізання секретів, битий/чужий хеш → помилка без
  падіння.

## 4. Термінал на хості (симульований)

Нова вкладка нижньої панелі `Terminal`: вибір хоста (або «my laptop»), рядок
вводу з історією (↑/↓), вивід моноширинним. Команди відповідають **з тих
самих даних рушія** (trace, генератори, модель), тож термінал ніколи не
суперечить решті UI. Чиста частина — `src/engine/terminal/` (парсер +
команди, з тестами), UI — `src/ui/terminal/`.

Команди (мінімум):
- `curl [-v] [-I] <url>` — trace від цього хоста/ноутбука; `-v` показує
  кроки як `* Trying 203.0.113.2:443...`, `* Connected`, TLS, заголовки;
  результат — реальний для такого збою текст (`curl: (7) Failed to connect…
  Connection refused`, `curl: (28) … timed out`, `curl: (6) Could not
  resolve host`, `502 Bad Gateway` від проксі, 301 від Always Use HTTPS…).
- `dig <name> [+short]`, `nslookup <name>` — з DNS-зон (proxied → IP
  Cloudflare), CNAME-ланцюжки, NXDOMAIN.
- `ping <host|ip>` — ICMP: дозволено чи ні фаєрволами (у моделі ICMP —
  умовно «дозволено, якщо немає явного блоку»; пояснення в help).
- `nc -zv <host> <port>` — TCP-перевірка через trace.
- `ss -tlnp` — що слухає хост (опубліковані порти Docker, sshd).
- `docker ps`, `docker network ls`, `docker compose ps` — з placement-ів;
  на кластері — `kubectl get pods,svc,ingress -n <env>`,
  `kubectl describe networkpolicy`.
- `ufw status verbose` — host firewall; `cat /etc/caddy/Caddyfile`,
  `cat docker-compose.yml` — з генераторів.
- `ip addr` — інтерфейси хоста.
- `help`, `clear`; невідома команда → `command not found` + підказка.
- Кожен вивід, що відповідає збою, має рядок `# why:` з поясненням рушія
  і кнопку «Show in trace».

## 5. Місія 16 — debug-from-terminal (за бажанням, якщо лишиться час)

«Debug it like on a real server»: зламаний проєкт (три поломки: запис DNS
не туди, ufw блокує 443, проксі дивиться не в той порт); цілі — сайт
відкривається; підказки — які команди терміналу запустити.

---

## Готово, коли
- lint, typecheck, тести, build — зелені; `terraform validate` і `fmt
  -check` проходять для snapshot-проєктів.
- У браузері: SQL-вкладка виконує expand-contract приклад; share link
  відкриває проєкт у новій вкладці без секретів; термінал на хості дає
  `curl -v` з тим самим збоєм, що trace.
