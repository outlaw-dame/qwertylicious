# Real backend staging gate

This disposable integration proof builds the pinned real Emissary revision, starts a loopback-only MongoDB replica set, checks an actual transaction, configures EMBED plus a local FILE package, boots Emissary, and checks NodeInfo, sign-in and actual Qwerty assets. It is not the fixture preview. It does not expose a cloud database or prove logged-in rendering, theme selection, federation, or durable production storage.

The upstream demo configuration is used only as a shape; the test replaces its master key and uses synthetic data. The runner database is deliberately unauthenticated and disposable, never suitable for Railway. The server is not publicly exposed by this workflow; no production credentials or real federation peers are supplied.

For a hosted staging environment: authenticated MongoDB replica set with private networking and persistence; stable secrets and owner setup; build-time pinned Qwerty package via FILE adapter rather than mutable GIT fetch; stable hostname, TLS ingress, private setup console, strict proxy trust and controlled federation. Verify theme and outbox selection, login, registration, conversations, Mastodon API, real persistence and restart recovery before opening staging. Keep preview and staging separate. The MongoDB image is a release-line tag, not an immutable digest; pin and review before hosted use.
