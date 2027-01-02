# Language images on top of sacty-base (the worker target in docker/Dockerfile).
# Toolchains come from their official images. Each digest pins a multi-platform
# index, which resolves the architecture. The tag only documents the version, so
# change both together.
#
# The worker passes only PATH from the image environment to a check. Do not rely
# on any other ENV value here.
ARG SACTY_BASE_IMAGE=sacty-base:dev
ARG JAVA_IMAGE=maven:3.9-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320
ARG GO_IMAGE=golang:1.26@sha256:32e4116251cf38ec753a68834050bf4c973d3fd6678ffc02a0d932d1bcd4b0f3
ARG PYTHON_IMAGE=python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7

FROM ${JAVA_IMAGE} AS java-toolchain
FROM ${GO_IMAGE} AS go-toolchain
FROM ${PYTHON_IMAGE} AS python-toolchain

# Node.js and npm are part of sacty-base. Add what native addons need to build.
FROM ${SACTY_BASE_IMAGE} AS nodejs
USER root
RUN apt-get update && apt-get install -y --no-install-recommends g++ make python3 \
  && rm -rf /var/lib/apt/lists/*
USER 1000:1000

FROM nodejs AS nodejs-playwright
USER root
# Use the project's Playwright version. A release only accepts its own browser build.
ARG PLAYWRIGHT_VERSION=1.66.1
ARG PLAYWRIGHT_DOWNLOAD_HOST
COPY --chmod=0755 sacty-playwright /usr/local/bin/sacty-playwright
RUN npm install --global --no-fund --no-audit "@playwright/test@${PLAYWRIGHT_VERSION}" \
  && npm cache clean --force \
  && sacty-playwright playwright install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/*
USER 1000:1000

FROM ${SACTY_BASE_IMAGE} AS java
USER root
COPY --from=java-toolchain /opt/java/openjdk /opt/java/openjdk
COPY --from=java-toolchain /usr/share/maven /usr/share/maven
COPY java/ /usr/local/share/sacty/java/
ENV PATH=/opt/java/openjdk/bin:${PATH}
# Maven downloads even its standard plugins, and Surefire selects the runner for
# JUnit only when there is a test to run. So run one, and keep what it needed.
RUN ln -s /usr/share/maven/bin/mvn /usr/local/bin/mvn \
  && cp -R /usr/local/share/sacty/java /tmp/seed \
  && cd /tmp/seed \
  && MAVEN_SKIP_RC=1 mvn --batch-mode --strict-checksums -Dmaven.repo.local=/opt/maven-repository test \
  && cd / \
  && rm -rf /tmp/seed \
  && chmod -R a+rX /opt/maven-repository /usr/local/share/sacty
# Java reads the home directory from the account instead of HOME. That one is
# read-only in a worker, so point Maven at the private home of each run. It also
# reads the repository above, but never writes to it. Maven needs 3.9 for that.
RUN printf '%s\n' \
    'MAVEN_OPTS="-Duser.home=$HOME ${MAVEN_OPTS:-}"' \
    'MAVEN_ARGS="-Dmaven.repo.local.tail=/opt/maven-repository ${MAVEN_ARGS:-}"' > /etc/mavenrc
USER 1000:1000

FROM ${SACTY_BASE_IMAGE} AS go
USER root
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev make \
  && rm -rf /var/lib/apt/lists/*
COPY --from=go-toolchain /usr/local/go /usr/local/go
# Never download another toolchain during a check. go.env works without ENV.
RUN sed -i 's/^GOTOOLCHAIN=.*/GOTOOLCHAIN=local/' /usr/local/go/go.env
ENV PATH=/usr/local/go/bin:${PATH}
USER 1000:1000

# Python links to system libraries. PYTHON_IMAGE and the parent of sacty-base
# must use the same Debian release.
FROM ${SACTY_BASE_IMAGE} AS python
USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
    libbz2-1.0 libexpat1 libffi8 libgdbm6 liblzma5 libncursesw6 libreadline8 \
    libsqlite3-0 libssl3 libuuid1 tzdata zlib1g \
  && rm -rf /var/lib/apt/lists/*
COPY --from=python-toolchain /usr/local/ /usr/local/
RUN ldconfig && python3 --version
USER 1000:1000
