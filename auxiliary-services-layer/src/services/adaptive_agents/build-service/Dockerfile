FROM python:3.11-slim

# BUILD_TOOL controls which build CLI is installed.
# Must match the tool used in BUILD_CMD_TEMPLATE (set via .env or K8s ConfigMap).
#
#   docker  — Docker CLI via host socket mount (default, local dev + CI)
#   none    — no CLI installed here; SRE extends this image with their tool of choice
#
# Usage:  docker build --build-arg BUILD_TOOL=none .
# For Buildkit/Kaniko: use BUILD_TOOL=none and extend FROM this image in your own Dockerfile.
ARG BUILD_TOOL=docker

# Install base dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl gnupg \
    && rm -rf /var/lib/apt/lists/*

# Install Docker CLI (default path — local dev and docker-based CI)
RUN if [ "$BUILD_TOOL" = "docker" ]; then \
      install -m 0755 -d /etc/apt/keyrings; \
      curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg; \
      chmod a+r /etc/apt/keyrings/docker.gpg; \
      echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian bookworm stable" \
           > /etc/apt/sources.list.d/docker.list; \
      apt-get update && apt-get install -y --no-install-recommends docker-ce-cli; \
      rm -rf /var/lib/apt/lists/*; \
    fi

WORKDIR /app

# Copy requirements and install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code
COPY main.py .

# Expose port
EXPOSE 8003

# Run the service
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8003"]
