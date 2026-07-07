variable "aws_region" {
  description = "AWS region for all resources"
  type        = string
  default     = "us-east-2"
}

variable "environment" {
  description = "Environment name"
  type        = string
  default     = "sandbox"
}

variable "cluster_name" {
  description = "Name of the EKS cluster (hosts agent pods only)"
  type        = string
  default     = "construct-agents-sandbox"
}

variable "vpc_cidr" {
  description = "CIDR block for the VPC"
  type        = string
  default     = "10.0.0.0/16"
}

variable "azs" {
  description = "Availability zones to use in us-east-2"
  type        = list(string)
  default     = ["us-east-2a", "us-east-2b"]
}

# ── EC2 Services Instance ────────────────────────────────────────────────────

variable "services_instance_type" {
  description = "EC2 instance type for ASL, Build Service, LiteLLM"
  type        = string
  default     = "t3.medium"
}

variable "ssh_key_name" {
  description = "SSH key pair name for EC2 access. Leave empty to skip SSH key"
  type        = string
  default     = "" # Set this if you want SSH access
}

variable "enable_ssh_access" {
  description = "Enable SSH access to EC2 instance (for debugging)"
  type        = bool
  default     = true
}

variable "ssh_allowed_cidr_blocks" {
  description = "CIDR blocks allowed to SSH to EC2 instance"
  type        = list(string)
  default     = ["0.0.0.0/0"] # TODO: Restrict to your IP in production
}
