# These objects mirror what already exists as hand-written YAML in
# auxiliary-services-layer/.../deploy-service/k8s_EKS/base/
# (namespace-system.yaml, namespace-agents.yaml, serviceaccount.yaml,
# rbac-agents-manager.yaml). Managing them here means those YAML files
# should be removed from the Kustomize `resources:` list, otherwise both
# OpenTofu and `kubectl apply -k` will fight over the same objects.

resource "kubernetes_namespace" "system" {
  metadata {
    name = var.system_namespace
    labels = {
      environment                 = var.environment
      "app.kubernetes.io/part-of" = "adaptive-agents"
    }
  }
}

resource "kubernetes_namespace" "agents" {
  metadata {
    name = var.agents_namespace
    labels = {
      environment                 = var.environment
      "app.kubernetes.io/part-of" = "adaptive-agents"
    }
  }
}

# IRSA: lets the Deploy Service pod call AWS APIs (e.g. verifying an image
# exists in ECR before deploying it) without static AWS keys in a Secret.
# Trust policy: only this exact ServiceAccount (namespace + name) can assume
# this role — enforced by the "sub" condition below.
data "aws_iam_policy_document" "deploy_service_irsa_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [var.oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${var.oidc_provider_issuer_url}:sub"
      values   = ["system:serviceaccount:${var.system_namespace}:${var.deploy_service_account_name}"]
    }

    condition {
      test     = "StringEquals"
      variable = "${var.oidc_provider_issuer_url}:aud"
      values   = ["sts.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "deploy_service" {
  name               = "construct-deploy-service-${var.environment}"
  assume_role_policy = data.aws_iam_policy_document.deploy_service_irsa_trust.json
}

# Starting point only: read-only ECR access so Deploy Service can verify an
# image reference exists before applying manifests that reference it.
# Tighten `Resource` to a specific repository ARN once that exists.
resource "aws_iam_role_policy" "deploy_service_ecr_read" {
  name = "ecr-read"
  role = aws_iam_role.deploy_service.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "ecr:DescribeImages",
        "ecr:DescribeRepositories",
        "ecr:BatchGetImage",
        "ecr:GetAuthorizationToken",
      ]
      Resource = "*"
    }]
  })
}

resource "kubernetes_service_account" "deploy_service" {
  metadata {
    name      = var.deploy_service_account_name
    namespace = kubernetes_namespace.system.metadata[0].name
    annotations = {
      "eks.amazonaws.com/role-arn" = aws_iam_role.deploy_service.arn
    }
  }
}

# Mirrors rbac-agents-manager.yaml exactly: Deploy Service can manage
# workloads in the agents namespace only — no access to any other namespace.
resource "kubernetes_role" "agent_manager" {
  metadata {
    name      = "deploy-service-agent-manager"
    namespace = kubernetes_namespace.agents.metadata[0].name
  }

  rule {
    api_groups = [""]
    resources  = ["pods", "services", "configmaps", "secrets", "events"]
    verbs      = ["get", "list", "watch", "create", "update", "patch", "delete"]
  }

  rule {
    api_groups = ["apps"]
    resources  = ["deployments", "replicasets"]
    verbs      = ["get", "list", "watch", "create", "update", "patch", "delete"]
  }

  rule {
    api_groups = ["networking.k8s.io"]
    resources  = ["ingresses"]
    verbs      = ["get", "list", "watch", "create", "update", "patch", "delete"]
  }
}

resource "kubernetes_role_binding" "agent_manager" {
  metadata {
    name      = "deploy-service-agent-manager-binding"
    namespace = kubernetes_namespace.agents.metadata[0].name
  }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role.agent_manager.metadata[0].name
  }

  subject {
    kind      = "ServiceAccount"
    name      = kubernetes_service_account.deploy_service.metadata[0].name
    namespace = kubernetes_namespace.system.metadata[0].name
  }
}
