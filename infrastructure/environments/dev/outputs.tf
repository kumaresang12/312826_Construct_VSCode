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

# ── EC2 Services Instance ────────────────────────────────────────────────────

output "services_instance_id" {
  description = "EC2 instance ID for ASL, Build Service, LiteLLM"
  value       = module.ec2_services.instance_id
}

output "services_instance_private_ip" {
  description = "Private IP of services instance"
  value       = module.ec2_services.instance_private_ip
}

output "services_instance_private_dns" {
  description = "Private DNS of services instance"
  value       = module.ec2_services.instance_private_dns
}

output "service_urls" {
  description = "Internal service URLs (accessible from within VPC)"
  value       = module.ec2_services.service_urls
}

output "services_ssh_command" {
  description = "SSH command to connect to services instance (requires VPN/bastion)"
  value       = module.ec2_services.ssh_command
}
