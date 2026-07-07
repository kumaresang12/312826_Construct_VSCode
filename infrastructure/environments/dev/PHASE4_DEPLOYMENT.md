# Phase 4: EC2 Services Infrastructure & Deployment

**Status**: Ready to apply  
**Date**: July 7, 2026  
**Region**: us-east-2  
**Environment**: sandbox

---

## Summary

Phase 4 creates EC2 infrastructure for ASL, Build Service, and LiteLLM, then deploys them as native applications.

**What gets created:**
- EC2 instance (t3.medium, private subnet)
- IAM role with ECR, S3, CloudWatch permissions
- Security groups (VPC traffic, SSH, outbound internet)
- User-data script installs: Docker, Python 3.11, Poetry, AWS CLI, Docker Compose

**Services to deploy (manual):**
- **ASL** (Auxiliary Services Layer): Port 8000
- **Build Service**: Port 8001  
- **LiteLLM**: Port 4000 (Docker Compose with PostgreSQL)

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│  VPC (10.0.0.0/16)                                               │
│                                                                  │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │  Private Subnet (us-east-2a)                               │ │
│  │                                                            │ │
│  │  ┌───────────────────────────────────────────────────────┐│ │
│  │  │  EC2 Instance (t3.medium)                             ││ │
│  │  │  Private IP: 10.0.X.X                                 ││ │
│  │  │                                                       ││ │
│  │  │  Systemd Services:                                    ││ │
│  │  │  ├─ ASL (port 8000)                                   ││ │
│  │  │  └─ Build Service (port 8001)                         ││ │
│  │  │                                                       ││ │
│  │  │  Docker Compose:                                      ││ │
│  │  │  └─ LiteLLM + PostgreSQL (port 4000)                  ││ │
│  │  └───────────────────────────────────────────────────────┘│ │
│  │                                                            │ │
│  │  EKS Nodes (also in private subnet)                       │ │
│  └────────────────────────────────────────────────────────────┘ │
│                                                                  │
│  Flow: ASL → Build Service → ECR                                │
│        ASL → Deploy Service (in EKS) → Agent Pods               │
└──────────────────────────────────────────────────────────────────┘
```

---

## Prerequisites

Before applying Phase 4, ensure:
- ✅ Phase 1 complete (S3 state backend)
- ✅ Phase 2 complete (VPC, EKS, RBAC)
- ✅ Phase 3 complete (ECR repositories)
- ✅ **SSH key pair created** (if you want SSH access)

### Create SSH Key Pair (Optional but Recommended)

```bash
# Create key pair in AWS
aws ec2 create-key-pair \
  --key-name construct-services-sandbox \
  --region us-east-2 \
  --query 'KeyMaterial' \
  --output text > ~/.ssh/construct-services-sandbox.pem

# Set permissions
chmod 400 ~/.ssh/construct-services-sandbox.pem
```

---

## Step 1: Configure Variables

Edit `infrastructure/environments/dev/variables.tf` or override on command line:

```bash
# If you created SSH key above
export TF_VAR_ssh_key_name="construct-services-sandbox"

# Or set in variables.tf:
# variable "ssh_key_name" {
#   default = "construct-services-sandbox"
# }
```

---

## Step 2: Apply Infrastructure

```bash
cd /Users/raksha.ramkumar/Desktop/312826_Construct_VSCode/infrastructure/environments/dev

# Refresh AWS credentials
aws login
eval "$(aws configure export-credentials --format env)"

# Initialize (downloads new module)
tofu init

# Preview changes
tofu plan

# Apply (creates EC2 instance, ~3 minutes)
tofu apply
```

**What gets created:**
- 1 EC2 instance
- 1 security group
- 1 IAM role + instance profile
- User-data script runs automatically (Docker, Python, AWS CLI installed)

---

## Step 3: Access the EC2 Instance

The instance is in a **private subnet** (no direct internet access). Three options to connect:

### **Option A: AWS Systems Manager Session Manager (Recommended)**

No SSH key needed, most secure:

```bash
# Install Session Manager plugin (one-time)
brew install --cask session-manager-plugin

# Connect to instance
INSTANCE_ID=$(tofu output -raw services_instance_id)
aws ssm start-session --target $INSTANCE_ID --region us-east-2
```

### **Option B: SSH via Bastion (if you have one)**

If your organization provides a bastion host:

```bash
INSTANCE_IP=$(tofu output -raw services_instance_private_ip)
ssh -i ~/.ssh/construct-services-sandbox.pem \
    -J ec2-user@bastion-host \
    ec2-user@$INSTANCE_IP
```

### **Option C: Temporary Public Access (Dev Only, Not Secure)**

If you need quick access and don't have SSM/bastion:

1. **Move instance to public subnet** (requires OpenTofu change - not recommended)
2. **Or use SSM** (recommended)

---

## Step 4: Verify Instance Setup

Once connected:

```bash
# Check installations
docker --version
docker-compose --version
python3 --version
poetry --version
aws --version

# Check helper scripts
check-services  # Shows service status
ecr-login       # Login to ECR

# Check user-data script completed
tail -f /var/log/user-data.log
```

User-data takes ~3-5 minutes to complete. Look for "User-data script completed" at the end.

---

## Step 5: Deploy Services

### **5.1 Clone Repositories**

```bash
cd /opt/services

# Clone main repo (ASL + Build Service)
sudo git clone https://github.com/your-org/312826_Construct_VSCode.git
sudo chown -R ec2-user:ec2-user 312826_Construct_VSCode

# Clone Integration Hub repo (LiteLLM)
sudo git clone https://github.com/your-org/312826_Integration-Hub.git
sudo chown -R ec2-user:ec2-user 312826_Integration-Hub
```

---

### **5.2 Deploy ASL (Port 8000)**

```bash
cd /opt/services/312826_Construct_VSCode/auxiliary-services-layer

# Install dependencies
poetry install

# Create .env file
cp src/app/.env.example src/app/.env
nano src/app/.env  # Edit configuration

# Test run (optional)
poetry run uvicorn app.main:app --host 0.0.0.0 --port 8000

# Create systemd service
sudo tee /etc/systemd/system/asl.service > /dev/null <<EOF
[Unit]
Description=Auxiliary Services Layer (ASL)
After=network.target

[Service]
Type=simple
User=ec2-user
WorkingDirectory=/opt/services/312826_Construct_VSCode/auxiliary-services-layer
ExecStart=/home/ec2-user/.local/bin/poetry run uvicorn app.main:app --host 0.0.0.0 --port 8000
Restart=always
RestartSec=10
Environment="PATH=/home/ec2-user/.local/bin:/usr/local/bin:/usr/bin"

[Install]
WantedBy=multi-user.target
EOF

# Start service
sudo systemctl daemon-reload
sudo systemctl enable asl.service
sudo systemctl start asl.service

# Check status
sudo systemctl status asl.service
service-logs asl  # Tail logs
```

---

### **5.3 Deploy Build Service (Port 8001)**

```bash
cd /opt/services/312826_Construct_VSCode/auxiliary-services-layer/src/services/adaptive_agents/build-service

# Create virtual environment
python3 -m venv venv
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Create .env file
cp .env.example .env
nano .env  # Set BUILD_MODE=docker, AWS_REGION=us-east-2

# Login to ECR
ecr-login

# Test run (optional)
uvicorn main:app --host 0.0.0.0 --port 8001

# Create systemd service
sudo tee /etc/systemd/system/build-service.service > /dev/null <<EOF
[Unit]
Description=Adaptive Agent Build Service
After=network.target docker.service
Requires=docker.service

[Service]
Type=simple
User=ec2-user
WorkingDirectory=/opt/services/312826_Construct_VSCode/auxiliary-services-layer/src/services/adaptive_agents/build-service
ExecStart=/opt/services/312826_Construct_VSCode/auxiliary-services-layer/src/services/adaptive_agents/build-service/venv/bin/uvicorn main:app --host 0.0.0.0 --port 8001
Restart=always
RestartSec=10
Environment="BUILD_MODE=docker"
Environment="AWS_REGION=us-east-2"

[Install]
WantedBy=multi-user.target
EOF

# Start service
sudo systemctl daemon-reload
sudo systemctl enable build-service.service
sudo systemctl start build-service.service

# Check status
sudo systemctl status build-service.service
service-logs build  # Tail logs
```

---

### **5.4 Deploy LiteLLM (Port 4000)**

```bash
cd /opt/services/312826_Integration-Hub/src/reinvention_ai_integration_hub/services/litellm_service

# Create .env file
cp .env.example .env
nano .env  # Add LLM API keys (OPENAI_API_KEY, ANTHROPIC_API_KEY, etc.)

# Start services
docker-compose up -d

# Check status
docker-compose ps
docker-compose logs -f

# Access LiteLLM UI
# http://<instance-private-ip>:4000
# Username: admin, Password: admin123 (from .env)
```

---

## Step 6: Verify Services

```bash
# Check all services running
check-services

# Test endpoints (from within VPC or via port forwarding)
curl http://localhost:8000/health    # ASL
curl http://localhost:8001/health    # Build Service
curl http://localhost:4000/health    # LiteLLM
```

---

## Outputs

After `tofu apply`:

```bash
tofu output
```

You'll see:

| Output | Purpose |
|--------|---------|
| `services_instance_id` | EC2 instance ID |
| `services_instance_private_ip` | Instance private IP |
| `service_urls` | Internal URLs for ASL, Build Service, LiteLLM |
| `services_ssh_command` | SSH command (if key configured) |

---

## Service URLs (Internal, from within VPC)

```
ASL:           http://<instance-private-ip>:8000
Build Service: http://<instance-private-ip>:8001
LiteLLM:       http://<instance-private-ip>:4000
Deploy Service: http://<deploy-service-k8s-service>:8004 (in EKS)
```

---

## Troubleshooting

### **Instance not accessible via SSM**

Ensure SSM agent is running:
```bash
sudo systemctl status amazon-ssm-agent
```

If missing, install:
```bash
sudo yum install -y amazon-ssm-agent
sudo systemctl enable amazon-ssm-agent
sudo systemctl start amazon-ssm-agent
```

### **User-data script didn't run**

Check logs:
```bash
tail -f /var/log/user-data.log
```

### **Docker permission denied**

Logout and login again (ec2-user was added to docker group):
```bash
exit
# Reconnect
```

### **Services won't start**

Check logs:
```bash
journalctl -u asl.service -n 50
journalctl -u build-service.service -n 50
docker-compose logs
```

---

## Next Steps

### **Phase 5: Deploy Deploy-Service to EKS**

1. Build deploy-service Docker image
2. Push to ECR
3. Deploy to EKS (`adaptive-agents-system` namespace)
4. Configure ingress/service

### **Phase 6: Test End-to-End Flow**

```
1. POST /v1/adaptive-agents/create → ASL
2. ASL generates agent code → S3
3. POST /build → Build Service
4. Build Service builds image → ECR
5. POST /deploy → Deploy Service (EKS)
6. Deploy Service creates agent pod → EKS
7. Agent pod running and accessible
```

---

## Cost Estimate (Sandbox)

| Resource | Cost |
|----------|------|
| EC2 t3.medium (730 hrs) | ~$30/month |
| EBS volume (50GB gp3) | ~$4/month |
| Data transfer (minimal) | ~$1/month |
| **Total** | **~$35/month** |

Combined with EKS from Phase 2: **~$170-230/month total**

---

## Security Notes

- ✅ Instance in private subnet (no direct internet)
- ✅ Security group limits inbound to VPC only
- ✅ IAM role instead of hardcoded credentials
- ✅ IMDSv2 enforced
- ✅ EBS encryption enabled
- ⚠️ SSH access wide open (0.0.0.0/0) - restrict to your IP in production

**For production**: Use SSM Session Manager instead of SSH, restrict security groups, enable CloudWatch monitoring.

---

**Phase 4 Ready!** Apply infrastructure, then deploy services.
