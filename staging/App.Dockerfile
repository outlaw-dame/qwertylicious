FROM golang:1.27-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init -q && git fetch -q --depth=1 https://github.com/outlaw-dame/emissary.git 2c03b2ab493c39ff0597244a92ff11ad75ccb804 && git checkout -q --detach FETCH_HEAD
RUN go mod download && CGO_ENABLED=0 go build -trimpath -o /out/emissary server.go
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg jq curl gosu && rm -rf /var/lib/apt/lists/* && groupadd -g 10001 emissary && useradd -u 10001 -g 10001 -M -d /data emissary
COPY --from=build /out/emissary /usr/local/bin/emissary
COPY . /opt/source/
RUN mkdir -p /opt/qwerty-packages && for p in /opt/source/qwerty-*; do test -d "$p"; mv "$p" /opt/qwerty-packages/; done && rm -rf /opt/source
COPY staging/app-start.sh /usr/local/bin/qwerty-start
STOPSIGNAL SIGINT
EXPOSE 8080
ENTRYPOINT ["bash", "/usr/local/bin/qwerty-start"]
