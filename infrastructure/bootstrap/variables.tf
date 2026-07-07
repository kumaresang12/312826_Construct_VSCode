variable "aws_region" {
  description = "AWS region to create the state bucket and lock table in"
  type        = string
  default     = "us-east-2"
}

variable "environment" {
  description = "Environment name, used as a suffix so bucket/table names are unique (e.g. dev)"
  type        = string
  default     = "sandbox"
}
