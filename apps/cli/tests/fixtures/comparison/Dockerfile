# Only for tests/comparison.test.ts. The runtime and the example agent are those
# of the demo image, and nothing is downloaded.
FROM sacty-v2-demo:dev
COPY --chmod=0755 agent.mjs /opt/comparison/codex
COPY --chmod=0755 probe.mjs /opt/comparison/probe.mjs
ENV PATH="/opt/comparison:${PATH}"
