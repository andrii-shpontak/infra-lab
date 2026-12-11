import {
  Box,
  Cable,
  Cloud,
  Container,
  Flame,
  Globe,
  Laptop,
  Network,
  Plug,
  Route,
  ShieldCheck,
  Scale,
  Shield,
  Waypoints,
  type LucideIcon,
} from 'lucide-react';
import type { HopLayer } from '../../engine';

export interface HopLayerInfo {
  label: string;
  icon: LucideIcon;
  /** What this layer of the path does, shown on hover. */
  explanation: string;
}

export const HOP_LAYERS: Readonly<Record<HopLayer, HopLayerInfo>> = {
  client: {
    label: 'client',
    icon: Laptop,
    explanation: 'Where the request starts and what it asks for.',
  },
  dns: {
    label: 'dns',
    icon: Globe,
    explanation: 'Turns the name into an address: an A record, or a CNAME that is followed.',
  },
  cdn: {
    label: 'cloudflare edge',
    icon: Cloud,
    explanation:
      'The Cloudflare edge answers first: Always Use HTTPS, WAF rules and cache run here, then it connects to the origin using the SSL/TLS mode.',
  },
  routing: {
    label: 'routing',
    icon: Route,
    explanation:
      'Whether packets can travel at all: AWS subnet route tables (internet gateway, NAT gateway) or home NAT.',
  },
  'cloud-firewall': {
    label: 'cloud firewall',
    icon: Shield,
    explanation:
      'The provider firewall in front of the machine: an AWS security group or a Cloud Firewall.',
  },
  'load-balancer': {
    label: 'load balancer',
    icon: Scale,
    explanation:
      'An AWS ALB: matches a listener, terminates TLS with its certificate, then forwards to the first healthy target.',
  },
  tunnel: {
    label: 'tunnel',
    icon: Cable,
    explanation:
      'A Cloudflare Tunnel: cloudflared dialed out to Cloudflare, so no inbound port is opened on the server.',
  },
  'host-firewall': {
    label: 'host firewall',
    icon: Flame,
    explanation: 'ufw on the machine itself.',
  },
  listener: {
    label: 'listener',
    icon: Plug,
    explanation: 'Whether something on the machine is listening on this port.',
  },
  'docker-publish': {
    label: 'docker publish',
    icon: Waypoints,
    explanation:
      'A published port: Docker forwards it from the host into the container, bypassing ufw.',
  },
  'docker-dns': {
    label: 'docker dns',
    icon: Network,
    explanation: 'Container names resolve through Docker DNS, and only on a shared Docker network.',
  },
  'docker-network': {
    label: 'docker network',
    icon: Network,
    explanation: 'Containers talk to each other only when they share a Docker network.',
  },
  'k8s-service': {
    label: 'k8s service',
    icon: Network,
    explanation:
      'A Kubernetes Service gives pods a stable virtual IP and a kube-dns name; its type decides who can reach it.',
  },
  'network-policy': {
    label: 'network policy',
    icon: ShieldCheck,
    explanation:
      'NetworkPolicy decides which pods may talk to a pod. Without a policy every pod is open; the CNI must enforce it.',
  },
  ingress: {
    label: 'ingress',
    icon: Box,
    explanation: 'An Ingress resource: host and path rules that an ingress controller applies.',
  },
  proxy: {
    label: 'proxy',
    icon: Box,
    explanation:
      'The reverse proxy (or the cloudflared ingress rules) picks an upstream by host and path.',
  },
  container: {
    label: 'container',
    icon: Container,
    explanation: 'The service itself answers.',
  },
};
