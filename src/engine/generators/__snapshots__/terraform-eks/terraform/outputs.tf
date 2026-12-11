output "eks_endpoint" {
  description = "API endpoint of the eks cluster"
  value       = aws_eks_cluster.eks.endpoint
}
