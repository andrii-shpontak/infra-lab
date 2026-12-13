export type HelpTopic =
  | 'listenAddress'
  | 'port'
  | 'replicas'
  | 'healthcheck'
  | 'volume'
  | 'secretVariable'
  | 'variableReferences'
  | 'proxyRoute'
  | 'publicIp'
  | 'cloudFirewall'
  | 'hostFirewall'
  | 'dockerNetwork'
  | 'privateNetwork'
  | 'portPublish'
  | 'dnsRecord'
  | 'dnsProxied'
  | 'dnsTtl'
  | 'trace'
  | 'reachabilityMatrix'
  | 'dockerUfw'
  | 'cloudflareProxy'
  | 'dockerDns'
  | 'environments'
  | 'promote'
  | 'environmentIsolation'
  | 'configView'
  | 'composeImport'
  | 'proxyImport'
  | 'missions'
  | 'loadBalancing'
  | 'healthChecks'
  | 'connectionPool'
  | 'deployStrategies'
  | 'migrations'
  | 'autoscaling'
  | 'simulation'
  | 'cloudflareSsl'
  | 'cloudflareWaf'
  | 'cloudflareCache'
  | 'cloudflareTunnel'
  | 'awsVpc'
  | 'awsSubnets'
  | 'awsNat'
  | 'awsSecurityGroups'
  | 'awsAlb'
  | 'awsRds'
  | 'k8sPod'
  | 'k8sService'
  | 'k8sIngress'
  | 'k8sNetworkPolicy'
  | 'k8sHpa'
  | 'k8sNamespaces'
  | 'k8sProbes'
  | 'composeToK8s';

export interface HelpEntry {
  title: string;
  body: string;
  docsUrl?: string;
}

export const HELP: Record<HelpTopic, HelpEntry> = {
  listenAddress: {
    title: 'Listen address',
    body: '0.0.0.0 accepts connections on every network interface of the container, so other services can reach it. 127.0.0.1 only accepts connections from inside the same container: the process runs, but every other service gets "connection refused". Use :: for IPv6 (Railway private networking is IPv6).',
    docsUrl: 'https://docs.docker.com/engine/network/',
  },
  port: {
    title: 'Port',
    body: 'The port the process listens on inside the container. Other services reach it as <service-name>:<port> over the private network, so this must match the port your app actually binds.',
    docsUrl: 'https://docs.railway.com/guides/public-networking',
  },
  replicas: {
    title: 'Replicas',
    body: 'How many identical copies of the service run. Traffic is spread across them, so they must not keep state in memory or on local disk: a request can land on any copy.',
    docsUrl: 'https://docs.railway.com/reference/scaling',
  },
  healthcheck: {
    title: 'Healthcheck',
    body: 'A path that is requested to find out whether an instance is ready. On its own a Docker healthcheck only labels the container: it does not remove it from Docker DNS or from a proxy. Traffic is held back when something acts on it: a proxy with active health checks (Caddy health_uri), Traefik (its Docker provider skips unhealthy containers) or a cluster (Kubernetes readiness probe). A rollout tool such as docker rollout or Swarm also waits for the new container to be healthy before it stops the old one. The service must listen on the right address and port for the check to succeed.',
    docsUrl: 'https://docs.railway.com/reference/healthchecks',
  },
  volume: {
    title: 'Volume',
    body: 'Persistent disk mounted into the container. Without a volume, data lives in the container filesystem and is lost on every redeploy or restart, which for a database means losing the database.',
    docsUrl: 'https://docs.docker.com/engine/storage/volumes/',
  },
  secretVariable: {
    title: 'Secret variable',
    body: 'Marks the value as sensitive so it is masked in the UI. Anything that references a secret becomes secret too, because it would otherwise leak the value through the reference.',
    docsUrl: 'https://docs.railway.com/guides/variables',
  },
  variableReferences: {
    title: 'Variable references',
    body: '${{KEY}} reads a variable of this service, ${{service.KEY}} reads one from another service. The reference is resolved at deploy time, so renaming a service rewrites it everywhere. A reference to a missing service or variable stays as plain text and breaks at runtime.',
    docsUrl: 'https://docs.railway.com/guides/variables#reference-variables',
  },
  proxyRoute: {
    title: 'Proxy route',
    body: 'A rule that sends requests matching a host and path prefix to a target service and port. Routes are checked by path prefix: put the more specific prefix (/api) next to the catch-all (/), and make sure the target port is one the target really listens on.',
    docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy',
  },
  publicIp: {
    title: 'Public IP',
    body: 'The address the internet uses to reach this server. DNS records store this address as a plain number, not a link to the server, so if the IP changes (a new instance, a released Elastic IP) every record that used it keeps pointing at the old one. A server without a public IP, like one behind home NAT, cannot be reached from outside directly.',
    docsUrl: 'https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-instance-addressing.html',
  },
  cloudFirewall: {
    title: 'Cloud firewall',
    body: 'A filter the provider applies before traffic reaches the machine: a Security Group on AWS, a Cloud Firewall on Hetzner and DigitalOcean. Once it is on, inbound traffic is denied unless a rule allows it. AWS always has one (the launch wizard opens SSH to 0.0.0.0/0); on Hetzner and DigitalOcean it is off until you create and attach one, which means every port is open.',
    docsUrl: 'https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html',
  },
  hostFirewall: {
    title: 'Host firewall (ufw)',
    body: 'The firewall running on the machine itself. On a stock Ubuntu image ufw is installed but inactive. Beware: ports published by Docker are wired into iptables ahead of ufw, so a published port can be reachable even when ufw has no rule for it. Run a trace to see which layer actually lets a request through.',
    docsUrl: 'https://docs.docker.com/engine/network/packet-filtering-firewalls/',
  },
  dockerNetwork: {
    title: 'Docker network',
    body: "Containers resolve each other by service name only when they share a Docker network, and only on the same server: Docker DNS does not cross machines. To reach a service on another server you need that server's address over a private network or the internet.",
    docsUrl: 'https://docs.docker.com/engine/network/drivers/bridge/',
  },
  privateNetwork: {
    title: 'Private network',
    body: "A VPC is the provider's own private network and only accepts that provider's machines. WireGuard is an overlay you run yourself, so it can join servers at different providers or at home. Both give each server an extra private IP that never touches the public internet.",
    docsUrl: 'https://www.wireguard.com/quickstart/',
  },
  portPublish: {
    title: 'Port publishing',
    body: 'Like docker run -p host:container. Published on 0.0.0.0 the port is open on every interface of the server, including the public one. Published on 127.0.0.1 only processes on the server itself can use it, which is what you want behind a reverse proxy on the same machine. Two containers cannot publish the same host port.',
    docsUrl: 'https://docs.docker.com/engine/network/port-publishing/',
  },
  dnsRecord: {
    title: 'DNS record',
    body: 'An A record maps a name to an IPv4 address; a CNAME makes one name an alias of another. A CNAME cannot share its name with any other record, and cannot sit at the zone apex (@) on most providers, Cloudflare being the exception thanks to CNAME flattening. The name is relative to the zone: api in example.com is api.example.com.',
    docsUrl: 'https://developers.cloudflare.com/dns/manage-dns-records/reference/dns-record-types/',
  },
  dnsProxied: {
    title: 'Proxied (Cloudflare)',
    body: "When proxied, DNS answers with Cloudflare addresses instead of your server's IP and traffic goes through Cloudflare first. That hides the origin IP and adds caching and protection, but only HTTP(S) and a limited set of ports pass through.",
    docsUrl: 'https://developers.cloudflare.com/dns/proxy-status/',
  },
  dnsTtl: {
    title: 'TTL',
    body: 'How many seconds resolvers may cache the answer. A long TTL means a changed record takes that long to reach everyone, so lower it before a migration. Cloudflare uses 1 to mean Auto.',
    docsUrl: 'https://developers.cloudflare.com/dns/manage-dns-records/reference/ttl/',
  },
  trace: {
    title: 'Trace',
    body: 'Follows a request hop by hop the way a real packet travels: DNS, CDN, cloud firewall, host firewall, Docker publishing, proxy, container. The first hop that fails is where the client gives up, and "What the client sees" shows the error you would get: a timeout means something dropped the packet, "connection refused" means nothing listens, a reset means the container accepted and then closed.',
    docsUrl: 'https://docs.docker.com/engine/network/packet-filtering-firewalls/',
  },
  reachabilityMatrix: {
    title: 'Reachability matrix',
    body: 'Every row is a place a request can come from and every column is a port a deployed service listens on. The chip shows the strongest way in: public (open to the internet), proxy (only through a reverse proxy), private (over a private network) or docker (by service name on a shared Docker network). Click a cell to trace it.',
    docsUrl: 'https://docs.docker.com/engine/network/',
  },
  dockerUfw: {
    title: 'Docker and ufw',
    body: 'Docker writes its own iptables rules for published ports and they run before ufw, so a port published on 0.0.0.0 is open to the world even when ufw has no rule for it. The real options: publish on 127.0.0.1 or a private IP (then put a proxy in front), filter in the DOCKER-USER iptables chain, which Docker evaluates first and never overwrites (the ufw-docker tool maintains rules there for you), or close the port in the cloud firewall. A cloud firewall sits outside the server, so Docker cannot bypass it.',
    docsUrl: 'https://docs.docker.com/engine/network/packet-filtering-firewalls/',
  },
  cloudflareProxy: {
    title: 'Cloudflare proxy',
    body: 'A proxied (orange cloud) record sends traffic through Cloudflare first, which then connects to your origin. Only HTTP(S) on a fixed list of ports passes, and the origin must accept Cloudflare addresses. If it does not answer you see Error 522 (timed out) or 521 (refused), not a browser timeout.',
    docsUrl:
      'https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/',
  },
  dockerDns: {
    title: 'Docker DNS',
    body: "Docker resolves a service name such as postgres only for containers that share a Docker network on the same server. From another server the name does not exist; use the server's private IP and a published port instead. Inside a container, localhost is the container itself.",
    docsUrl: 'https://docs.docker.com/engine/network/#dns-services',
  },
  environments: {
    title: 'Environments',
    body: 'An environment is a set of services, like production or staging. Each service belongs to exactly one, and names only have to be unique inside it. Servers, private networks and DNS zones are physical, so every environment shares them. Putting staging on the production server is a real trade-off: it is cheaper, but both compete for ports and Docker networks, and a mistake in staging can take production down.',
    docsUrl: 'https://docs.railway.com/guides/environments',
  },
  promote: {
    title: 'Compare & promote',
    body: 'Promote copies chosen differences from one environment into another, matching services by name. Secrets are never copied: each environment must have its own, so a leak in staging cannot unlock production. Server placement and per-environment values such as replicas, routes and domains are not recommended by default for the same reason.',
  },
  environmentIsolation: {
    title: 'Sharing a server between environments',
    body: 'Docker DNS knows nothing about environments. If two environments run a service with the same name on one Docker network, that name resolves to both containers and a client may reach the wrong database. Published ports are per server too, so two environments cannot both publish 443. Give each environment its own Docker network, the way Compose creates one per project.',
    docsUrl: 'https://docs.docker.com/engine/network/',
  },
  configView: {
    title: 'Config view',
    body: 'Real files generated from the model: docker-compose.yml, the proxy config, .env, firewall scripts and a README. Click a service to see the lines that describe it. docker-compose.local.yml is an override for your laptop: apps become traefik/whoami, ports bind to 127.0.0.1 (80 and 443 become 8080 and 8443) and proxies use *.localhost names, so you can run the design with docker compose -f docker-compose.yml -f docker-compose.local.yml up. The server files are the ones you would copy to the real machine; secrets live only in .env.',
    docsUrl: 'https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/',
  },
  composeImport: {
    title: 'Import docker-compose.yml',
    body: 'Turns the services of a compose file into cards in the active environment. Images decide the type (postgres, redis, caddy and so on become databases and proxies), environment variables become variables, and a value that points at another service, like postgres://db:5432, becomes a reference so the arrow appears. Anything the lab does not model, such as depends_on or labels, is skipped and listed as a note.',
    docsUrl: 'https://docs.docker.com/reference/compose-file/services/',
  },
  proxyImport: {
    title: 'Import a Caddyfile or nginx.conf',
    body: 'Builds one proxy card with its routes from a config you already have. Sites and server blocks become hosts, handle and location blocks become path prefixes, and upstream names that match a service in the environment become targets; an unknown name gets a stand-in app you can reconfigure. Several upstreams under one host and path become a load-balanced pool. localhost upstreams are a trap: inside a container, localhost is the proxy itself, so use the service name instead. Directives the lab does not model are skipped and listed as notes.',
    docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy',
  },
  missions: {
    title: 'Missions',
    body: 'A mission is a small broken project with goals the engine checks live, using the same Trace and Audit you can open yourself. Goals marked "keep working" start out green and must stay green: they stop you from finishing by deleting services or closing everything. Hints go from a nudge to almost the answer, one at a time. Several fixes can be right, since goals check the result, not the click. Every mission is a normal project, so you can undo, export it and keep experimenting afterwards.',
  },
  loadBalancing: {
    title: 'Load balancing',
    body: 'Routes that share a host and a path prefix form a pool: the proxy spreads requests across their targets. Round-robin takes turns, least connections picks the instance with the fewest requests in flight (better when requests differ in cost), IP hash sends a client to the same instance every time (sticky, but uneven when a few clients are busy). A proxy with a single upstream name such as api:3000 may resolve it once and keep using one replica, so Caddy needs dynamic DNS to follow replicas.',
    docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#load-balancing',
  },
  healthChecks: {
    title: 'Health checks',
    body: 'None: the proxy keeps sending requests to a dead instance, so its share of traffic fails for as long as it is down. Passive: failed requests mark the upstream unhealthy and it is skipped for a while, at the price of a few real requests failing first. Active: the proxy probes a path every few seconds and removes an instance before users hit it, which needs a healthcheck on the target. A Docker healthcheck alone only labels the container unhealthy; it does not take it out of the proxy.',
    docsUrl: 'https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#health-checks',
  },
  connectionPool: {
    title: 'Connection pool',
    body: 'Every instance of a service keeps a pool of connections open to its database, so total connections are replicas x pool size. Databases accept a fixed number (Postgres max_connections defaults to 100): scaling the app out past that makes new connections fail with "too many connections". Pool size also caps throughput, because an instance can run only pool size queries at once. Fix it with a smaller pool, a pooler such as PgBouncer, or a bigger limit.',
    docsUrl:
      'https://www.postgresql.org/docs/current/runtime-config-connection.html#GUC-MAX-CONNECTIONS',
  },
  deployStrategies: {
    title: 'Deploy strategies',
    body: 'Recreate stops the old version and then starts the new one: simple, but requests fail in between, and it is what docker compose up -d does. Rolling replaces instances one at a time, so it needs several replicas and a healthcheck to know when the new one is ready. Blue-green starts a whole new set next to the old one and switches traffic at once. Canary sends a small share of traffic to the new version first and rolls back if it misbehaves. Compose has none of the last three: use Swarm, Kubernetes or a tool such as docker rollout.',
    docsUrl: 'https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy',
  },
  migrations: {
    title: 'Database migrations',
    body: 'A breaking migration (renaming or dropping a column) makes the old version fail as soon as it runs, so every request served by an old instance errors until the rollout is done. Expand-contract avoids that: first add the new shape while the old one still works, deploy the code, and only later remove the old shape. Two deploys instead of one, but old and new versions can run side by side.',
    docsUrl: 'https://martinfowler.com/bliki/ParallelChange.html',
  },
  autoscaling: {
    title: 'Autoscaling',
    body: 'An orchestrator adds instances when average CPU stays above the target and removes them when it stays well below, within min and max. A new instance needs time to start, so a sudden spike still hurts. Docker Compose does not autoscale: the lab simulates what Kubernetes HPA or ECS service auto scaling would do. Remember that max instances times pool size must still fit in the database limit.',
    docsUrl: 'https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/',
  },
  simulation: {
    title: 'Simulation',
    body: 'A simplified, deterministic model that sends steady, ramping or spiking traffic along the path the Trace finds, and shows queues, errors, latency, CPU and database connections second by second. It is built for intuition, not for numbers: real systems have caches, retries, noisy neighbours and uneven requests. If the Trace is blocked, nothing gets through, and the simulation says where. Use Chaos to kill a server, an instance or slow the database, and Deploy to watch a release.',
    docsUrl: 'https://docs.docker.com/reference/compose-file/deploy/',
  },
  cloudflareSsl: {
    title: 'SSL/TLS mode',
    body: 'Decides how Cloudflare connects to your origin. Off: no encryption anywhere, and Cloudflare redirects an https:// request to http:// instead of serving it. Flexible: the visitor leg is encrypted, Cloudflare talks to the origin over http on port 80 (and a site that redirects to https loops forever). Full: https to the origin on 443, any certificate accepted, even self-signed. Full (strict): https with a trusted certificate or a Cloudflare Origin CA certificate. A refused handshake is Error 525, a rejected certificate is Error 526. Always Use HTTPS redirects http:// to https:// at the edge, before the request reaches the origin.',
    docsUrl: 'https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/',
  },
  cloudflareWaf: {
    title: 'WAF custom rules',
    body: 'Rules that run at Cloudflare before the request reaches your server. Each rule matches a path prefix and optionally a source range, and either blocks, challenges or skips. Rules are checked top to bottom and the first match decides, so a Skip rule for your own address must sit above a Block rule. Here a blocked request ends with a 403 and never touches the origin. A challenge is a 403 challenge page for a plain client such as curl, which cannot solve it, but a browser visitor usually passes the challenge and gets through.',
    docsUrl: 'https://developers.cloudflare.com/waf/custom-rules/',
  },
  cloudflareCache: {
    title: 'Cache rules',
    body: 'A cache rule tells Cloudflare to answer requests for a path prefix from its edge for a number of seconds. Requests that hit the cache never reach your origin, which cuts its load and keeps cached pages up while the origin is down. The hit ratio here is the share of requests answered from cache; a real ratio depends on traffic, TTL and cache headers.',
    docsUrl: 'https://developers.cloudflare.com/cache/how-to/cache-rules/',
  },
  cloudflareTunnel: {
    title: 'Cloudflare Tunnel',
    body: 'cloudflared runs next to your app and opens an outbound connection to Cloudflare, so the server needs no inbound web port: the cloud firewall can stay closed. The DNS record is a proxied CNAME to <tunnel id>.cfargotunnel.com, and the ingress rules of cloudflared map each hostname to a local service. The last rule is a catch-all (404). If the connector is not running, visitors see Error 1033.',
    docsUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/',
  },
  awsVpc: {
    title: 'VPC',
    body: 'A Virtual Private Cloud is your own private network in AWS: an address range split into subnets, with route tables that decide where traffic goes. Instances talk over private addresses inside it; what is reachable from outside is decided by the internet gateway, route tables and security groups together.',
    docsUrl: 'https://docs.aws.amazon.com/vpc/latest/userguide/what-is-amazon-vpc.html',
  },
  awsSubnets: {
    title: 'Subnets',
    body: 'A subnet is a slice of the VPC range in one availability zone. It is public when its route table sends 0.0.0.0/0 to an internet gateway, and private otherwise. A public IP on an instance in a private subnet is useless: there is no route in or out.',
    docsUrl: 'https://docs.aws.amazon.com/vpc/latest/userguide/configure-subnets.html',
  },
  awsNat: {
    title: 'NAT gateway',
    body: 'Lets instances in private subnets open connections to the internet (pull images, call APIs) without being reachable from it. It must live in a public subnet, and the route of each private subnet has to point at it. Without one, a private instance times out on docker pull. It is billed per hour and per gigabyte.',
    docsUrl: 'https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html',
  },
  awsSecurityGroups: {
    title: 'Security groups',
    body: 'A security group is a firewall attached to an instance. Its source can be a CIDR range or another security group (sg:<server name>), which means "instances in that group, over their private addresses". Referencing a group keeps working when addresses change, and is how you let only the load balancer reach an app. Traffic that arrives over a public address does not match a group reference.',
    docsUrl: 'https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html',
  },
  awsAlb: {
    title: 'Application Load Balancer',
    body: 'An ALB receives HTTP(S) in public subnets of at least two availability zones, terminates TLS with a certificate for your domain, and forwards to target instances over their private addresses. It health-checks each target and sends traffic only to healthy ones. If every target is unhealthy it fails open and sends requests to all of them anyway: a target whose security group drops the ALB gives 504 (connection timeout), a target that refuses the connection gives 502. No targets at all gives 503. Targets must allow the ALB in their security group (sg:<alb name>). Point your DNS name at the ALB with a CNAME.',
    docsUrl:
      'https://docs.aws.amazon.com/elasticloadbalancing/latest/application/introduction.html',
  },
  awsRds: {
    title: 'RDS',
    body: 'A managed database. You get an endpoint name instead of a container: it resolves to a private address inside the VPC, and only its security group decides who may connect. Publicly accessible makes the endpoint resolve to a public address, but it still needs public subnets and an open security group, and it is almost never what you want. The database lives outside Docker, so it never appears in the compose file.',
    docsUrl:
      'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_VPC.WorkingWithRDSInstanceinaVPC.html',
  },
  k8sPod: {
    title: 'Pod',
    body: 'A pod is one or more containers that run together on one node and share an address. Pods are disposable: when a node dies or a deployment rolls out, pods are replaced by new ones with new names and new IPs. That is why nothing talks to a pod directly, only to a Service in front of it. The scheduler places a pod on a node that has enough free CPU and memory for its requests, and a pod that fits nowhere stays Pending.',
    docsUrl: 'https://kubernetes.io/docs/concepts/workloads/pods/',
  },
  k8sService: {
    title: 'Service',
    body: 'A Service is a stable name and virtual IP in front of a changing set of pods, chosen by labels. ClusterIP is reachable only inside the cluster and is the right type for databases. NodePort opens one port (30000-32767) on every node. LoadBalancer asks the cloud for an external IP. Only pods that are Ready receive traffic. Inside a namespace the short name resolves through kube-dns, from another namespace use name.namespace.',
    docsUrl: 'https://kubernetes.io/docs/concepts/services-networking/service/',
  },
  k8sIngress: {
    title: 'Ingress',
    body: 'An Ingress is a set of host and path rules that route HTTP traffic to Services. It does nothing by itself: an ingress controller (ingress-nginx, Traefik) must be installed to turn the rules into a running proxy, and an Ingress that matches no controller is never served. The backend must be a Service in the same namespace as the Ingress.',
    docsUrl: 'https://kubernetes.io/docs/concepts/services-networking/ingress/',
  },
  k8sNetworkPolicy: {
    title: 'NetworkPolicy',
    body: 'By default every pod accepts traffic from every other pod. A NetworkPolicy selects pods and lists what may reach them; once a pod is selected, everything not listed is dropped. The usual recipe is a default-deny policy that selects all pods and allows nothing, plus one small allow policy per service. Policies are enforced by the CNI plugin: Calico and Cilium do, flannel stores them and ignores them. Traffic from a load balancer or NodePort to a selected pod is dropped too, unless a rule allows it.',
    docsUrl: 'https://kubernetes.io/docs/concepts/services-networking/network-policies/',
  },
  k8sHpa: {
    title: 'HorizontalPodAutoscaler',
    body: 'The HPA changes the number of replicas of a Deployment between min and max to keep average CPU near a target. It divides measured CPU by the CPU request of the pod, so a pod without a request cannot be autoscaled, and it reads the numbers from metrics-server, which has to be installed in the cluster. Without either the HPA shows unknown and never scales. New pods still need time to start, so a sudden spike hurts first.',
    docsUrl: 'https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/',
  },
  k8sNamespaces: {
    title: 'Namespaces',
    body: 'A namespace is a named scope for objects, and in this lab it is an environment. Names are unique inside a namespace, and a Service is reachable by its short name only from the same one; from another namespace use name.namespace. Namespaces are not a security boundary by themselves: without a NetworkPolicy a pod in staging can still connect to a pod in production.',
    docsUrl: 'https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/',
  },
  k8sProbes: {
    title: 'Probes',
    body: 'A readiness probe decides whether a pod receives traffic: while it fails, the pod is taken out of its Service but keeps running. A liveness probe decides whether the container is restarted. A liveness probe that is too strict or starts too early restarts a healthy but slow application in a loop. The healthcheck of Docker only labels a container; Kubernetes acts on its probes.',
    docsUrl:
      'https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/',
  },
  composeToK8s: {
    title: 'From compose to Kubernetes',
    body: 'A container becomes a pod kept alive by a Deployment, a database with a volume becomes a StatefulSet with a PersistentVolumeClaim, published ports become a Service, and the reverse proxy becomes an Ingress plus an ingress controller. Environment variables go to a ConfigMap or a Secret, and a Docker network becomes a namespace with kube-dns. Secrets are only base64-encoded, not encrypted. The generated k8s folder is a kustomize project with a base and one overlay per environment.',
    docsUrl: 'https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/',
  },
};
