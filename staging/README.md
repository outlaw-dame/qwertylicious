# Real backend staging gate

This disposable integration proof builds the pinned real Emissary revision, starts a loopback-only MongoDB replica set, checks an actual transaction, configures EMBED plus a local FILE package, boots Emissary, and checks NodeInfo, sign-in and actual Qwerty assets. It is not the fixture preview. It does not expose a cloud database or prove logged-in rendering, theme selection, federation, or durable production storage.

The upstream demo configuration is used only as a shape; the test replaces its master key and uses synthetic data. The runner database is deliberately unauthenticated and disposable, never suitable for Railway. The server is not publicly exposed by this workflow; no production credentials or real federation peers are supplied.

For a hosted staging environment: authenticated MongoDB replica set with private networking and persistence; stable secrets and owner setup; build-time pinned Qwerty package via FILE adapter rather than mutable GIT fetch; stable hostname, TLS ingress, private setup console, strict proxy trust and controlled federation. Verify theme and outbox selection, login, registration, conversations, Mastodon API, real persistence and restart recovery before opening staging. Keep preview and staging separate. The MongoDB image is a release-line tag, not an immutable digest; pin and review before hosted use.

## Hosted image rehearsal

The new Dockerfiles and compose proof use a keyfile-authenticated single-member replica set, stable domain/master key, separate admin and scoped app credentials, no published Mongo port, non-root Emissary, persistent volumes, and an actual transaction/restart proof. The app account is dbOwner only for the two application databases, not server admin. App role/password drift fails closed; rotation needs an explicit runbook. Run bash staging/prove-hosted.sh on a disposable Docker runner. No cloud credentials required. Hosted use requires the same image checks, a private DNS member hostname, stable secrets, private setup access and separate browser/account acceptance. Never expose the unauthenticated setup console.
