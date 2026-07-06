variable "cluster_name" {
  type = string
}

variable "environment" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "private_subnet_ids" {
  description = "Worker nodes live here (no direct internet access, reach it via NAT)"
  type        = list(string)
}

variable "public_subnet_ids" {
  description = "Needed so the AWS Load Balancer Controller can place internet-facing ALBs here"
  type        = list(string)
}

variable "cluster_version" {
  description = "Kubernetes version for the EKS control plane"
  type        = string
  default     = "1.30"
}

variable "node_instance_type" {
  description = "EC2 instance type for worker nodes. t3.medium = 2 vCPU / 4GB RAM, cheapest practical size for a few agent pods."
  type        = string
  default     = "t3.medium"
}

variable "node_min_size" {
  type    = number
  default = 1
}

variable "node_max_size" {
  type    = number
  default = 3
}

variable "node_desired_size" {
  type    = number
  default = 1
}
