# Node.js 26.15.1 or later and npm bundle the programs. A bundle runs on every
# platform. Only an image has an architecture, by default that of the Docker server.
ARCH ?= $(shell $(DOCKER) version --format '{{.Server.Arch}}')
DEMO_PORT ?= 4780
NPM ?= npm
DOCKER ?= docker
WORKER_IMAGE ?= sacty-v2-worker:dev
# npm writes this file at the end of an installation.
MODULES = node_modules/.package-lock.json
WEB_BIN = .tools/web/node_modules/.bin
WEB_JS = docker/*.mjs docker/review/*.mjs examples/manager/*.mjs examples/stock/src/*.mjs examples/stock/test/*.mjs .tools/web/*.mjs .tools/web/smoke/*.mjs
WEB_SOURCES = $(WEB_JS) .tools/web/package.json .tools/web/.oxlintrc.json

.PHONY: build worker image images demo-image contract-image service-image service-test-image demo-setup demo fmt \
	check quality ci test images-script-test oidc-script-test web-tools web-check local-test ui-test review-cycle-test learning-test \
	integration publisher-test discovery-test manager-test container-test handover-test storage-test socket-test \
	npm-image-test dist dist-check dist-demo-test proxy-test proxy-docker-test proxy-kubernetes-test proxy-console-test

# The tests share Docker, bin and the demo repository.
.NOTPARALLEL:

$(MODULES): package-lock.json package.json $(wildcard apps/*/package.json packages/*/package.json)
	$(NPM) ci --ignore-scripts --no-audit --no-fund
	touch $@

# Every program in bin/, and the console in apps/web/out/ as static files.
build: $(MODULES)
	$(NPM) run build

# Only the program inside the work images.
worker: $(MODULES)
	$(NPM) run build --workspace apps/runtime

image: worker
	$(DOCKER) build --platform linux/$(ARCH) --target worker -t "$(WORKER_IMAGE)" -f docker/Dockerfile .

# Build and check sacty-base and the five language images. The script reads the
# variables in docker/images/README.md from the environment. Make also passes on
# those given on its command line, such as IMAGE_TAG=test.
images:
	sh scripts/images.sh build
	sh scripts/images.sh check

demo-image: worker
	$(DOCKER) build --platform linux/$(ARCH) --target demo -t sacty-v2-demo:dev -f docker/Dockerfile .

service-image: build
	$(DOCKER) build --platform linux/$(ARCH) --target service -t sacty-v2-service:dev -f docker/Dockerfile .

service-test-image: service-image
	$(DOCKER) build --platform linux/$(ARCH) --target service-test -t sacty-v2-service-test:dev -f docker/Dockerfile .

contract-image: image
	$(DOCKER) build --platform linux/$(ARCH) --build-arg WORKER_IMAGE="$(WORKER_IMAGE)" -t sacty-v2-contract:dev -f docker/Dockerfile.test .

demo-setup: build demo-image
	sh scripts/demo.sh check

demo: demo-setup
	sh scripts/demo.sh serve -listen 127.0.0.1:$(DEMO_PORT)

# The source and the ready-to-use archive with their checksums in dist/. They are
# built from the committed files alone, in a directory of their own, and checked
# before they replace earlier ones. Nothing is published.
dist: $(MODULES)
	node_modules/.bin/tsx scripts/release/pack.ts

# Check the archives in dist/ again without building them.
dist-check: $(MODULES)
	node_modules/.bin/tsx scripts/release/check.ts

# The first use from the ready-to-use archive alone. Needs Docker and jq.
dist-demo-test:
	sh scripts/release/test-demo.sh

test: $(MODULES)
	$(NPM) test

# Registered operations and Credential Proxy. Only synthetic data and an isolated kind cluster.
proxy-test: $(MODULES)
	node --import tsx --test scripts/credential-proxy/tests/*.test.ts

proxy-docker-test: worker
	sh scripts/credential-proxy/demo/check.sh docker

proxy-console-test: demo-setup web-tools
	SACTY_PROBE_UI=1 sh scripts/credential-proxy/demo/check.sh docker

proxy-kubernetes-test: worker
	sh scripts/credential-proxy/demo/check.sh kind

# The script tests use stand-ins and need no Docker daemon.
images-script-test:
	sh scripts/test-images.sh

oidc-script-test:
	sh scripts/oidc/test.sh

quality: images-script-test oidc-script-test $(MODULES)
	$(NPM) run check

# Local edits are built as they are. CI builds and checks the committed source
# once, inside dist, including the programs from the ready-to-use archive.
check: quality
	$(NPM) run build
	$(NPM) run verify:bundle

ci: quality web-check dist

storage-test: demo-setup
	sh scripts/test-storage.sh

socket-test: service-image
	sh scripts/test-sockets.sh

integration: publisher-test discovery-test manager-test container-test

publisher-test: image
	sh scripts/test-docker-github.sh "$(WORKER_IMAGE)"

discovery-test: image
	sh scripts/test-discovery.sh "$(WORKER_IMAGE)"

manager-test: demo-setup
	sh scripts/test-manager.sh

# Run only the tests that read one of these variables in their own body. The
# others need no container and belong to check.
container-test: demo-setup contract-image
	sh scripts/test-runtime-home.sh sacty-v2-contract:dev
	SACTY_TEST_DOCKER=1 SACTY_TEST_CLI=1 sh scripts/selected-tests.sh 'SACTY_TEST_(DOCKER|CLI|KUBE_CONTEXT|OOM)'

# One request changes sides in both directions, stops, and goes on after a kill.
# The CLIs are real, their model API is synthetic. Not a part of integration yet.
handover-test: build contract-image
	sh scripts/test-handover.sh

# WORKER_IMAGE has to exist already. Building it here would replace the tag of
# the image under test. The script removes its own uniquely named image.
npm-image-test:
	sh scripts/test-npm-image.sh "$(WORKER_IMAGE)" "sacty-v2-npm-test:$$(date +%s)-$$$$"

web-tools: .tools/web/node_modules/.installed

.tools/web/node_modules/.installed: .tools/web/package-lock.json .tools/web/package.json
	$(NPM) ci --prefix .tools/web --ignore-scripts --no-audit --no-fund
	touch $@

web-check: web-tools
	$(WEB_BIN)/prettier --check $(WEB_SOURCES)
	$(WEB_BIN)/oxlint --report-unused-disable-directives --max-warnings=0 --config .tools/web/.oxlintrc.json $(WEB_JS)
	node --test .tools/web/review.test.mjs .tools/web/smoke.test.mjs

# Run all three with one build and a single setup of the demo.
local-test: ui-test review-cycle-test learning-test

ui-test: demo-setup web-tools
	node .tools/web/smoke.mjs
	node .tools/web/development.mjs
	node .tools/web/automation.mjs
	node .tools/web/bundles.mjs
	node .tools/web/staffing.mjs
	node .tools/web/audit.mjs

# A person answers, sends back, approves again and applies the patch. The agent
# is synthetic and nothing is published.
review-cycle-test: demo-setup
	sh scripts/test-review-cycle.sh

# An inspection leads to a delivered repair, and a decision to a lesson. The
# agent is synthetic and nothing is published.
learning-test: demo-setup
	sh scripts/test-learning.sh

fmt: $(MODULES) web-tools
	$(NPM) run format
	$(WEB_BIN)/prettier --write $(WEB_SOURCES)
