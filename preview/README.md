# Protected fixture preview

This is a non-production demo, with in-memory synthetic data. Never provide real account credentials or live tokens. No database or federation. The fixture listens on loopback only; Caddy requires HTTP Basic authentication except /healthz. Railway supplies TLS. Set PREVIEW_PASSWORD to a randomly generated password of at least 24 characters in Railway Variables; username is preview. Rotate the password by changing that variable and redeploying. Do not expose port 8777. Use one replica; state resets on restart. The pinned sibling revisions are in Dockerfile; update them deliberately after compatibility tests. Base image tags are release-line tags, not immutable digests.

Routes: / opens the preview navigation hub; /onboarding opens the static prototype; /entry, /episode, /calendar, /editorjs, /@author, /@photographer and /@columnist provide fixture views. SSE is passed through without buffering. No real authentication, federation, or persistent messaging is demonstrated.

Local smoke test: docker build -t qwerty-preview . ; docker run --rm -e PREVIEW_PASSWORD -p 127.0.0.1:8080:8080 qwerty-preview (export a random password first). Run preview/smoke.sh with BASE_URL and PREVIEW_PASSWORD set.

The smoke test also requires an authenticated SSE control event and a subsequent live data event through Caddy before the connection closes.
