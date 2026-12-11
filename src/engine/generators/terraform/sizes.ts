import type { Resources } from '../../model/types';

export interface SizeOption {
  name: string;
  cpu: number;
  memoryMb: number;
}

export const HETZNER_SIZES: readonly SizeOption[] = [
  { name: 'cx22', cpu: 2, memoryMb: 4096 },
  { name: 'cx32', cpu: 4, memoryMb: 8192 },
  { name: 'cx42', cpu: 8, memoryMb: 16384 },
  { name: 'cx52', cpu: 16, memoryMb: 32768 },
];

export const DIGITALOCEAN_SIZES: readonly SizeOption[] = [
  { name: 's-1vcpu-1gb', cpu: 1, memoryMb: 1024 },
  { name: 's-1vcpu-2gb', cpu: 1, memoryMb: 2048 },
  { name: 's-2vcpu-2gb', cpu: 2, memoryMb: 2048 },
  { name: 's-2vcpu-4gb', cpu: 2, memoryMb: 4096 },
  { name: 's-4vcpu-8gb', cpu: 4, memoryMb: 8192 },
  { name: 's-8vcpu-16gb', cpu: 8, memoryMb: 16384 },
];

export const AWS_SIZES: readonly SizeOption[] = [
  { name: 't3.micro', cpu: 2, memoryMb: 1024 },
  { name: 't3.small', cpu: 2, memoryMb: 2048 },
  { name: 't3.medium', cpu: 2, memoryMb: 4096 },
  { name: 't3.large', cpu: 2, memoryMb: 8192 },
  { name: 't3.xlarge', cpu: 4, memoryMb: 16384 },
  { name: 't3.2xlarge', cpu: 8, memoryMb: 32768 },
];

/** The smallest option that covers `size`; the largest one, flagged as not fitting, when none does. */
export function pickSize(
  options: readonly SizeOption[],
  size: Resources,
): { name: string; fits: boolean } {
  const fit = options.find((option) => option.cpu >= size.cpu && option.memoryMb >= size.memoryMb);
  if (fit !== undefined) return { name: fit.name, fits: true };
  return { name: options[options.length - 1]?.name ?? '', fits: false };
}
