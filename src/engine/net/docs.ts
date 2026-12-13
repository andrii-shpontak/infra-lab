const CF = 'https://developers.cloudflare.com';
const AWS = 'https://docs.aws.amazon.com';
const CF_ERRORS = `${CF}/support/troubleshooting/http-status-codes`;

export const CLOUDFLARE_DOCS = {
  sslModes: `${CF}/ssl/origin-configuration/ssl-modes/`,
  sslOff: `${CF}/ssl/origin-configuration/ssl-modes/off/`,
  flexible: `${CF}/ssl/origin-configuration/ssl-modes/flexible/`,
  strict: `${CF}/ssl/origin-configuration/ssl-modes/full-strict/`,
  originCa: `${CF}/ssl/origin-configuration/origin-ca/`,
  alwaysHttps: `${CF}/ssl/edge-certificates/additional-options/always-use-https/`,
  tooManyRedirects: `${CF}/ssl/troubleshooting/too-many-redirects/`,
  waf: `${CF}/waf/custom-rules/`,
  challenges: `${CF}/cloudflare-challenges/`,
  cache: `${CF}/cache/how-to/cache-rules/`,
  tunnel: `${CF}/cloudflare-one/connections/connect-networks/`,
  tunnelCreate: `${CF}/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/`,
  tunnelConfig: `${CF}/cloudflare-one/connections/connect-networks/configure-tunnels/local-management/configuration-file/`,
  tunnelDns: `${CF}/cloudflare-one/connections/connect-networks/routing-to-tunnel/dns/`,
  tunnelFirewall: `${CF}/cloudflare-one/connections/connect-networks/configure-tunnels/tunnel-with-firewall/`,
  error521: `${CF_ERRORS}/cloudflare-5xx-errors/error-521/`,
  error525: `${CF_ERRORS}/cloudflare-5xx-errors/error-525/`,
  error526: `${CF_ERRORS}/cloudflare-5xx-errors/error-526/`,
  error1033: `${CF_ERRORS}/cloudflare-1xxx-errors/error-1033/`,
} as const;

export const AWS_DOCS = {
  vpc: `${AWS}/vpc/latest/userguide/what-is-amazon-vpc.html`,
  subnets: `${AWS}/vpc/latest/userguide/configure-subnets.html`,
  routeTables: `${AWS}/vpc/latest/userguide/VPC_Route_Tables.html`,
  internetGateway: `${AWS}/vpc/latest/userguide/VPC_Internet_Gateway.html`,
  natGateway: `${AWS}/vpc/latest/userguide/vpc-nat-gateway.html`,
  securityGroups: `${AWS}/vpc/latest/userguide/vpc-security-groups.html`,
  securityGroupRules: `${AWS}/vpc/latest/userguide/security-group-rules.html`,
  alb: `${AWS}/elasticloadbalancing/latest/application/introduction.html`,
  albListeners: `${AWS}/elasticloadbalancing/latest/application/load-balancer-listeners.html`,
  albHttps: `${AWS}/elasticloadbalancing/latest/application/create-https-listener.html`,
  albHealth: `${AWS}/elasticloadbalancing/latest/application/target-group-health-checks.html`,
  rdsVpc: `${AWS}/AmazonRDS/latest/UserGuide/USER_VPC.WorkingWithRDSInstanceinaVPC.html`,
  rdsAccess: `${AWS}/AmazonRDS/latest/UserGuide/USER_VPC.Scenarios.html`,
} as const;

const K8S = 'https://kubernetes.io/docs';

export const K8S_DOCS = {
  service: `${K8S}/concepts/services-networking/service/`,
  nodePort: `${K8S}/concepts/services-networking/service/#type-nodeport`,
  loadBalancer: `${K8S}/concepts/services-networking/service/#loadbalancer`,
  dns: `${K8S}/concepts/services-networking/dns-pod-service/`,
  networkPolicy: `${K8S}/concepts/services-networking/network-policies/`,
  ingress: `${K8S}/concepts/services-networking/ingress/`,
  ingressController: `${K8S}/concepts/services-networking/ingress-controllers/`,
  probes: `${K8S}/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/`,
  hpa: `${K8S}/tasks/run-application/horizontal-pod-autoscale/`,
  metricsServer: `${K8S}/tasks/debug/debug-cluster/resource-metrics-pipeline/`,
  persistentVolumes: `${K8S}/concepts/storage/persistent-volumes/`,
  statefulSet: `${K8S}/concepts/workloads/controllers/statefulset/`,
  namespaces: `${K8S}/concepts/overview/working-with-objects/namespaces/`,
  deployment: `${K8S}/concepts/workloads/controllers/deployment/`,
  networkPlugins: `${K8S}/concepts/extend-kubernetes/compute-storage-net/network-plugins/`,
  kustomize: `${K8S}/tasks/manage-kubernetes-objects/kustomization/`,
  resources: `${K8S}/concepts/configuration/manage-resources-containers/`,
  secrets: `${K8S}/concepts/configuration/secret/`,
  configMap: `${K8S}/concepts/configuration/configmap/`,
  nodeFailure: `${K8S}/concepts/architecture/nodes/#node-controller`,
  kubectlCheatSheet: `${K8S}/reference/kubectl/quick-reference/`,
  portForward: `${K8S}/tasks/access-application-cluster/port-forward-access-application-cluster/`,
} as const;

export const CERT_MANAGER_DOCS = {
  install: 'https://cert-manager.io/docs/installation/',
  http01: 'https://cert-manager.io/docs/configuration/acme/http01/',
} as const;
