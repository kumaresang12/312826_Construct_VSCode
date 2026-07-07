#!/bin/bash
# User data script for ${project_name} services EC2 instance
# Installs Docker, Python 3.11, AWS CLI, Docker Compose
# Environment: ${environment}

set -e
set -x

# Log everything to /var/log/user-data.log
exec > >(tee /var/log/user-data.log)
exec 2>&1

echo "==== Starting user-data script at $(date) ===="

# ── Update system ─────────────────────────────────────────────────────────────
echo "Updating system packages..."
dnf update -y

# ── Install Docker ────────────────────────────────────────────────────────────
echo "Installing Docker..."
dnf install -y docker
systemctl start docker
systemctl enable docker

# Add ec2-user to docker group (allows running docker without sudo)
usermod -aG docker ec2-user

# ── Install Docker Compose ────────────────────────────────────────────────────
echo "Installing Docker Compose..."
DOCKER_COMPOSE_VERSION="v2.29.0"
curl -L "https://github.com/docker/compose/releases/download/$${DOCKER_COMPOSE_VERSION}/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
chmod +x /usr/local/bin/docker-compose
ln -sf /usr/local/bin/docker-compose /usr/bin/docker-compose

# ── Install Python 3.11 ───────────────────────────────────────────────────────
echo "Installing Python 3.11..."
dnf install -y python3.11 python3.11-pip python3.11-devel

# Set Python 3.11 as default
alternatives --install /usr/bin/python3 python3 /usr/bin/python3.11 1
alternatives --set python3 /usr/bin/python3.11

# ── Install Poetry (for ASL) ──────────────────────────────────────────────────
echo "Installing Poetry..."
curl -sSL https://install.python-poetry.org | python3 -
ln -sf /root/.local/bin/poetry /usr/local/bin/poetry

# Make Poetry available for ec2-user
sudo -u ec2-user bash -c "curl -sSL https://install.python-poetry.org | python3 -"
echo 'export PATH="/home/ec2-user/.local/bin:$PATH"' >> /home/ec2-user/.bashrc

# ── Install AWS CLI v2 ────────────────────────────────────────────────────────
echo "Installing AWS CLI v2..."
curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "/tmp/awscliv2.zip"
dnf install -y unzip
unzip /tmp/awscliv2.zip -d /tmp
/tmp/aws/install
rm -rf /tmp/aws /tmp/awscliv2.zip

# ── Install Git ───────────────────────────────────────────────────────────────
echo "Installing Git..."
dnf install -y git

# ── Install system dependencies ──────────────────────────────────────────────
echo "Installing additional dependencies..."
dnf install -y \
  gcc \
  gcc-c++ \
  make \
  openssl-devel \
  bzip2-devel \
  libffi-devel \
  wget \
  jq \
  htop

# ── Setup directories ─────────────────────────────────────────────────────────
echo "Creating service directories..."
mkdir -p /opt/services
mkdir -p /opt/logs
chown -R ec2-user:ec2-user /opt/services /opt/logs

# ── Create helper scripts ─────────────────────────────────────────────────────
echo "Creating helper scripts..."

# Script to check service status
cat > /usr/local/bin/check-services <<'EOF'
#!/bin/bash
echo "=== Docker Services ==="
docker ps

echo ""
echo "=== Systemd Services ==="
systemctl status asl.service --no-pager || echo "ASL not configured"
systemctl status build-service.service --no-pager || echo "Build Service not configured"

echo ""
echo "=== Service Ports ==="
ss -tulpn | grep -E ":(8000|8001|4000)"
EOF
chmod +x /usr/local/bin/check-services

# Script to tail service logs
cat > /usr/local/bin/service-logs <<'EOF'
#!/bin/bash
SERVICE=$${1:-asl}

case $SERVICE in
  asl)
    journalctl -u asl.service -f
    ;;
  build)
    journalctl -u build-service.service -f
    ;;
  litellm)
    docker-compose -f /opt/services/litellm_service/docker-compose.yml logs -f
    ;;
  *)
    echo "Usage: service-logs [asl|build|litellm]"
    exit 1
    ;;
esac
EOF
chmod +x /usr/local/bin/service-logs

# ── Verify installations ──────────────────────────────────────────────────────
echo "Verifying installations..."
docker --version
docker-compose --version
python3 --version
poetry --version
aws --version
git --version

# ── Setup AWS CLI config for ec2-user ────────────────────────────────────────
sudo -u ec2-user mkdir -p /home/ec2-user/.aws
sudo -u ec2-user tee /home/ec2-user/.aws/config > /dev/null <<'EOF'
[default]
region = us-east-2
output = json
EOF

# ── ECR Login helper ──────────────────────────────────────────────────────────
echo "Creating ECR login helper..."
cat > /usr/local/bin/ecr-login <<'EOF'
#!/bin/bash
REGION=$${AWS_REGION:-us-east-2}
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin $ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com
EOF
chmod +x /usr/local/bin/ecr-login

# ── Create MOTD ───────────────────────────────────────────────────────────────
cat > /etc/motd <<'EOF'
================================================================================
  ${project_name} Services Instance (${environment})
================================================================================

Services to be deployed:
  - ASL (Auxiliary Services Layer)     : Port 8000
  - Build Service                      : Port 8001
  - LiteLLM                            : Port 4000 (Docker Compose)

Useful commands:
  check-services     - Check status of all services
  service-logs asl   - Tail ASL logs
  service-logs build - Tail Build Service logs
  service-logs litellm - Tail LiteLLM logs
  ecr-login          - Login to ECR

Service directories:
  /opt/services/     - Application code
  /opt/logs/         - Application logs

Next steps:
  1. Clone repositories to /opt/services/
  2. Configure .env files for each service
  3. Install dependencies and create systemd services
  4. Start services

See deployment guide: infrastructure/environments/dev/PHASE4_DEPLOYMENT.md
================================================================================
EOF

# ── Complete ──────────────────────────────────────────────────────────────────
echo "==== User-data script completed at $(date) ===="
echo "Instance is ready for manual service deployment"
