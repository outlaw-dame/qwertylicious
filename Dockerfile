FROM golang:1.24-bookworm AS renderer
WORKDIR /src
COPY tests/playwright/render/ ./
RUN CGO_ENABLED=0 go build -trimpath -o /out/render .

FROM node:24-bookworm-slim AS assets
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN set -eu; mkdir -p /opt/emissary /opt/qwerty-apps; \
    git init -q /tmp/emissary; git -C /tmp/emissary fetch -q --depth=1 https://github.com/outlaw-dame/emissary.git 2c03b2ab493c39ff0597244a92ff11ad75ccb804; \
    git -C /tmp/emissary archive FETCH_HEAD _embed/templates | tar -x -C /opt/emissary; \
    git init -q /tmp/apps; git -C /tmp/apps fetch -q --depth=1 https://github.com/outlaw-dame/qwerty-apps.git d8061e25752d632c66503ac272e302593095b322; \
    git -C /tmp/apps archive FETCH_HEAD pwa | tar -x -C /opt/qwerty-apps; \
    test -f /opt/qwerty-apps/pwa/Onboarding.dc.html; rm -rf /tmp/emissary /tmp/apps
WORKDIR /opt/qwertylicious/tests/playwright
COPY tests/playwright/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM caddy:2.10 AS proxy
FROM node:24-bookworm-slim
COPY --from=proxy /usr/bin/caddy /usr/local/bin/caddy
COPY --from=renderer /out/render /usr/local/bin/qwerty-render
COPY --from=assets /opt/emissary /opt/emissary
COPY --from=assets /opt/qwerty-apps/pwa /opt/onboarding
COPY --from=assets /opt/qwertylicious/tests/playwright/node_modules /opt/qwertylicious/tests/playwright/node_modules
COPY . /opt/qwertylicious
WORKDIR /opt/qwertylicious
ENV QWERTY_RENDERER=/usr/local/bin/qwerty-render EMISSARY_DIR=/opt/emissary PORT=8080
USER node
EXPOSE 8080
ENTRYPOINT ["bash", "/opt/qwertylicious/preview/start.sh"]
