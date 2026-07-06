output "cluster_name" {
  value = module.eks.cluster_name
}

output "cluster_endpoint" {
  description = "Kubernetes API server URL"
  value       = module.eks.cluster_endpoint
}

output "cluster_certificate_authority_data" {
  value = module.eks.cluster_certificate_authority_data
}

output "cluster_security_group_id" {
  value = module.eks.cluster_security_group_id
}

output "node_security_group_id" {
  description = "Needed later to allow the EC2 instance (ASL) to reach agent pods if required"
  value       = module.eks.node_security_group_id
}

output "oidc_provider_arn" {
  description = "Needed for IRSA (e.g. Deploy Service and AWS Load Balancer Controller service accounts)"
  value       = module.eks.oidc_provider_arn
}

output "oidc_provider_issuer_url" {
  description = "Issuer URL (no https:// prefix) needed to write IRSA trust policies"
  value       = replace(module.eks.cluster_oidc_issuer_url, "https://", "")
}

output "cluster_iam_role_arn" {
  value = module.eks.cluster_iam_role_arn
}
