variable "environment" {
  type = string
}

variable "aws_account_id" {
  description = "AWS account ID, used to build the IRSA trust policy"
  type        = string
}

variable "oidc_provider_arn" {
  description = "EKS cluster's OIDC provider ARN (module.eks.oidc_provider_arn)"
  type        = string
}

variable "oidc_provider_issuer_url" {
  description = "EKS cluster's OIDC issuer URL without the https:// prefix"
  type        = string
}

variable "system_namespace" {
  description = "Namespace where Deploy Service itself runs"
  type        = string
  default     = "adaptive-agents-system"
}

variable "agents_namespace" {
  description = "Namespace where agent pods get deployed to"
  type        = string
  default     = "adaptive-agents"
}

variable "deploy_service_account_name" {
  type    = string
  default = "deploy-service"
}
