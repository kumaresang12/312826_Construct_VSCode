NAMESPACE  = adaptive-agents-system
IMAGE_NAME = adaptive-agent-deploy-service
IMAGE_TAG  = latest
HOST_PORT  = 8004

.PHONY: build deploy up forward logs status restart delete

# Build the image directly into Minikube's Docker daemon.
# No registry push needed — imagePullPolicy: Never picks it up immediately.
build:
	eval $$(minikube docker-env) && docker build -t $(IMAGE_NAME):$(IMAGE_TAG) .

# Apply all manifests (idempotent — safe to re-run after config changes).
# Namespace is applied first explicitly; kubectl apply -f k8s/ is alphabetical
# and would otherwise try to create configmap/deployment before the namespace exists.
deploy:
	kubectl apply -f k8s/namespace.yaml
	kubectl apply -f k8s/

# Build image and apply manifests in one step.
up: build deploy

# Port-forward so ASL (running outside the cluster) can reach the deploy-service
# at the same localhost:8004 URL it expects.
forward:
	@echo "Starting resilient port-forward to deploy-service on localhost:$(HOST_PORT)"
	@while true; do \
		kubectl port-forward -n $(NAMESPACE) svc/adaptive-agent-deploy-service $(HOST_PORT):$(HOST_PORT); \
		echo "port-forward disconnected; retrying in 2s..."; \
		sleep 2; \
	done

# Rebuild the image and roll the pod to pick up the new image.
restart: build
	kubectl rollout restart -n $(NAMESPACE) deployment/adaptive-agent-deploy-service
	kubectl rollout status  -n $(NAMESPACE) deployment/adaptive-agent-deploy-service

# Stream logs from the running pod.
logs:
	kubectl logs -n $(NAMESPACE) -f deployment/adaptive-agent-deploy-service

# Show all resources in the system namespace.
status:
	kubectl get all -n $(NAMESPACE)

# Tear down all deploy-service resources. Does not remove the adaptive-agents
# namespace where agent workloads live.
delete:
	kubectl delete -f k8s/
