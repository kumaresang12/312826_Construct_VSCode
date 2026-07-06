# Infrastructure (OpenTofu)

This folder contains the OpenTofu code that provisions the AWS infrastructure for the
adaptive-agents system. It is written for someone who has **not** run this code before,
including exactly which AWS permissions are required and why one earlier attempt failed.

## 1. What this builds

Region: **us-east-2**. Sizing: cheap/dev-spike (not production-grade — single NAT gateway,
small node group).

```
                                   AWS Account (us-east-2)
                                   ┌─────────────────────────────────────────────┐
                                   │  VPC (10.0.0.0/16)                          │
                                   │   ├─ public subnets  (NAT, ALB in future)   │
                                   │   └─ private subnets (EKS nodes)            │
                                   │                                             │
                                   │   EKS cluster                              │
                                   │    ├─ namespace: adaptive-agents-system    │
                                   │    │    └─ deploy-service ServiceAccount   │
                                   │    │       (IRSA → IAM role, ECR read)     │
                                   │    └─ namespace: adaptive-agents           │
                                   │         └─ agent pods (Deploy Service can  │
                                   │            create/update/delete here only) │
                                   └─────────────────────────────────────────────┘
```

- **Networking**: VPC with public + private subnets across 2 AZs, one shared NAT gateway.
- **EKS**: a managed Kubernetes cluster with one node group (`t3.medium`, 1–3 nodes) that
  will host the Deploy Service and agent workloads.
- **deploy-service-rbac**: creates the two namespaces (`adaptive-agents-system`,
  `adaptive-agents`), the `deploy-service` Kubernetes ServiceAccount, an IAM role it can
  assume via IRSA (currently just read-only ECR access), and a Role/RoleBinding that lets
  Deploy Service manage pods/services/configmaps/secrets/deployments/replicasets/ingresses
  **only inside the `adaptive-agents` namespace** — it has no access to any other namespace.

**Not built yet** (future phases, intentionally out of scope for this PR):
- ECR repository resources
- EC2 instance + IAM for ASL, Build Service, and LiteLLM (these stay on EC2, not EKS)
- The actual Deploy Service application `Deployment`/`Service` (the container workload
  itself) — today this repo only creates the *cluster and namespace/RBAC scaffolding* it
  will run in.

## 2. Folder layout

```
infrastructure/
├── bootstrap/                 # One-time: creates the S3 bucket + DynamoDB table
│                               # that hold OpenTofu's remote state. Run once ever
│                               # per AWS account, before anything else.
├── modules/
│   ├── networking/             # VPC, subnets, NAT gateway
│   ├── eks/                    # EKS cluster + node group
│   └── deploy-service-rbac/    # Namespaces, IRSA role, RBAC for Deploy Service
└── environments/
    └── dev/                    # Wires the modules above together for the "dev" env
        ├── backend.tf          # Points at the S3/DynamoDB state backend from bootstrap
        ├── providers.tf        # AWS + Kubernetes provider config
        ├── variables.tf
        ├── main.tf
        └── outputs.tf
```

If a second environment (e.g. `staging`) is ever needed, copy `environments/dev/` to
`environments/staging/` and adjust variables — the `modules/` are shared and don't change.

## 3. Prerequisites

1. **OpenTofu** ≥ 1.6 (developed/tested against 1.12.3):
   ```
   brew install opentofu
   tofu version
   ```
2. **AWS CLI v2**, already configured with SSO/credentials for this account.
3. **AWS credentials with sufficient permissions** — see section 4, this is the part that
   blocked the previous attempt.
4. Network access to `registry.opentofu.org` (to download the `aws` and `kubernetes`
   providers) and to the GitHub-hosted `terraform-aws-modules/vpc/aws` and
   `terraform-aws-modules/eks/aws` modules.

## 4. Required AWS permissions (important)

The infrastructure was first attempted under a `Developer` IAM role
(`assumed-role/Developer/...`), which does **not** have enough permissions. Two failures
were hit:

- `tofu apply` in `bootstrap/` failed with `AccessDenied` on `s3:CreateBucket` and
  `dynamodb:CreateTable`.
- The `environments/dev` apply was never reached because the state backend it depends on
  couldn't be created.

Whoever runs this needs an IAM identity (role or user) with at least:

| Purpose | Permissions needed |
|---|---|
| State backend (`bootstrap/`) | `s3:CreateBucket`, `s3:PutBucketVersioning`, `s3:PutEncryptionConfiguration`, `s3:PutBucketPublicAccessBlock`, `dynamodb:CreateTable`, `dynamodb:DescribeTable` |
| Networking (`modules/networking`) | Standard VPC permissions: create/describe/tag VPC, subnets, route tables, internet gateway, NAT gateway, EIP |
| EKS (`modules/eks`) | `eks:CreateCluster`, `eks:DescribeCluster`, `eks:CreateNodegroup`, `eks:*` (cluster/nodegroup lifecycle), `iam:CreateRole`/`iam:AttachRolePolicy`/`iam:CreateOpenIDConnectProvider` (for the cluster's own IAM roles and the OIDC provider that IRSA depends on), `ec2:*` for the underlying node instances/security groups |
| Deploy Service RBAC (`modules/deploy-service-rbac`) | `iam:CreateRole`, `iam:PutRolePolicy` (for the Deploy Service IRSA role); Kubernetes-side permissions (namespaces, ServiceAccounts, Roles, RoleBindings) are authorized via the EKS cluster's own auth once the cluster exists, not separate AWS IAM permissions |

If your organization has a broader role like `Administrator`, `PowerUser`, or a dedicated
Terraform/infra-automation role, use that instead of `Developer`. If in doubt, run
`tofu plan` first (it's read-only-ish and will surface `AccessDenied` errors without
changing anything) before attempting `tofu apply`.

## 5. A quirk with `aws sso`/custom credential setups

If your `~/.aws/config` uses a non-standard credential mechanism (for example, a custom
`login_session` key backed by an internal SSO plugin) rather than plain
`aws configure sso` or static keys, the AWS CLI v2 may understand it but **OpenTofu's AWS
provider will not** — you'll see an error like:

```
No valid credential sources found
failed to refresh cached credentials, no EC2 IMDS role found
```

Workaround: export standard environment-variable credentials before running any `tofu`
command:

```bash
eval "$(aws configure export-credentials --format env)"
tofu plan
```

This needs to be re-run whenever the exported session expires. If your normal
`aws sso login` / standard profile setup already works with `aws sts get-caller-identity`,
you likely won't hit this at all.

## 6. Run order

### Step 1 — Bootstrap the state backend (once per AWS account, ever)

```bash
cd infrastructure/bootstrap
tofu init
tofu plan
tofu apply
```

This creates:
- S3 bucket `construct-tofu-state-dev` (versioned, encrypted, public access blocked)
- DynamoDB table `construct-tofu-locks-dev` (prevents two people running `tofu apply`
  at the same time)

**Skip this step if that bucket and table already exist** — check first with:
```bash
aws s3 ls | grep construct-tofu-state-dev
aws dynamodb describe-table --table-name construct-tofu-locks-dev
```

### Step 2 — Provision the dev environment (VPC, EKS, namespaces/RBAC)

```bash
cd infrastructure/environments/dev
tofu init
tofu plan
tofu apply
```

This takes a while — EKS cluster creation alone typically takes 10–15 minutes.

### Step 3 — Confirm it worked

```bash
tofu output
```

You should see:

| Output | What it's for |
|---|---|
| `vpc_id`, `private_subnet_ids`, `public_subnet_ids` | The networking layer, referenced by future EC2/ECR work |
| `eks_cluster_name`, `eks_cluster_endpoint` | Identify/connect to the cluster |
| `eks_oidc_provider_arn` | Used internally for IRSA; informational |
| `deploy_service_namespace` (`adaptive-agents-system`), `agents_namespace` (`adaptive-agents`) | Confirms the namespace split was created |
| `deploy_service_iam_role_arn` | The IAM role the Deploy Service ServiceAccount assumes for ECR access |
| `configure_kubectl_command` | An `aws eks update-kubeconfig ...` command — see the warning below before running it |

## 7. Do not run `kubectl apply` against this cluster

The Deploy Service repo already has hand-written Kubernetes YAML at
`auxiliary-services-layer/src/services/adaptive_agents/deploy-service/k8s_EKS/base/`
(`namespace-system.yaml`, `namespace-agents.yaml`, `serviceaccount.yaml`,
`rbac-agents-manager.yaml`). Those files describe **the same objects** that
`modules/deploy-service-rbac` now creates via OpenTofu.

Two tools managing the same live object (identified by kind + namespace + name inside the
cluster, not by which repo/folder the config lives in) causes drift and can cause
`tofu apply`/`tofu destroy` to fight with `kubectl apply -k`.

**The agreed rule for this cluster: only run `tofu`/`tofu apply`-family commands against
it. Never run `kubectl apply` (including `kubectl apply -k`) here.** The YAML files above
are kept only as a design reference / for local Minikube use, not for this EKS cluster.
If that ever changes, the Terraform-managed namespace/RBAC resources need to be reconciled
with (or removed in favor of) the Kustomize YAML first — don't run both against the same
cluster without resolving that.

## 8. Tearing down

To destroy everything created by Step 2 (leaves the state backend from Step 1 intact):
```bash
cd infrastructure/environments/dev
tofu destroy
```
Only destroy the `bootstrap/` state backend (`tofu destroy` in `infrastructure/bootstrap`)
if you're certain no environment still depends on it — doing so deletes the state file
history for everything else.

## 9. Notes on files not committed

`.terraform/` directories, `*.tfstate`/`*.tfstate.*`, and `*.tfplan` files are local,
generated, and environment/machine-specific (some contain provider binaries or state that
may include sensitive values) — they're excluded via `.gitignore` and should never be
pushed. Only the `.tf` source files and `.terraform.lock.hcl` (provider version lock)
belong in git.
