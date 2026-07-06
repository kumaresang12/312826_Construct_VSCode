# Uses the well-known community EKS module rather than wiring up the control
# plane, node groups, and IAM roles by hand.
module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 20.0"

  cluster_name    = var.cluster_name
  cluster_version = var.cluster_version

  vpc_id     = var.vpc_id
  subnet_ids = var.private_subnet_ids # worker nodes live in private subnets

  # Dev/spike: keep the Kubernetes API server publicly reachable (over TLS,
  # still authenticated via IAM) so `kubectl`/the Deploy Service on EC2 and
  # your laptop can reach it without a VPN or bastion host. For a
  # production-lean setup you'd set public_access to false and only allow
  # private_access from inside the VPC.
  cluster_endpoint_public_access  = true
  cluster_endpoint_private_access = true

  eks_managed_node_groups = {
    agents = {
      # This is the only node group — it runs agent pods only, since ASL,
      # Build Service, and Deploy Service run on a separate EC2 instance
      # (see modules/ec2, added in a later phase).
      instance_types = [var.node_instance_type]
      min_size       = var.node_min_size
      max_size       = var.node_max_size
      desired_size   = var.node_desired_size
      capacity_type  = "ON_DEMAND"
    }
  }

  # Lets pods assume IAM roles directly (IRSA) — needed later for the AWS
  # Load Balancer Controller, which creates the ALB Ingress for agent pods.
  enable_irsa = true

  # IMPORTANT (next phase): by default only the IAM identity that runs
  # `tofu apply` can authenticate to this cluster. Once the EC2 instance
  # role for ASL/Build/Deploy Service exists, it must be added here via
  # `access_entries` (EKS's IAM-based access API) so the Deploy Service can
  # run kubectl against this cluster:
  #
  # access_entries = {
  #   deploy_service = {
  #     principal_arn = module.ec2.instance_role_arn
  #     policy_associations = {
  #       admin = {
  #         policy_arn   = "arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy"
  #         access_scope = { type = "cluster" }
  #       }
  #     }
  #   }
  # }

  tags = {
    Environment = var.environment
  }
}
