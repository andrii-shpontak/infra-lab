# Контракт M9 — Kubernetes, місії 14–15

Джерело правди для M9. Типи додаються в `src/engine/model/types.ts`
(`schemaVersion: 6`) перед стартом виконавця (блоки `ts` нижче — дослівно).
Будується на M8 (`Host.kind`).

Ідея етапу: не окремий світ, а **той самий проєкт на іншій платформі**.
Сервіси (app/database/proxy) лишаються тими самими вузлами Service view;
змінюється місце, де вони працюють: замість сервера з Docker — кластер.
Користувач бачить, на що перетворився кожен шматок compose: контейнер →
Pod у Deployment, Docker-мережа → Service + kube-dns, `ports:` →
`Service type`, Caddy → Ingress, `.env` → ConfigMap + Secret, `replicas` →
`spec.replicas`, автоскейл → HPA, «окремий compose-проєкт» → namespace.

Чесність (кожен пункт — тест):
- kube-dns резолвить `api` у межах namespace і `api.<ns>.svc.cluster.local`
  з будь-якого namespace — на відміну від Docker DNS, ізоляції між
  namespace за замовчуванням **немає**; її дає лише NetworkPolicy.
- NetworkPolicy працює, тільки якщо CNI її підтримує (`cluster.cni`:
  `calico`/`cilium` — так, `flannel` — ні: політика мовчки ігнорується).
- Pod без Service не має стабільної адреси; Service `ClusterIP` досяжний лише
  всередині кластера; `NodePort` — на кожному вузлі в діапазоні 30000–32767
  (і хмарний фаєрвол вузлів має його пустити); `LoadBalancer` — зовнішня IP
  хмарного балансувальника.
- Ingress потребує Ingress controller (сам — Service `LoadBalancer`), без
  нього Ingress-ресурс нічого не робить.
- readinessProbe (з `healthcheck`) — Pod не отримує трафік, доки не готовий;
  liveness — перезапуск.
- HPA потребує `resources.requests.cpu` і metrics-server.
- Стан бази в Pod без PersistentVolumeClaim зникає з Pod.

---

## Модель v6

```ts
export type KubernetesCni = 'calico' | 'cilium' | 'flannel';
export interface KubernetesNodePool {
  id: string;
  name: string;
  count: number;
  size: Resources;
}
Host += {
  /** kind === 'kubernetes-cluster' only. */
  kubernetes: { distribution: 'eks' | 'gke' | 'aks' | 'k3s' | 'doks'; version: string;
                cni: KubernetesCni; nodePools: KubernetesNodePool[];
                ingressController: 'ingress-nginx' | 'traefik' | null;
                metricsServer: boolean } | null;
}
HostKind += 'kubernetes-cluster'

export type KubernetesServiceType = 'ClusterIP' | 'NodePort' | 'LoadBalancer';
/** On a cluster, `Placement.publish` and `dockerNetworkIds` are empty; this replaces them. */
Placement += { kubernetes: { serviceType: KubernetesServiceType; nodePort: number | null } | null }

export interface NetworkPolicyRule {
  id: string;
  /** Service names in the same environment (namespace); empty list = from any pod in the namespace. */
  fromServices: NodeName[];
  /** Allow from the ingress controller. */
  fromIngress: boolean;
  ports: number[];
}
export interface NetworkPolicy {
  id: string;
  environmentId: EnvironmentId;
  /** Target service; `null` selects every pod in the namespace (default deny). */
  serviceName: NodeName | null;
  ingress: NetworkPolicyRule[];
}
InfraGraph += { networkPolicies: NetworkPolicy[] }
```

Namespace = імʼя середовища. Проксі-вузол на кластері з engine
`ingress-nginx`/`traefik` (нове значення в `ProxyEngine`: `'ingress'`) — це
Ingress-ресурс (його маршрути = rules), він працює лише якщо в кластері є
`ingressController`.

---

## Частина A — рушій

### A1. Trace у кластері
- З інтернету: на IP `LoadBalancer`-сервісу (нова поле `Host.publicIp` для
  кластера = IP балансувальника ingress controller; для кожного
  `LoadBalancer`-сервісу — детермінована IP з пулу, видно в інспекторі) →
  `cloud-firewall` (якщо є) → шар `k8s-service` → `network-policy` → `container`
  (Pod: listen, readiness). NodePort: на IP вузла (`nodePools` дають вузли з
  IP) → той самий шлях. Ingress: DNS → IP ingress controller → `ingress`
  (rules, як у проксі; немає controller → fail з поясненням) → Service →
  policy → Pod.
- Між сервісами в кластері: імʼя `api` → kube-dns (у namespace),
  `api.staging.svc.cluster.local` → інший namespace (pass із поясненням, що
  це не ізоляція); policy цілі: є policy, що вибирає ціль, і жодне правило не
  дозволяє джерело → fail `timeout` (pod відкидає), з fix; CNI `flannel` →
  warn «policy ignored».
- Сервіс на кластері → сервіс поза кластером (наприклад, RDS) — звичайний
  шлях з вузла кластера (приватна IP у VPC).
- Нові `HopLayer`: `k8s-service`, `network-policy`, `ingress` (розширити
  `reachability/types.ts` — дозволено).

### A2. Генератор — `k8s/`
```
k8s/base/<service>/deployment.yaml   (StatefulSet + PVC для бази з volume)
k8s/base/<service>/service.yaml
k8s/base/<service>/configmap.yaml, secret.yaml (stringData з ${...}-плейсхолдерами; значення — в overlay .env)
k8s/base/ingress.yaml, hpa-<service>.yaml, networkpolicy-*.yaml
k8s/base/kustomization.yaml
k8s/overlays/<env>/kustomization.yaml (namespace, replicas/images patches, secretGenerator з .env)
k8s/overlays/<env>/.env
k8s/README.md   (compose → k8s таблиця з поясненнями, kubectl apply -k, як перевірити: kubectl get pods, port-forward, describe)
```
- Readiness/liveness з `healthcheck`, `resources.requests/limits` з
  `resources`, `replicas`, HPA з `autoscaling` (`autoscaling/v2`), PVC з
  `volume`. Спани для Config view.
- Валідація справжнім інструментом: `docker run --rm -v ...
  registry.k8s.io/kubectl:v1.32.0 kustomize /k8s/overlays/production` (або
  `bitnami/kubectl`) і `kubeconform` (`ghcr.io/yannh/kubeconform`) для
  схем — обидва мають пройти.

### A3. Аудит
- `k8s-no-network-policy` (tip): namespace без default-deny policy.
- `k8s-policy-ignored` (warning): є NetworkPolicy, а CNI `flannel`.
- `k8s-hpa-no-requests`/`k8s-hpa-no-metrics` (warning): HPA без
  `resources` cpu або кластер без metrics-server.
- `k8s-ingress-no-controller` (error): Ingress без controller.
- `k8s-db-no-pvc` (warning): база в кластері без volume.
- `k8s-single-replica-prod` (tip): production Deployment з 1 реплікою.

### A4. Симуляція
Кластер = вузли з `nodePools`; Pod-и розподіляються по вузлах (spread);
`kill-host` для кластера → новий chaos `kill-node` (додати `SimCommand`
варіант `{ kind: 'kill-node'; hostId; nodeIndex }` — дозволено): Pod-и
перестворюються на інших вузлах за ~30 с, якщо є місце (CPU); HPA працює
насправді (без примітки «compose doesn't autoscale», але з умовою
metrics-server і requests).

### A5. Місії
14. **kubernetes — Move to Kubernetes.** Старт: compose-проєкт (caddy, api
    з healthcheck, postgres з volume) на сервері + порожній кластер `k3s`
    (`ingressController: null`, metrics-server вимкнено, cni calico).
    Цілі: api і postgres розміщені в кластері; `https://app.example.com`
    доходить до api через Ingress; postgres не має Service `LoadBalancer` /
    NodePort; HPA для api активний (autoscaling + requests + metrics-server).
    Keep: немає старого сервера в шляху — запис `app` вказує на кластер.
15. **network-policy — Default deny.** Кластер з namespace production:
    ingress, web, api, postgres, worker. Цілі: default-deny policy в
    production; api → postgres працює; worker → postgres працює; web →
    postgres **заблоковано**; ingress → web і ingress → api працюють; CNI
    підтримує policy (старт — flannel, треба змінити на calico/cilium).

---

## Частина B — UI
- Додати `Kubernetes cluster` (EKS/GKE/AKS/k3s/DOKS) у ліву панель;
  інспектор кластера: версія, CNI (з поясненням), node pools (count, size),
  ingress controller, metrics-server.
- Topology: кластер — група з підгрупами-вузлами, Pod-и — маленькі картки
  в них (репліки розкладені по вузлах), Service type — чип на сервісі;
  NetworkPolicy — лінії «allow» між сервісами в окремому режимі
  `Show policies`.
- Deploy tab сервісу на кластері: замість ports/Docker networks —
  `Service type`, `NodePort`; HPA показує стан з autoscaling.
- Редактор NetworkPolicy (у інспекторі середовища або окрема панель):
  default deny, правила «from service → ports».
- Config view: тека `k8s/` з тими самими підсвітками; README з таблицею
  compose → k8s.
- Simulate: `Kill node`.
- Довідка: `k8sPod`, `k8sService`, `k8sIngress`, `k8sNetworkPolicy`,
  `k8sHpa`, `k8sNamespaces`, `k8sProbes`, `composeToK8s`.

## Готово, коли
- lint, typecheck, тести, build — зелені; маніфести проходять kustomize і
  kubeconform.
- У браузері пройдено місії 14–15; trace показує kube-dns між namespace,
  блок NetworkPolicy, ignored policy на flannel; симуляція — перестворення
  Pod-ів після `kill-node`.
