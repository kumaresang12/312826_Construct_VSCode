FROM python:3.11-slim

WORKDIR /app

# kubectl — needed for all K8s operations
RUN apt-get update && apt-get install -y curl && \
    ARCH=$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/') && \
    curl -LO "https://dl.k8s.io/release/$(curl -Ls https://dl.k8s.io/release/stable.txt)/bin/linux/${ARCH}/kubectl" && \
    install -o root -g root -m 0755 kubectl /usr/local/bin/kubectl && \
    rm kubectl && \
    apt-get remove -y curl && apt-get autoclean && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY main.py .
COPY manifests.py .
COPY backends/ ./backends/
COPY scripts/ ./scripts/
COPY k8s_templates/ ./k8s_templates/

# Ensure shell scripts are executable inside the image.
RUN chmod +x scripts/local/*.sh scripts/eks/*.sh

EXPOSE 8004

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8004"]
