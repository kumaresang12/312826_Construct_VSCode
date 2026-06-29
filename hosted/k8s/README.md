# Code-Server Kubernetes Manifests

This directory contains Kubernetes manifests to deploy code-server with the Construct extension.

## Files

| File | Description |
|------|-------------|
| `namespace.yaml` | Creates the `code-server` namespace |
| `configmap.yaml` | Configuration for code-server (auth mode, bind address, etc.) |
| `secret.yaml` | Sensitive data (passwords, TLS certs) |
| `pvc.yaml` | Persistent Volume Claims for workspace and extension state |
| `deployment.yaml` | Main deployment configuration |
| `service.yaml` | ClusterIP service exposing port 8080 |
| `ingress.yaml` | Ingress resource for external access |
| `kustomization.yaml` | Kustomize configuration for easy deployment |

## Prerequisites

1. Build and push the Docker image:
   ```bash
   # From the repo root
   npm run package:hosted
   
   # From the hosted/ directory
   docker build -t your-registry/code-server-construct:latest -f Dockerfile.codeserver .
   docker push your-registry/code-server-construct:latest
   ```

2. Update the image in `deployment.yaml` to point to your registry.

3. Update the host in `ingress.yaml` to your domain.

## Deployment

### Using Kustomize (Recommended)

```bash
# Preview the manifests
kubectl kustomize .

# Apply all resources
kubectl apply -k .

# Delete all resources
kubectl delete -k .
```

### Using kubectl directly

```bash
# Apply all manifests
kubectl apply -f namespace.yaml
kubectl apply -f configmap.yaml
kubectl apply -f secret.yaml
kubectl apply -f pvc.yaml
kubectl apply -f deployment.yaml
kubectl apply -f service.yaml
kubectl apply -f ingress.yaml

# Or apply all at once
kubectl apply -f .
```

## Configuration

### Authentication

By default, authentication is disabled (`AUTH=none`). To enable password authentication:

1. Update `configmap.yaml`:
   ```yaml
   data:
     AUTH: "password"
   ```

2. Update `secret.yaml` with your base64-encoded password:
   ```bash
   echo -n 'your-secure-password' | base64
   ```

### TLS/HTTPS

1. Create a TLS secret:
   ```bash
   kubectl create secret tls code-server-tls \
     --cert=path/to/tls.crt \
     --key=path/to/tls.key \
     -n code-server
   ```

2. Uncomment the TLS section in `ingress.yaml`.

### Storage

The manifests create two PVCs:
- `code-server-workspace-pvc` (10Gi) - For workspace files
- `code-server-globalstate-pvc` (1Gi) - For extension state

Adjust the storage size and class as needed for your cluster.

## Accessing Code-Server

After deployment:

1. **Via Ingress**: Access `http://code-server.example.com` (update the host in ingress.yaml)

2. **Via Port-Forward** (for testing):
   ```bash
   kubectl port-forward svc/code-server-service 8080:8080 -n code-server
   ```
   Then access `http://localhost:8080`

## Troubleshooting

```bash
# Check pod status
kubectl get pods -n code-server

# View pod logs
kubectl logs -f deployment/code-server -n code-server

# Describe pod for events
kubectl describe pod -l app=code-server -n code-server

# Access pod shell
kubectl exec -it deployment/code-server -n code-server -- /bin/bash
```
