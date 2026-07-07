variable "project_name" {
  description = "Project name for resource naming"
  type        = string
}

variable "environment" {
  description = "Environment name (dev, staging, prod)"
  type        = string
}

variable "vpc_id" {
  description = "VPC ID where EC2 instance will be created"
  type        = string
}

variable "private_subnet_ids" {
  description = "List of private subnet IDs for EC2 placement"
  type        = list(string)
}

variable "instance_type" {
  description = "EC2 instance type"
  type        = string
  default     = "t3.medium"
}

variable "ami_id" {
  description = "AMI ID for EC2 instance (Amazon Linux 2023). If not provided, uses latest AL2023"
  type        = string
  default     = ""
}

variable "key_name" {
  description = "SSH key pair name for EC2 access. Leave empty to create instance without SSH key"
  type        = string
  default     = ""
}

variable "enable_ssh_access" {
  description = "Enable SSH access from your IP (for debugging). Set to false for production"
  type        = bool
  default     = true
}

variable "ssh_allowed_cidr_blocks" {
  description = "CIDR blocks allowed to SSH to EC2 instance"
  type        = list(string)
  default     = ["0.0.0.0/0"] # Change to your IP for production
}

variable "eks_cluster_security_group_id" {
  description = "EKS cluster security group ID (for ASL → deploy-service communication)"
  type        = string
}
