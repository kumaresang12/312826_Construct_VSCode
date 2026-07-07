# Phase 2: Core Infrastructure Overview

**Status**: ✅ Completed  
**Date**: July 7, 2026  
**Region**: us-east-2  
**Environment**: sandbox

---

## Summary

Phase 2 created the foundational AWS infrastructure for the adaptive-agents system:
- **Networking**: VPC with public/private subnets across 2 availability zones
- **Compute**: EKS (Kubernetes) cluster with managed node group
- **Security**: IAM roles, security groups, RBAC for service isolation
- **Kubernetes**: Namespaces and permissions for deploy-service

**Total resources created**: ~35-40 (VPC, EKS, IAM, Kubernetes resources)

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│  VPC: vpc-07125da4bad71eb19 (10.0.0.0/16)                               │
│                                                                          │
│  ┌─────────────────────────────┐  ┌─────────────────────────────┐      │
│  │  Public Subnet (AZ-a)       │  │  Public Subnet (AZ-b)       │      │
│  │  subnet-0b218b1c265da1dfa   │  │  subnet-0a22be4bf7685953b   │      │
│  │  - NAT Gateway              │  │                             │      │
│  │  - Internet Gateway access  │  │                             │      │
│  └─────────────────────────────┘  └─────────────────────────────┘      │
│                                                                          │
│  ┌─────────────────────────────┐  ┌─────────────────────────────┐      │
│  │  Private Subnet (AZ-a)      │  │  Private Subnet (AZ-b)      │      │
│  │  subnet-0f4278d7df86dc9ea   │  │  subnet-0fa361940056a68f7   │      │
│  │  - EKS Worker Nodes         │  │  - EKS Worker Nodes         │      │
│  │  - NAT for outbound         │  │  - NAT for outbound         │      │
│  └─────────────────────────────┘  └─────────────────────────────┘      │
│                                                                          │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │  EKS Cluster: construct-agents-sandbox                            │  │
│  │  Endpoint: https://81184BDA64...gr7.us-east-2.eks.amazonaws.com  │  │
│  │                                                                   │  │
│  │  ┌─────────────────────────────────────────────────────────┐    │  │
│  │  │  Namespace: adaptive-agents-system                       │    │  │
│  │  │  - deploy-service (will be deployed here)                │    │  │
│  │  │  - ServiceAccount with IRSA → IAM role for ECR access    │    │  │
│  │  └─────────────────────────────────────────────────────────┘    │  │
│  │                                                                   │  │
│  │  ┌─────────────────────────────────────────────────────────┐    │  │
│  │  │  Namespace: adaptive-agents                              │    │  │
│  │  │  - Agent pods (deployed dynamically by deploy-service)   │    │  │
│  │  │  - Deploy-service has RBAC to manage resources here      │    │  │
│  │  └─────────────────────────────────────────────────────────┘    │  │
│  │                                                                   │  │
│  │  Node Group: t3.medium, 1-3 nodes (autoscaling)                  │  │
│  └───────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Resources Created

### **1. Networking Layer** (`modules/networking`)

| Resource | ID/Name | Purpose |
|----------|---------|---------|
| VPC | `vpc-07125da4bad71eb19` | Isolated network (10.0.0.0/16) |
| Public Subnets (2) | subnet-0b218b1c..., subnet-0a22be4b... | NAT gateway, future ALB |
| Private Subnets (2) | subnet-0f4278d7..., subnet-0fa36194... | EKS worker nodes |
| Internet Gateway | igw-* | Public subnet internet access |
| NAT Gateway (1) | nat-* | Private subnet outbound access |
| Route Tables | rtb-* | Traffic routing rules |

**Design decisions:**
- 2 AZs for high availability
- 1 shared NAT gateway (cost optimization for dev/sandbox)
- Private subnets for security (EKS nodes not directly accessible)

---

### **2. EKS Cluster** (`modules/eks`)

| Component | Details |
|-----------|---------|
| **Cluster Name** | `construct-agents-sandbox` |
| **Kubernetes Version** | 1.31 |
| **Endpoint** | `https://81184BDA64D3C400F28A599358A387E9.gr7.us-east-2.eks.amazonaws.com` |
| **Node Group** | t3.medium, 1-3 nodes, autoscaling enabled |
| **OIDC Provider** | Configured for IRSA (IAM Roles for Service Accounts) |

**Cluster IAM Roles:**
- **Cluster Role**: EKS service role for managing cluster
- **Node Role**: EC2 role for worker nodes (ECR pull, CloudWatch logs, etc.)

---

### **3. Deploy Service RBAC** (`modules/deploy-service-rbac`)

#### **Namespaces:**
- **`adaptive-agents-system`**: Deploy-service itself runs here
- **`adaptive-agents`**: Agent pods are deployed here

#### **ServiceAccount:**
- **Name**: `deploy-service`
- **Namespace**: `adaptive-agents-system`
- **IRSA IAM Role**: `arn:aws:iam::787673060237:role/construct-deploy-service-sandbox`
- **Permissions**: Read-only ECR access (to pull agent images)

#### **RBAC (Role + RoleBinding):**
- **Deploy-service can manage** (in `adaptive-agents` namespace only):
  - Pods, Services, ConfigMaps, Secrets
  - Deployments, ReplicaSets
  - Ingresses

- **Deploy-service CANNOT manage**:
  - Resources in other namespaces
  - Cluster-level resources (Nodes, PersistentVolumes, etc.)
  - Resources in `adaptive-agents-system` namespace (its own namespace)

**Security principle**: Least privilege - deploy-service can only create/manage agent workloads, nothing else.

---

## Key Outputs

| Output | Value | Usage |
|--------|-------|-------|
| `vpc_id` | vpc-07125da4bad71eb19 | Reference for EC2 instances (Phase 4) |
| `public_subnet_ids` | subnet-0b218b1c..., subnet-0a22be4b... | Place public-facing resources (future ALB) |
| `private_subnet_ids` | subnet-0f4278d7..., subnet-0fa36194... | Place EC2 instances for ASL/Build Service |
| `eks_cluster_name` | construct-agents-sandbox | Connect to cluster, deploy workloads |
| `eks_cluster_endpoint` | https://81184BDA64... | Kubernetes API server endpoint |
| `deploy_service_iam_role_arn` | arn:aws:iam::.../construct-deploy-service-sandbox | Annotate ServiceAccount in deploy-service Deployment |
| `deploy_service_namespace` | adaptive-agents-system | Where to deploy deploy-service |
| `agents_namespace` | adaptive-agents | Where deploy-service deploys agent pods |
| `configure_kubectl_command` | aws eks update-kubeconfig... | Connect kubectl to this cluster |

---

## How Components Work Together

### **1. Deploy-Service Workflow**

```
User → ASL (create endpoint) → Build Service → ECR
                                     ↓
                    Deploy-Service (EKS) ← ECR image URI
                                     ↓
                         Agent Pod (in adaptive-agents namespace)
```

**Deploy-service responsibilities:**
1. Receives deployment request from ASL (via REST API)
2. Generates Kubernetes manifests (Deployment, Service, ConfigMap)
3. Uses kubectl (via Python Kubernetes client) to create resources
4. Uses IRSA to authenticate (no static credentials needed)
5. Pulls agent image from ECR (using IAM role permissions)
6. Deploys agent to `adaptive-agents` namespace
7. Returns agent URL to ASL

---

### **2. Network Traffic Flow**

**Inbound (future Phase 5):**
```
Internet → ALB (in public subnets) → EKS Service/Ingress → Agent Pod
```

**Outbound (agent → external services):**
```
Agent Pod → NAT Gateway (in public subnet) → Internet Gateway → External API
```

**Internal (within VPC):**
```
Agent Pod ↔ Deploy-Service (ClusterIP service, internal DNS)
EC2 (ASL) → EKS Ingress/ALB → Deploy-Service
```

---

### **3. Security Boundaries**

**Network isolation:**
- EKS nodes in private subnets (no direct internet access)
- Security groups restrict traffic between components

**IAM/RBAC isolation:**
- Deploy-service ServiceAccount can only manage `adaptive-agents` namespace
- Deploy-service IAM role has read-only ECR access (cannot push/delete images)
- Cluster admin access via EKS Access Entries (not aws-auth ConfigMap)

**Image integrity:**
- ECR images scanned for vulnerabilities (future: enable image scanning)
- Only build-service can push to ECR (future: IAM policy enforcement)

---

## What This Enables

✅ **Deploy-service can now be deployed** to EKS (Phase 4)  
✅ **Agent pods can be dynamically created** in `adaptive-agents` namespace  
✅ **EC2 instances can be placed** in private subnets (Phase 4)  
✅ **ECR repositories can be created** and referenced (Phase 3)  
✅ **Kubernetes RBAC enforces** service isolation  

---

## Next Steps

### **Phase 3: ECR Repositories** (5 minutes)
- Create 2 ECR repositories:
  1. `adaptive-agents/agents` - for dynamically built agent images
  2. `adaptive-agents/deploy-service` - for deploy-service container
- Build and push deploy-service image to ECR

### **Phase 4: EC2 Instances** (15 minutes)
- Provision EC2 instance(s) in private subnets
- Deploy ASL, Build Service, LiteLLM as native Python apps
- Configure security groups for service communication

### **Phase 5: Deploy Services** (varies)
- Deploy deploy-service to EKS (`adaptive-agents-system` namespace)
- Test end-to-end flow: create → build → deploy agent
- Configure monitoring and logging

---

## Maintenance Notes

### **Costs (estimated for sandbox environment):**
- EKS cluster: ~$73/month (control plane)
- EC2 nodes (t3.medium × 1-3): ~$30-90/month
- NAT Gateway: ~$32/month + data transfer
- **Total**: ~$135-195/month

### **Scaling:**
- Node group autoscales between 1-3 nodes based on pod resource requests
- To increase capacity: adjust node group min/max in `modules/eks/main.tf`

### **Updating Kubernetes version:**
- Check available versions: `aws eks describe-addon-versions --region us-east-2`
- Update in `modules/eks/main.tf`, run `tofu plan`, `tofu apply`
- Update node group AMI after cluster update

### **Adding users to cluster:**
```bash
aws eks create-access-entry \
  --cluster-name construct-agents-sandbox \
  --region us-east-2 \
  --principal-arn arn:aws:iam::ACCOUNT_ID:role/ROLE_NAME

aws eks associate-access-policy \
  --cluster-name construct-agents-sandbox \
  --region us-east-2 \
  --principal-arn arn:aws:iam::ACCOUNT_ID:role/ROLE_NAME \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy \
  --access-scope type=cluster
```

---

## Verification Commands

```bash
# Verify VPC and subnets
aws ec2 describe-vpcs --vpc-ids vpc-07125da4bad71eb19 --region us-east-2
aws ec2 describe-subnets --filters "Name=vpc-id,Values=vpc-07125da4bad71eb19" --region us-east-2

# Verify EKS cluster
aws eks describe-cluster --name construct-agents-sandbox --region us-east-2

# Verify node group
aws eks describe-nodegroup \
  --cluster-name construct-agents-sandbox \
  --nodegroup-name <nodegroup-name> \
  --region us-east-2

# Connect kubectl
aws eks update-kubeconfig --region us-east-2 --name construct-agents-sandbox

# Verify namespaces
kubectl get namespaces

# Verify RBAC
kubectl get serviceaccount -n adaptive-agents-system
kubectl get role,rolebinding -n adaptive-agents
kubectl describe role -n adaptive-agents
```

---

## Troubleshooting

### **Issue: kubectl "Unauthorized" errors**

**Cause**: Your IAM identity not added to cluster access list

**Fix**:
```bash
aws eks create-access-entry \
  --cluster-name construct-agents-sandbox \
  --region us-east-2 \
  --principal-arn arn:aws:iam::787673060237:role/Admin

aws eks associate-access-policy \
  --cluster-name construct-agents-sandbox \
  --region us-east-2 \
  --principal-arn arn:aws:iam::787673060237:role/Admin \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy \
  --access-scope type=cluster
```

---

### **Issue: Nodes not joining cluster**

**Check**:
```bash
kubectl get nodes
aws ec2 describe-instances --filters "Name=tag:eks:cluster-name,Values=construct-agents-sandbox" --region us-east-2
```

**Common causes**:
- Security group blocking kubelet communication
- IAM role trust policy misconfigured
- Subnet routing issues

---

### **Issue: Pods can't pull ECR images**

**Verify IRSA setup**:
```bash
kubectl get sa deploy-service -n adaptive-agents-system -o yaml | grep eks.amazonaws.com/role-arn
aws iam get-role --role-name construct-deploy-service-sandbox
```

**Check ECR permissions** on the IAM role.

---

**Phase 2 Complete!** 🎉

Ready for Phase 3 (ECR repositories).
