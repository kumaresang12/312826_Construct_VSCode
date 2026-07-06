output "system_namespace" {
  value = kubernetes_namespace.system.metadata[0].name
}

output "agents_namespace" {
  value = kubernetes_namespace.agents.metadata[0].name
}

output "deploy_service_account_name" {
  value = kubernetes_service_account.deploy_service.metadata[0].name
}

output "deploy_service_iam_role_arn" {
  value = aws_iam_role.deploy_service.arn
}
