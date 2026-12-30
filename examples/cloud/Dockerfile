# Non-secret, revisioned project configuration. Keep credentials out of this directory.
ARG SERVICE_IMAGE=sacty-v2-service:dev
FROM ${SERVICE_IMAGE}
COPY --chmod=0444 sacty-v2.yaml /etc/sacty-v2.yaml
