# Infra Lab — інструкції для Claude

Особистий навчальний пет-проєкт: конструктор і симулятор інфраструктури
в браузері (Railway-подібний UI), хоститься на GitHub Pages. Повний план —
`docs/PLAN.md`, рішення — `docs/decisions/`, памʼять — `docs/MEMORY.md`.

## Стан

M0–M10 готові (каркас, Service view, Topology view, trace і аудит, середовища, генератори й експорт, місії 1–8, runtime-симуляція, chaos і деплой із місіями 9–11, Cloudflare (SSL, WAF, кеш, Tunnel) і AWS (VPC, NAT, ALB, RDS) з місіями 12–13, Kubernetes з маніфестами й місіями 14–15, Terraform, PGlite SQL, посилання з проєктом, симульований термінал і місія 16). План виконано. Після нього W1 (контракт `docs/contracts/W1-incidents-diagnose-packet.md`): генератор аварій, режим «спершу діагноз» з балами, анімований пакет на топології і вкладка Changes з diff згенерованих файлів. Далі W2 (контракт `docs/contracts/W2-logs-verify-acme-cost-demo-import-iptables.md`): `docker logs` і `iptables -S` у терміналі, verify.sh + CI зі справжніми інструментами, ACME і місія 17, панель вартості, 60-секундне демо, імпорт Caddyfile/nginx.conf.
Потім W3 (контракт `docs/contracts/W3-resources-backups-certmanager-mobile-debrief.md`): памʼять і диск сервера, місії 18–20 (OOM, повний диск, бекапи), cert-manager для Ingress, мобільна версія, розбір після місії. Контракти етапів —
`docs/contracts/`. GitHub-репозиторію ще немає: без remote,
комітів і пушів.

## Правила проєкту

- Мета — навчання користувача. Кожна пастка, яку моделює рушій, має пояснення
  «чому» і «як виправити» та посилання на офіційну документацію.
- `src/engine/` — чистий TypeScript без імпортів з React/DOM. Нова поведінка
  рушія — разом із тестом.
- Жодного бекенду: усе працює статично. Збереження — IndexedDB + JSON-файли.
- TypeScript strict, без `any`.
- Код, ідентифікатори, коміти й увесь UI — англійською. Документація в `docs/` —
  українською.
- Нічого не комітимо й не пушимо без прямого прохання користувача.

## Obsidian

Проєкт у сховищі: `~/work/thinking/obsidian-vault/Projects/Infra-Lab/`.
