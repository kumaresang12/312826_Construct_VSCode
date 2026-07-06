output "vpc_id" {
  value = module.vpc.vpc_id
}

output "vpc_cidr_block" {
  value = module.vpc.vpc_cidr_block
}

output "private_subnet_ids" {
  description = "Where EKS worker nodes and RDS (if added later) will live"
  value       = module.vpc.private_subnets
}

output "public_subnet_ids" {
  description = "Where the ALB and the EC2 instance (ASL/Build/Deploy Service) will live"
  value       = module.vpc.public_subnets
}
