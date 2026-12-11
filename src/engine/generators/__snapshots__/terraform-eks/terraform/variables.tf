variable "eks_subnet_ids" {
  description = "Subnet ids (two availability zones) for the eks EKS cluster"
  type        = list(string)
}
