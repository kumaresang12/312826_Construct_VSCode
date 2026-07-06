output "vpc_id" {
  value = module.networking.vpc_id
}

output "private_subnet_ids" {
  value = module.networking.private_subnet_ids
}

output "public_subnet_ids" {
  value = module.networking.public_subnet_ids
}

output "eks_cluster_name" {
  value = module.eks.cluster_name
}

output "eks_cluster_endpoint" {
  value = module.eks.cluster_endpoint
}

output "eks_oidc_provider_arn" {
  value = module.eks.oidc_provider_arn
}

output "deploy_service_namespace" {
  value = module.deploy_service_rbac.system_namespace
}

output "agents_namespace" {
  value = module.deploy_service_rbac.agents_namespace
}

output "deploy_service_iam_role_arn" {
  description = "Paste this into the deploy-service ServiceAccount's eks.amazonaws.com/role-arn annotation (patch-serviceaccount-irsa.yaml) if that YAML stays in use"
  value       = module.deploy_service_rbac.deploy_service_iam_role_arn
}

# Run this after `tofu apply` succeeds to point kubectl at the new cluster.
output "configure_kubectl_command" {
  value = "aws eks update-kubeconfig --region ${var.aws_region} --name ${module.eks.cluster_name}"
}
