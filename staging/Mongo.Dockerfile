FROM mongo:8.0
COPY staging/mongo-start.sh /usr/local/bin/qwerty-mongo
COPY staging/mongo-init.js /usr/local/share/qwerty/mongo-init.js
ENTRYPOINT ["bash", "/usr/local/bin/qwerty-mongo"]
