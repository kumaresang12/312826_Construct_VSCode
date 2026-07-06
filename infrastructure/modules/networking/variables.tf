variable "environment" {
  description = "Environment name (e.g. dev), used in resource names/tags"
  type        = string
}

variable "vpc_cidr" {
  description = "CIDR block for the whole VPC"
  type        = string
}

variable "cluster_name" {
  description = "Name of the EKS cluster that will live in this VPC. Subnets are tagged with this so EKS/ALB can auto-discover them."
  type        = string
}

variable "azs" {
  description = "Availability zones to spread subnets across. EKS requires at least 2."
  type        = list(string)
  default     = ["us-east-2a", "us-east-2b"]
}
