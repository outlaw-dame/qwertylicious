FROM golang:1.27-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init -q && git fetch -q --depth=1 https://github.com/outlaw-dame/emissary.git 16b088c6784dd1b56cf88bf8010a6a2d3fc599ef && git checkout -q --detach FETCH_HEAD
RUN go mod download && CGO_ENABLED=0 go build -trimpath -o /out/emissary server.go
FROM build AS packages
WORKDIR /packages-source
COPY . .
RUN mkdir -p /out/packages && for p in qwerty-*; do test -d "$p"; cp -a "$p" /out/packages/; done
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg jq curl gosu util-linux && rm -rf /var/lib/apt/lists/* && groupadd -g 10001 emissary && useradd -u 10001 -g 10001 -M -d /data emissary
COPY --from=build /out/emissary /usr/local/bin/emissary
COPY --from=packages /out/packages/ /opt/qwerty-packages/
COPY staging/app-start.sh /usr/local/bin/qwerty-start
COPY staging/app-health.sh /usr/local/bin/qwerty-health
COPY staging/owner-bootstrap.sh /usr/local/bin/qwerty-owner-bootstrap
STOPSIGNAL SIGINT
EXPOSE 8080
ENTRYPOINT ["bash", "/usr/local/bin/qwerty-start"]
