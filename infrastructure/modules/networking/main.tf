# Uses the well-known community VPC module instead of hand-writing every
# subnet/route-table/igw resource. This is the standard way to provision a
# VPC with OpenTofu/Terraform.
module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 5.0"

  name = "construct-vpc-${var.environment}"
  cidr = var.vpc_cidr

  azs = var.azs

  # Splits the /16 CIDR into small /24 blocks, offset so public and private
  # subnets never overlap. e.g. 10.0.1.0/24, 10.0.2.0/24 (private)
  #                             10.0.101.0/24, 10.0.102.0/24 (public)
  private_subnets = [for i, az in var.azs : cidrsubnet(var.vpc_cidr, 8, i + 1)]
  public_subnets  = [for i, az in var.azs : cidrsubnet(var.vpc_cidr, 8, i + 101)]

  # Dev/spike sizing: ONE NAT gateway shared by both AZs instead of one per AZ.
  # Cheaper (~$32/mo instead of ~$64/mo) at the cost of an AZ single point of
  # failure for outbound internet from private subnets. Fine for a spike;
  # switch to false for a production-lean setup.
  enable_nat_gateway = true
  single_nat_gateway = true

  enable_dns_hostnames = true
  enable_dns_support   = true

  # Required tags so the EKS-managed ALB/NLB controller can auto-discover
  # which subnets to place load balancers in.
  public_subnet_tags = {
    "kubernetes.io/role/elb"                    = "1"
    "kubernetes.io/cluster/${var.cluster_name}" = "shared"
  }

  private_subnet_tags = {
    "kubernetes.io/role/internal-elb"           = "1"
    "kubernetes.io/cluster/${var.cluster_name}" = "shared"
  }

  tags = {
    Environment = var.environment
  }
}
