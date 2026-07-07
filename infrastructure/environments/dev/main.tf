module "networking" {
  source = "../../modules/networking"

  environment  = var.environment
  vpc_cidr     = var.vpc_cidr
  cluster_name = var.cluster_name
  azs          = var.azs
}

module "eks" {
  source = "../../modules/eks"

  cluster_name       = var.cluster_name
  environment        = var.environment
  vpc_id             = module.networking.vpc_id
  private_subnet_ids = module.networking.private_subnet_ids
  public_subnet_ids  = module.networking.public_subnet_ids
}

# Creates the adaptive-agents-system / adaptive-agents namespace split and
# the RBAC boundary described in deploy-service-design.md: Deploy Service
# runs in the system namespace but can only manage workloads in the agents
# namespace.
module "deploy_service_rbac" {
  source = "../../modules/deploy-service-rbac"

  environment              = var.environment
  aws_account_id           = data.aws_caller_identity.current.account_id
  oidc_provider_arn        = module.eks.oidc_provider_arn
  oidc_provider_issuer_url = module.eks.oidc_provider_issuer_url
}

# EC2 instance for ASL, Build Service, and LiteLLM
module "ec2_services" {
  source = "../../modules/ec2-services"

  project_name                   = "construct"
  environment                    = var.environment
  vpc_id                         = module.networking.vpc_id
  private_subnet_ids             = module.networking.private_subnet_ids
  instance_type                  = var.services_instance_type
  key_name                       = var.ssh_key_name
  enable_ssh_access              = var.enable_ssh_access
  ssh_allowed_cidr_blocks        = var.ssh_allowed_cidr_blocks
  eks_cluster_security_group_id  = module.eks.cluster_security_group_id
}
