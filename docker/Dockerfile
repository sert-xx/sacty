# The Makefile bundles the programs first. A bundle is one file for Node.js that
# contains its dependencies and runs on every platform, so no stage compiles or
# installs them. Files that change often are copied last to keep the cache.

# Multi-platform index pins the same Node release for amd64 and arm64.
ARG BASE_IMAGE=node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
# A mirror must keep the same layout. The checksums below still apply.
ARG GH_RELEASES=https://github.com/cli/cli/releases/download
FROM ${BASE_IMAGE} AS base
USER root
WORKDIR /tmp
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/sacty-runtime"]

# The program inside every work image, and its fixed entry points.
FROM scratch AS runtime
COPY --chmod=0755 bin/sacty-runtime /usr/local/lib/sacty/runtime.mjs
COPY --chmod=0755 docker/sacty-runtime docker/sacty-github /usr/local/bin/
# The published manager contract starts the program by this name.
COPY --chmod=0755 docker/sacty-runtime /usr/local/bin/kouba-worker

# Offline demonstration: the CLI is a deterministic fixture. The test runner,
# container boundary, state transitions and Git patch are real. Nothing but the
# base image is downloaded for it.
FROM base AS demo
COPY --chmod=0755 docker/demo-cli.mjs /usr/local/bin/claude
COPY --chmod=0755 docker/demo-cli.mjs /usr/local/bin/codex
COPY --from=runtime /usr/local/ /usr/local/

FROM base AS gh-amd64
ARG GH_RELEASES
ADD --checksum=sha256:bb766f710eef8ede859c18578c72c327597cd4c8a85b06001b1f3843c6019386 ${GH_RELEASES}/v2.102.0/gh_2.102.0_linux_amd64.tar.gz /tmp/gh.tar.gz
FROM base AS gh-arm64
ARG GH_RELEASES
ADD --checksum=sha256:7862c86c72f43df3a2d93ddde6f473285b4e2af61b494849846827e513ef6484 ${GH_RELEASES}/v2.102.0/gh_2.102.0_linux_arm64.tar.gz /tmp/gh.tar.gz
FROM gh-${TARGETARCH} AS github-cli
USER root
RUN tar -xzf /tmp/gh.tar.gz --strip-components=2 --wildcards '*/bin/gh'

# The two executables come from Google's cloud-sdk apt index (596.0.2).
# The service uses application default credentials without an embedded key.
FROM base AS kube-amd64
ADD --checksum=sha256:0b9ba140d0b945c061f5414c0e7997db5d3fdc4824c1f8631a3deb2bd0c41e07 https://packages.cloud.google.com/apt/pool/cloud-sdk/kubectl_1:596.0.2-0_amd64_b11bac97588bcfab95e18df8943090bd.deb /tmp/kubectl.deb
ADD --checksum=sha256:e9306e9e96889020a8df4967e05b06b2307b66906fafb53a341954d21999b9b2 https://packages.cloud.google.com/apt/pool/cloud-sdk/google-cloud-cli-gke-gcloud-auth-plugin_596.0.2-0_amd64_1506194543422a0e53082ce3e198ec53.deb /tmp/plugin.deb
FROM base AS kube-arm64
ADD --checksum=sha256:e81a7316e23c242b8d1314075802cb042f5640caea34943b27c79b93ee509ba4 https://packages.cloud.google.com/apt/pool/cloud-sdk/kubectl_1:596.0.2-0_arm64_f5e28fa1b5374e37c6398a913084b2f4.deb /tmp/kubectl.deb
ADD --checksum=sha256:f65c4de981f081d47df4e1b85c54a2db7c4662791da8c8719e9d7d92b7040724 https://packages.cloud.google.com/apt/pool/cloud-sdk/google-cloud-cli-gke-gcloud-auth-plugin_596.0.2-0_arm64_1bb4e2cdfa3cc0bb60c5e714d1e0978e.deb /tmp/plugin.deb
FROM kube-${TARGETARCH} AS kube-cli
USER root
RUN dpkg-deb -x /tmp/kubectl.deb /out && dpkg-deb -x /tmp/plugin.deb /out

# The command line, the control process with its console, and the manager. A Pod
# that replaces the entry point can start any of them behind /usr/bin/tini too.
FROM base AS service
USER root
# Git starts ssh for a repository with an SSH URL. The operator provides the agent
# and /etc/ssh/ssh_known_hosts. The image contains neither keys nor known hosts.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates openssh-client tini \
  && rm -rf /var/lib/apt/lists/*
COPY --from=github-cli --chmod=0755 /tmp/gh /usr/local/bin/gh
ARG KUBECTL_MINOR=1.37
COPY --from=kube-cli /out/usr/lib/google-cloud-sdk/bin/kubectl.${KUBECTL_MINOR} /usr/local/bin/kubectl
COPY --from=kube-cli /out/usr/lib/google-cloud-sdk/bin/gke-gcloud-auth-plugin /usr/local/bin/
# The unprivileged user has to read the console, whatever its mode was outside.
COPY apps/web/out/ /usr/local/share/sacty-v2/web/
RUN chmod -R a+rX /usr/local/share/sacty-v2
COPY --chmod=0755 bin/sacty-v2 bin/sacty-control bin/sacty-manager /usr/local/bin/
ENV HOME=/tmp/sacty SACTY_V2_WEB_ROOT=/usr/local/share/sacty-v2/web
USER 1000:1000
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/sacty-v2"]

FROM service AS service-test
COPY --chown=1000:1000 examples/stock/ /tmp/stock/
RUN git -C /tmp/stock init -q --template= -b feat/issue-1-demo \
  && git -C /tmp/stock add -- src/stock.mjs test/stock.test.mjs \
  && git -C /tmp/stock -c user.name='Sacty v2 Test' -c user.email=test@example.invalid commit -qm 'test: 在庫の合成サンプル' -m 'Co-authored-by: Codex <codex@openai.com>' \
  && git -C /tmp/stock branch main HEAD

FROM base AS worker
USER root
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep tini \
  && rm -rf /var/lib/apt/lists/*
# Declared here, so that another version does not repeat the step above.
ARG CODEX_VERSION=0.180.0
ARG CLAUDE_VERSION=2.1.358
RUN --mount=type=cache,target=/root/.npm \
  npm install --global --no-fund --no-audit --cache=/root/.npm \
    "@openai/codex@${CODEX_VERSION}" "@anthropic-ai/claude-code@${CLAUDE_VERSION}"
COPY --from=github-cli --chmod=0755 /tmp/gh /usr/local/bin/gh
# A private extraction (umask 077) leaves the modules and their references owner-only.
COPY docker/review/*.mjs /usr/local/lib/sacty/review/
COPY packages/system/package.json /usr/local/lib/packages/system/package.json
COPY packages/system/src/outbound.ts /usr/local/lib/packages/system/src/outbound.ts
COPY assets/review/ /usr/local/lib/assets/review/
RUN chmod -R a+rX /usr/local/lib/sacty/review /usr/local/lib/assets/review /usr/local/lib/packages/system
USER 1000:1000
# Native builds exercise all executables. A cross-build can install a
# working CLI that cannot start under the builder's user-mode emulator.
ARG BUILDARCH
ARG TARGETARCH
RUN set -eu; \
  test -x /usr/local/bin/codex; test -x /usr/local/bin/claude; test -x /usr/bin/tini; \
  if [ "$BUILDARCH" = "$TARGETARCH" ]; then \
    codex --version; claude --version; gh --version; \
    node /usr/local/lib/sacty/review/cli.mjs --help >/dev/null; \
    node --input-type=module -e "import { skills } from '/usr/local/lib/sacty/review/viewpoints.mjs'; skills(undefined, ['C-1'])"; \
  else \
    npm ls --global --offline --depth=0 "@openai/codex@${CODEX_VERSION}" "@anthropic-ai/claude-code@${CLAUDE_VERSION}"; \
    echo "Cross-built for $TARGETARCH. Run the CLI smoke tests on the target host." >&2; \
  fi
COPY --from=runtime /usr/local/ /usr/local/
