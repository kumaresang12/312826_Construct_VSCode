# ── Data sources ─────────────────────────────────────────────────────────────

# Latest Amazon Linux 2023 AMI
data "aws_ami" "amazon_linux_2023" {
  most_recent = true
  owners      = ["amazon"]

  filter {
    name   = "name"
    values = ["al2023-ami-*-x86_64"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }
}

# ── IAM Role for EC2 Instance ────────────────────────────────────────────────

resource "aws_iam_role" "services_instance_role" {
  name               = "${var.project_name}-services-instance-${var.environment}"
  assume_role_policy = data.aws_iam_policy_document.instance_assume_role.json

  tags = {
    Name        = "${var.project_name}-services-instance-role-${var.environment}"
    Environment = var.environment
    ManagedBy   = "opentofu"
  }
}

data "aws_iam_policy_document" "instance_assume_role" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

# IAM policy for EC2 instance: ECR, S3, CloudWatch Logs
resource "aws_iam_role_policy" "services_permissions" {
  name   = "${var.project_name}-services-permissions-${var.environment}"
  role   = aws_iam_role.services_instance_role.id
  policy = data.aws_iam_policy_document.services_permissions.json
}

data "aws_iam_policy_document" "services_permissions" {
  # ECR: Full access (build-service pushes images)
  statement {
    sid    = "ECRFullAccess"
    effect = "Allow"
    actions = [
      "ecr:GetAuthorizationToken",
      "ecr:BatchCheckLayerAvailability",
      "ecr:GetDownloadUrlForLayer",
      "ecr:GetRepositoryPolicy",
      "ecr:DescribeRepositories",
      "ecr:ListImages",
      "ecr:DescribeImages",
      "ecr:BatchGetImage",
      "ecr:InitiateLayerUpload",
      "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload",
      "ecr:PutImage"
    ]
    resources = ["*"]
  }

  # S3: Read/Write access for agent code storage
  statement {
    sid    = "S3Access"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket"
    ]
    resources = ["*"] # TODO: Restrict to specific buckets in production
  }

  # CloudWatch Logs: Write logs
  statement {
    sid    = "CloudWatchLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogStreams"
    ]
    resources = ["*"]
  }

  # EKS: Describe cluster (for deploy-service communication)
  statement {
    sid       = "EKSDescribe"
    effect    = "Allow"
    actions   = ["eks:DescribeCluster"]
    resources = ["*"]
  }

  # SSM: Required for Session Manager access
  statement {
    sid    = "SSMAccess"
    effect = "Allow"
    actions = [
      "ssm:UpdateInstanceInformation",
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel"
    ]
    resources = ["*"]
  }

  # EC2 Messages: Required for SSM Session Manager
  statement {
    sid       = "EC2Messages"
    effect    = "Allow"
    actions   = ["ec2messages:*"]
    resources = ["*"]
  }
}

# Instance profile to attach role to EC2
resource "aws_iam_instance_profile" "services_instance_profile" {
  name = "${var.project_name}-services-instance-profile-${var.environment}"
  role = aws_iam_role.services_instance_role.name
}

# ── Security Groups ──────────────────────────────────────────────────────────

# Security group for EC2 services instance
resource "aws_security_group" "services_instance" {
  name        = "${var.project_name}-services-instance-${var.environment}"
  description = "Security group for ASL, Build Service, and LiteLLM on EC2"
  vpc_id      = var.vpc_id

  tags = {
    Name        = "${var.project_name}-services-instance-sg-${var.environment}"
    Environment = var.environment
    ManagedBy   = "opentofu"
  }
}

# Allow SSH from specified CIDR blocks (optional, for debugging)
resource "aws_security_group_rule" "allow_ssh" {
  count             = var.enable_ssh_access ? 1 : 0
  type              = "ingress"
  from_port         = 22
  to_port           = 22
  protocol          = "tcp"
  cidr_blocks       = var.ssh_allowed_cidr_blocks
  security_group_id = aws_security_group.services_instance.id
  description       = "Allow SSH access for debugging"
}

# Allow inbound from VPC (for service-to-service communication)
resource "aws_security_group_rule" "allow_vpc_inbound" {
  type              = "ingress"
  from_port         = 0
  to_port           = 65535
  protocol          = "tcp"
  cidr_blocks       = [data.aws_vpc.selected.cidr_block]
  security_group_id = aws_security_group.services_instance.id
  description       = "Allow all TCP from VPC for service communication"
}

# Allow outbound to internet (for pip installs, AWS API, ECR)
resource "aws_security_group_rule" "allow_all_outbound" {
  type              = "egress"
  from_port         = 0
  to_port           = 0
  protocol          = "-1"
  cidr_blocks       = ["0.0.0.0/0"]
  security_group_id = aws_security_group.services_instance.id
  description       = "Allow all outbound traffic"
}

# Allow traffic from EKS cluster security group (deploy-service → build-service)
resource "aws_security_group_rule" "allow_from_eks" {
  type                     = "ingress"
  from_port                = 0
  to_port                  = 65535
  protocol                 = "tcp"
  source_security_group_id = var.eks_cluster_security_group_id
  security_group_id        = aws_security_group.services_instance.id
  description              = "Allow traffic from EKS cluster"
}

data "aws_vpc" "selected" {
  id = var.vpc_id
}

# ── EC2 Instance ─────────────────────────────────────────────────────────────

resource "aws_instance" "services_instance" {
  ami                    = var.ami_id != "" ? var.ami_id : data.aws_ami.amazon_linux_2023.id
  instance_type          = var.instance_type
  subnet_id              = var.private_subnet_ids[0] # Place in first private subnet
  vpc_security_group_ids = [aws_security_group.services_instance.id]
  iam_instance_profile   = aws_iam_instance_profile.services_instance_profile.name
  key_name               = var.key_name != "" ? var.key_name : null

  user_data = base64encode(templatefile("${path.module}/user-data.sh", {
    project_name = var.project_name
    environment  = var.environment
  }))

  root_block_device {
    volume_size           = 50 # GB - enough for Docker images
    volume_type           = "gp3"
    delete_on_termination = true
    encrypted             = true
  }

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required" # Enforce IMDSv2
    http_put_response_hop_limit = 1
  }

  tags = {
    Name        = "${var.project_name}-services-${var.environment}"
    Environment = var.environment
    ManagedBy   = "opentofu"
    Services    = "ASL,BuildService,LiteLLM"
  }
}
