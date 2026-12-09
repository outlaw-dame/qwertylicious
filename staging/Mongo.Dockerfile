FROM mongo:8.0@sha256:c64925bc6136f6046740ea268a9d0e6a989121bbc4bb788c944520005c368fb6
COPY staging/mongo-start.sh /usr/local/bin/qwerty-mongo
COPY staging/mongo-init.js /usr/local/share/qwerty/mongo-init.js
ENTRYPOINT ["bash", "/usr/local/bin/qwerty-mongo"]
