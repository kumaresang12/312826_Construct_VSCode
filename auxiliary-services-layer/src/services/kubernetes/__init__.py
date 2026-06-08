"""Kubernetes integration for adaptive agent deployment.

Provides utilities for managing agent lifecycle in Kubernetes (Minikube):
- Docker build using Minikube's Docker
- Kubernetes resource creation (Deployments, Services, ConfigMaps, Secrets)
- Health checking and port-forwarding
- Pod status monitoring
"""
