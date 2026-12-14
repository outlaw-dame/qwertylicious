FROM golang:1.27.5-bookworm AS build
ENV GOTOOLCHAIN=local
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init -q && git fetch -q --depth=1 https://github.com/outlaw-dame/emissary.git 25457bc7ecd9a896a78d4dbe126d9b7ead55abca && git checkout -q --detach FETCH_HEAD
RUN go mod download && go mod verify && CGO_ENABLED=0 go build -mod=readonly -trimpath -o /out/emissary server.go \
    && go version -m /out/emissary \
    && test "$(go version -m /out/emissary | awk 'NR == 1 {print $2}')" = "go$(awk '$1 == "go" {print $2; exit}' go.mod)" \
    && git diff --exit-code -- go.mod go.sum
FROM build AS packages
WORKDIR /packages-source
COPY . .
RUN mkdir -p /out/packages && for p in qwerty-*; do test -d "$p"; cp -a "$p" /out/packages/; done
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg jq curl gosu util-linux && rm -rf /var/lib/apt/lists/* && groupadd -g 10001 emissary && useradd -u 10001 -g 10001 -M -d /data emissary
COPY --from=build /out/emissary /usr/local/bin/emissary
COPY --from=packages /out/packages/ /opt/qwerty-packages/
COPY staging/app-start.sh /usr/local/bin/qwerty-start
COPY staging/app-config.sh /usr/local/bin/qwerty-config
COPY staging/app-health.sh /usr/local/bin/qwerty-health
COPY staging/owner-bootstrap.sh /usr/local/bin/qwerty-owner-bootstrap
STOPSIGNAL SIGINT
EXPOSE 8080
ENTRYPOINT ["bash", "/usr/local/bin/qwerty-start"]
