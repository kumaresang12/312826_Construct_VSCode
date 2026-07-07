output "instance_id" {
  description = "EC2 instance ID"
  value       = aws_instance.services_instance.id
}

output "instance_private_ip" {
  description = "Private IP address of EC2 instance"
  value       = aws_instance.services_instance.private_ip
}

output "instance_private_dns" {
  description = "Private DNS name of EC2 instance"
  value       = aws_instance.services_instance.private_dns
}

output "security_group_id" {
  description = "Security group ID for services instance"
  value       = aws_security_group.services_instance.id
}

output "iam_role_arn" {
  description = "IAM role ARN for services instance"
  value       = aws_iam_role.services_instance_role.arn
}

output "iam_role_name" {
  description = "IAM role name for services instance"
  value       = aws_iam_role.services_instance_role.name
}

output "service_urls" {
  description = "Internal service URLs (from within VPC)"
  value = {
    asl           = "http://${aws_instance.services_instance.private_ip}:8000"
    build_service = "http://${aws_instance.services_instance.private_ip}:8001"
    litellm       = "http://${aws_instance.services_instance.private_ip}:4000"
  }
}

output "ssh_command" {
  description = "SSH command to connect to instance (requires key and bastion/VPN)"
  value       = var.key_name != "" ? "ssh -i ~/.ssh/${var.key_name}.pem ec2-user@${aws_instance.services_instance.private_ip}" : "No SSH key configured"
}
