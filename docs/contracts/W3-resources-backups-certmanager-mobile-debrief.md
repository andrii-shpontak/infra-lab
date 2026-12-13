# W3: памʼять і диск, бекапи, cert-manager, мобільна версія, розбір після місії

Загальні правила ті самі, що для W1 і W2:
- UI англійською, документація українською;
- без `any`, `as unknown as`, `@ts-ignore`, `@ts-expect-error` чи eslint-disable у не-тестовому коді;
- `src/engine/` — чистий TS без React і DOM, нова поведінка рушія йде разом із тестом;
- коментарі лише «чому», без переказу коду;
- нічого не комітимо, git немає.

Кожна пастка має пояснення «чому», «як виправити» і посилання на офіційну документацію.

## A. Модель v7

`LabProject.schemaVersion` стає `7`. Потрібна міграція `migrateV6`, а ланцюжок у `migrateProject` подовжується. Нові поля такі.

- **`AppNode.logging: LogRotation | null`**, де `LogRotation { maxSizeMb: number; maxFiles: number }`.
  - `null` означає типову поведінку Docker: драйвер json-file без ротації, файл росте вічно.
  - Для нових і змігрованих вузлів — `null`.
- **`AppPerformance.peakMemoryMb: number`** — скільки памʼяті один екземпляр бере на піку.
  - Нові вузли: `256`.
  - Міграція: `Math.min(256, Math.round(resources.memoryMb / 2))`.
- **`AppPerformance.logMbPerDay: number`** — скільки логу пише один контейнер за добу.
  - Нові вузли й міграція: `20`.
- **`Host.diskGb: number`** — системний диск сервера.
  - Нові хости й міграція: `40`.
  - Для не-серверів (`managed-database`, `load-balancer`, `kubernetes-cluster`) поле є, але ні на що не впливає.
- **`DatabaseNode.backup: DatabaseBackup | null`**:
  ```ts
  interface DatabaseBackup {
    schedule: 'hourly' | 'daily';
    /** Where dumps land: a named volume dies with `docker compose down -v`, a host directory dies with the server. */
    destination: 'named-volume' | 'host-directory' | 'object-storage';
    retentionDays: number;
  }
  ```
  Нові вузли й міграція: `null`.
- **`KubernetesCluster.certManager: boolean`** — чи встановлено cert-manager разом із ClusterIssuer `letsencrypt`.
  - `defaultKubernetesCluster` ставить `false`, бо свіжий кластер його не має (як і ingress-контролера).
  - Міграція ставить `true`, щоб збережені проєкти поводилися як раніше.
  - Шаблони й місії, які будують кластер з Ingress `tls: 'auto'`, мають явно ставити `true`, якщо їхня історія не про cert-manager.

Також оновити:
- `schema.ts` (zod) і `defaults.ts`;
- фабрики в `graph/factories.ts` і білдери місій;
- імпорт compose (`importCompose.ts`): читати `logging.options.max-size/max-file` у `logging`, якщо є;
- тести схеми й міграції, зокрема посилання-поділитися зі старою версією, які мають відкриватися.

## B. Памʼять, диск і стан контейнера (рушій)

Новий модуль `src/engine/resources/`. Усе детерміноване й без часу.

### Памʼять (`memory.ts`)

Константи з поясненням у коментарі:
- `OS_RESERVED_MB = 300` (Ubuntu разом із dockerd).
- Використання БД за двигуном: postgres 200, mysql 400, redis 50, mongo 300.
- Використання проксі: caddy 40, nginx 20, traefik 60, cloudflared 30.

Обмеження cgroup є лише в app: `resources.memoryMb`, compose вже генерує `deploy.resources.limits.memory`. У БД і проксі обмеження немає.

1. **OOM за лімітом.** Якщо `peakMemoryMb > resources.memoryMb`, кожна репліка вбивається cgroup OOM: код виходу 137, `OOMKilled: true`. До хостової суми тоді йде `resources.memoryMb`, бо процес доростає до ліміту й гине.
2. **OOM на хості.** На сервері рахується `OS_RESERVED_MB` плюс сума використання всіх контейнерів (кожної репліки), без уже вбитих cgroup-OOM. Поки сума більша за `host.size.memoryMb`, ядро вбиває контейнер із найбільшим використанням. Нічия розвʼязується за імʼям контейнера. Вбиті так контейнери теж мають код 137 і `OOMKilled: true`: на cgroup v2 Docker бачить і такі вбивства. Відрізняє їх `dmesg`.
3. **Kubernetes.** Під з `peakMemoryMb > resources.memoryMb` має статус `OOMKilled`, а потім `CrashLoopBackOff`. Місткість нод на рівні вузлів кластера не моделюємо.

Swap на хмарних VM типово немає. Про це — в одному реченні пояснення пастки.

### Диск (`disk.ts`)

Модель — знімок через `UPTIME_DAYS = 90` після старту, з поясненням у коментарі. З чого складається зайняте місце:
- система — `5` ГБ;
- образи — на кожен різний сервіс на хості: app 0.4, postgres 0.45, mysql 0.6, redis 0.05, mongo 0.7, caddy 0.05, nginx 0.07, traefik 0.15, cloudflared 0.06;
- дані БД: `volume.sizeGb`, а без тому — `1` ГБ у шарі контейнера;
- логи app: з `logging` це `maxSizeMb × maxFiles` на репліку, без нього — `logMbPerDay × UPTIME_DAYS` на репліку;
- логи БД і проксі: сталі `5` МБ на добу без ротації;
- локальні бекапи (`named-volume`, `host-directory`): `volume.sizeGb × 0.2` за дамп, помножене на кількість дампів (`retentionDays`, або `retentionDays × 24` для `hourly`).

`hostDisk(graph, host)` повертає `{ sizeGb, usedGb, breakdown: { label, gb, category: 'system'|'images'|'volumes'|'logs'|'backups' }[] }`.
- Диск **повний**, коли `usedGb >= sizeGb`. Тоді `usedGb` у виводі обрізається до `sizeGb`.
- **Майже повний** — від 85%.

### Стан контейнера (`state.ts`)

```ts
type ContainerState =
  | { status: 'running' }
  | { status: 'restarting'; exitCode: number; reason: 'oom-limit' | 'oom-host' | 'disk-full';
      title: string; detail: string; fix: string; docsUrl: string; logLine: string };
```

`containerState(graph, node)` кешується через `WeakMap<InfraGraph, …>`.
- **Повний диск** валить лише бази на цьому сервері, кодом `1`. `logLine` — справжній рядок двигуна:
  - postgres: `PANIC:  could not write to file "pg_wal/xlogtemp.<pid>": No space left on device`;
  - для mysql, redis і mongo — справжні формати їхніх помилок ENOSPC.
- **Застосунки** на повному диску працюють далі.

Документація для посилань:
- OOM: https://docs.docker.com/engine/containers/resource_constraints/
- ротація логів: https://docs.docker.com/engine/logging/drivers/json-file/
- Kubernetes: https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/

### Де це використовується

- **Trace.** На початку `container()` в `upstream.ts` (і в місці входу до пода для кластера): якщо стан не `running`, це `block` з layer `container`.
  - Заголовок, наприклад: `api keeps restarting: OOMKilled (exit code 137)` або `postgres keeps restarting: No space left on device`.
  - Symptom `refused`.
- **Аудит.** Три правила:
  - `container-oom` (error): одне на сервіс, із причиною ліміту або хоста;
  - `disk-full` (error, від 100%) і `disk-almost-full` (warning, від 85%): пояснення з найбільшою статтею `breakdown`; для логів — порада про `logging`;
  - `logs-unbounded` **не додавати**, щоб не шуміти на кожному проєкті.
- **Симуляція.** Екземпляр не в стані `running` від старту вважається впалим. Подивитися, як там позначено впалі екземпляри після chaos, і використати той самий механізм.
- **Генератори.**
  - compose: для app з `logging` додати
    ```yaml
    logging:
      driver: json-file
      options:
        max-size: "<N>m"
        max-file: "<M>"
    ```
    Без `logging` нічого не додавати: снапшоти без змін.
  - Kubernetes: ротацією займається kubelet, поле ігнорується.
- **UI (Inspector).**
  - Для app: `Peak memory (MB)` і `Logs per day (MB)` поруч із performance. Поле `Log rotation` з перемикачем і полями `max-size`/`max-file`.
  - Для сервера: `Disk (GB)` і невелика смужка використання диска з `breakdown`.
  - Статус `restarting` видно на картці сервісу так само, як інші проблеми: червона мітка `OOMKilled` або `ENOSPC`.

## C. Термінал

Усе рахується з частини B, і числа мають збігатися між командами.

- **`docker ps`**: контейнер у `restarting` має STATUS `Restarting (137) 8 seconds ago` (або `(1)` для диска). `docker ps -a` приймається.
- **`docker stats --no-stream`** (без `--no-stream` — `# note:`, що тут лише знімок):
  - колонки `CONTAINER ID  NAME  CPU %  MEM USAGE / LIMIT  MEM %  NET I/O  BLOCK I/O  PIDS`;
  - ліміт без cgroup — це памʼять хоста;
  - контейнер у restarting показує `0B / 0B` і `--`;
  - CPU і мережа — детерміновані малі числа через `hash`.
- **`docker inspect <name>`**:
  - JSON з `State` (`Status`, `Running`, `Restarting`, `OOMKilled`, `ExitCode`), `HostConfig.Memory` у байтах (0 без ліміту), `HostConfig.LogConfig` (`{"Type":"json-file","Config":{}}` або з `max-size`/`max-file`), `LogPath`, `Mounts`;
  - `--format` підтримує шляхи `{{.State.OOMKilled}}`, `{{.State.ExitCode}}`, `{{.HostConfig.Memory}}`, `{{.LogPath}}`, `{{json .State}}`, `{{json .HostConfig.LogConfig}}`; загальний розбір шляху по обʼєкту, не список випадків.
- **`free -m`**: `Mem:` з `total/used/free/shared/buff/cache/available` за моделлю і `Swap: 0 0 0`.
- **`dmesg`** (також `dmesg -T` і `sudo dmesg`): лише рядки OOM ядра у справжньому форматі.
  - cgroup: `Memory cgroup out of memory: Killed process <pid> (<process>) total-vm:<kB>kB, anon-rss:<kB>kB, file-rss:0kB, shmem-rss:0kB, UID:0 pgtables:<kB>kB oom_score_adj:0`;
  - хост: `Out of memory: Killed process …`;
  - без OOM — порожньо.
- **`df -h`**: `Filesystem  Size  Used Avail Use% Mounted on` з `/dev/sda1 … /` за `hostDisk` і кількома типовими рядками `tmpfs`.
- **`docker system df`**: `TYPE  TOTAL  ACTIVE  SIZE  RECLAIMABLE` для Images, Containers, Local Volumes і Build Cache.
  - Логи json-file сюди **не** входять, як і в справжньому Docker.
  - Після таблиці — `# note:`: логи контейнерів лежать у `/var/lib/docker/containers/<id>/<id>-json.log` і в `docker system df` не враховуються; дивитися через `du`.
- **`du -sh <шлях>`** (кілька шляхів і `*`):
  - `/var/lib/docker/containers/*` — по рядку на контейнер з розміром його логу;
  - `/var/lib/docker/*` — `containers`, `image`, `overlay2`, `volumes`;
  - `/var/backups/*` — бекапи `host-directory`;
  - інші шляхи — `du: cannot access '<path>': No such file or directory`.
- **`docker volume ls`**: `DRIVER  VOLUME NAME`, імена як у згенерованому compose, разом із томом бекапу.
- **`docker logs`** для restarting-контейнера: рядки старту, потім `logLine` (для OOM у логах самого процесу нічого, лише обрив) і знову старт — 2–3 цикли.
- **`kubectl get pods`**: OOM-под має `STATUS` `CrashLoopBackOff` і `RESTARTS` більше нуля. `kubectl describe pod`, якщо команда вже є: `Last State: Terminated, Reason: OOMKilled, Exit Code: 137`. Якщо її немає — додати мінімальну.
- Оновити `HELP`.
- Тести на кожну команду, включно зі збігом чисел між `df -h`, `du` і `docker stats`/`free`.

## D. Бекапи бази (рушій, генератори, UI)

`src/engine/resources/backup.ts`, функція `backupDrill(graph, db): BackupDrill`:
- рядки сценаріїв:
  - `docker compose down -v`: переживає `host-directory` і `object-storage`;
  - сервер втрачено: переживає лише `object-storage`;
  - `DROP TABLE` помилково: переживає будь-який бекап;
- `maxDataLossHours`: 1 для hourly, 24 для daily, `null` без бекапу;
- кожен рядок має пояснення й docs:
  - https://docs.docker.com/reference/cli/docker/compose/down/
  - https://www.postgresql.org/docs/current/backup-dump.html

Генератори (лише postgres; для інших двигунів — рядок у README, що сайдкар не генерується, і команда дампу двигуна):
- **`named-volume`**: сервіс `<db>-backup` з `prodrigestivill/postgres-backup-local:<major>`, `SCHEDULE` (`@hourly`/`@daily`), `BACKUP_KEEP_DAYS`, `POSTGRES_HOST/DB/USER/PASSWORD` з тих самих змінних, що й у БД, та іменованим томом `<db>-backups:/backups`;
- **`host-directory`**: той самий образ із bind mount `/var/backups/<env>-<db>:/backups`;
- **`object-storage`**: `eeshugerman/postgres-backup-s3:<major>` з `SCHEDULE`, `BACKUP_KEEP_DAYS`, `S3_REGION`, `S3_BUCKET`, `S3_PREFIX`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (секрети через `.env`, у `.env.example` порожні) і `POSTGRES_*`.
- Імена змінних обох образів **звірити з їхніми README на GitHub** перед написанням.
- README групи: розділ `Backups` з командою відновлення (`gunzip -c … | docker compose exec -T <db> psql -U … -d …`) і порадою регулярно пробувати відновлення.
- Kubernetes: рядок у README, що бекапи не генеруються (CronJob).
- Нові снапшоти генераторів, а `scripts/check-configs.sh` має проходити.

Аудит `database-no-backup` (warning): БД з томом у середовищі tier `production` без `backup` або з бекапом, який не переживає втрату сервера. Fix — `object-storage`.

UI: у Inspector бази (postgres) розділ `Backups`:
- перемикач, schedule, destination, retention;
- таблиця `backupDrill`: сценарій, ✓ або ✗, пояснення;
- рядок `You can lose up to N hours of data`.

## E. Місії 18–20

Білдери в `builders.ts`, тести як в інших місій: стартовий стан провальний, розвʼязок проходить, `keep`-цілі стоять. Регулярні підказки — від натяку до майже відповіді, з командами терміналу.

### 18 «Out of memory» (`out-of-memory`)

Старт:
- DigitalOcean `s-1vcpu-1gb` (1024 МБ);
- caddy → api (Node, `resources.memoryMb: 256`, `peakMemoryMb: 600`) → postgres; домен і DNS налаштовані.

Що бачить користувач: `api` у `Restarting (137)`, сайт віддає помилку, `docker inspect api --format '{{.State.OOMKilled}}'` → `true`.

Друга хвиля: якщо підняти ліміт до ≥600, на хості стає 300+600+200+40 > 1024, і ядро вбиває api вже як хостовий OOM (`dmesg` показує `Out of memory: Killed process`). Отже, потрібен ще й більший сервер (2 ГБ).

Цілі:
- сайт відповідає (trace з інтернету);
- api працює (`containerState` running);
- postgres працює;
- keep: api досі потребує ≥600 МБ (`peakMemoryMb >= 600`, replicas ≥ 1), бо хибу не можна «вирішити», зменшивши потребу;
- keep: api досягає postgres.

Уроки: ліміт контейнера проти памʼяті хоста, swap на хмарних VM, `docker stats`.

### 19 «Disk full» (`disk-full`)

Старт:
- Hetzner `diskGb: 40`;
- caddy → api (`logMbPerDay: 400`, без `logging`) → postgres з томом `sizeGb: 2`.

За 90 днів логи api займають 36 ГБ, диск повний, postgres падає з ENOSPC, а api не досягає бази. Пастка: `docker system df` показує мало, правду видно лише в `du -sh /var/lib/docker/containers/*`.

Цілі:
- використання диска менше 85%;
- postgres працює;
- api досягає postgres;
- логи api обмежені (`logging !== null`), бо більший диск лише відкладає проблему;
- keep: том postgres на місці, `sizeGb >= 2`: не звільняти місце видаленням даних.

Уроки: ротація json-file, `daemon.json` `log-opts` для всіх контейнерів, `du` проти `docker system df`.

### 20 «Backups that survive» (`backups-that-survive`)

Історія: хтось прибирав сервер командою `docker compose down -v`, і замовлення за три тижні зникли, бо бекапи лежали в іменованому томі, який `-v` видалив разом із базою.

Старт:
- Hetzner `diskGb: 40`, postgres `volume.sizeGb: 5`;
- `backup: { schedule: 'daily', destination: 'named-volume', retentionDays: 7 }`.

Цілі:
- бекап переживає `docker compose down -v`;
- бекап переживає втрату сервера;
- втрачається не більше години даних (hourly);
- диск менше 85% (пастка: hourly у `host-directory` з retention 7 займає 168 × 1 ГБ);
- keep: api досягає postgres;
- keep: сайт відповідає.

Уроки: правило 3-2-1, бекап без перевіреного відновлення — не бекап, `pg_dump`.

### Регресія

Регресійні сценарії браузера в скретчпаді — `m18.mjs`, `m19.mjs`, `m20.mjs`. Їх пише головна сесія, не виконавець.

## F. cert-manager для Ingress

- **Trace** (там, де Ingress показує сертифікат), для `tls: 'auto'`:
  - **`certManager: false`**: сертифіката немає, контролер віддає типовий самопідписаний:
    - ingress-nginx: `Kubernetes Ingress Controller Fake Certificate`;
    - traefik: `TRAEFIK DEFAULT CERT`.

    Symptom — `curl: (60) SSL certificate problem: self-signed certificate`. Fix: встановити cert-manager і створити ClusterIssuer `letsencrypt`. Docs: https://cert-manager.io/docs/installation/ і https://cert-manager.io/docs/configuration/acme/http01/.
  - **`certManager: true`**: ACME HTTP-01 через Ingress. `acmeProblem` підтримує engine `ingress`: перевірка `http://<host>/.well-known/acme-challenge/…` з purpose `acme`, а коротке замикання — на Ingress-проксі. Помилка у форматі cert-manager: `Waiting for HTTP-01 challenge propagation: failed to perform self check GET request 'http://<host>/.well-known/acme-challenge/<token>': Get "…": dial tcp <ip>:80: i/o timeout` (або `connect: connection refused`, або `dial tcp: lookup <host> on 10.43.0.10:53: no such host`). Коментарем одне речення: справжня self-check іде зсередини кластера, тут наближення через публічний шлях.
- **Аудит:**
  - `k8s-no-cert-manager` (error): Ingress з `tls: 'auto'` на кластері без cert-manager;
  - `acme-cannot-validate` поширюється на Ingress.
- **kubectl:**
  - `kubectl get clusterissuer` — `NAME READY AGE`, а без cert-manager справжнє `error: the server doesn't have a resource type "clusterissuer"`;
  - `kubectl get certificate(s) -n <env>` — `NAME READY SECRET AGE`, READY True або False;
  - `kubectl describe certificate <name> -n <env>` — Status, Conditions і Events з причиною;
  - `kubectl get challenges -n <env>` — `NAME STATE DOMAIN AGE`, `pending` при проблемі;
  - імʼя Certificate — `<proxy>-tls`, як і секрет, що вже генерується.
- **Генератор Kubernetes**, коли `certManager` і є Ingress з `auto`:
  - файл `k8s/cluster/cluster-issuer.yaml`, ClusterIssuer `letsencrypt`:
    - сервер `https://acme-v02.api.letsencrypt.org/directory`;
    - `privateKeySecretRef`;
    - solver `http01.ingress.ingressClassName` (`nginx` для ingress-nginx, `traefik` для traefik);
    - `email: admin@<домен першої зони>` з рядком у README, що його треба замінити;
  - README: крок встановлення cert-manager (`kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/<версія>/cert-manager.yaml`; актуальну версію **звірити** з GitHub releases) і `kubectl apply -f k8s/cluster/`.
  - Без `certManager` наявна примітка каже, що cert-manager на кластері не встановлено.
  - `scripts/check-configs.sh` має проходити: kubeconform без схеми CRD пропускає такі ресурси лише з відповідним прапорцем, і якщо його ще немає, додати.
- **UI**: перемикач `cert-manager` у налаштуваннях кластера з поясненням одним реченням.
- Тести trace, аудиту, kubectl і генератора.

## G. Мобільна версія

Брейкпоінт `< 768px` (Tailwind `md`). На ширині від 768 нічого не змінюється.
- **Верхня панель**: назва проєкту, а все інше — в меню-гамбургері.
- **Полотно** займає весь екран, pan і pinch-zoom працюють.
- **Inspector**: нижній аркуш на всю ширину, до 85vh, з кнопкою закриття і прокруткою всередині.
- **Нижня панель** (Trace, Audit, Terminal, Changes, Cost, …): нижній таб-бар із 3–4 кнопками й `More`, а панель відкривається на весь екран з кнопкою назад.
- **Панель місії**: картка на всю ширину, згортається.
- **Діалоги**: вміщаються в `100vw` з відступами й прокручуються всередині.
- Немає горизонтальної прокрутки сторінки на 360px. Цілі дотику — від 40px. Поле терміналу має шрифт ≥16px, щоб iOS не збільшував сторінку.
- Демо (`#demo`) працює і на телефоні.

Перевірка: Playwright на 390×844 і 360×740 — знімки головного екрана, Inspector, Trace, Terminal, місії та діалогу. Плюс знімок 1440×900, щоб переконатися, що десктоп не змінився.

## H. Розбір після місії

**Рушій** — `src/engine/missions/debrief.ts`.

- **`graphChanges(before, after): ChangeLine[]`**, де `ChangeLine { subject: string; field: string; before: string | null; after: string | null }`.
  - Сутності звіряються за id: сервіси, хости, мережі, DNS-записи, правила фаєрволу, маршрути, політики.
  - Окремо фіксуються додані й видалені.
  - Назви полів людські: `listen 3000 address`, `cloud firewall: allow 80/tcp from 0.0.0.0/0`, `memory limit`, `log rotation`, `backup destination`.
  - Значення секретних змінних — `••••`.
  - Порядок стабільний.
  - Розумний загальний механізм для вкладених полів, без ручного переліку кожного поля.
- **`buildDebrief(input): Debrief`**, вхід `{ mission, startGraph, endGraph, journal, diagnosisScore }`, вихід:
  - назва, тривалість, кількість підказок;
  - «що було зламано» — цілі, провальні на `startGraph`, разом із їхнім `detail`;
  - зміни з `graphChanges`;
  - докази: та сама команда терміналу чи trace спершу впала, а згодом пройшла — пара «до» і «після» з першим рядком виводу;
  - короткий таймлайн із журналу;
  - уроки місії;
  - для аварій (`mission.incident`) — їхні root causes.
- **`debriefMarkdown(debrief): string`**.
- Тести на все це.

**Журнал** зберігається для проєкту місії, так само як підказки: persistence, переживає перезавантаження. Записи `{ at, kind: 'command'|'trace'|'hint'|'goal'|'simulation', text, ok, firstLine? }`, максимум 300.
- Пишуть туди:
  - запуск команди терміналу (з іменем сервера чи laptop);
  - запуск trace (запит і результат);
  - відкриття підказки;
  - зміна стану цілі (зроблено чи знову зламано);
  - старт симуляції.
- Стартовий граф місії зберігається один раз, на старті місії, поруч із журналом. Наявний `changesBase` не замінювати.
- Для місій, розпочатих до цієї зміни (стартового графа немає), розбір показується без розділів змін і «зламано на старті».

**UI:**
- коли місія завершена, у MissionPanel є кнопка `Debrief`; в аварій вона стоїть поруч із post-mortem;
- діалог (lazy) з розділами:
  - `What was broken`;
  - `What you changed`;
  - `How you found it` (пари команд);
  - `Timeline`;
  - `Lessons`;
- кнопки `Copy as Markdown` і `Download debrief.md`;
- на мобільному діалог на весь екран.

## Перевірка (головна сесія)

- `npx tsc -b`, eslint, усі тести, `vite build`.
- `scripts/check-configs.sh`.
- Регресія браузера: усі місії 1–20, мобільні знімки, розбір після місії.
- Ревʼю кожної частини Opus-ом, потім деслоп доданих коментарів.
