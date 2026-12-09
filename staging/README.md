# Real backend staging gate

This disposable integration proof builds the pinned real Emissary revision, starts a loopback-only MongoDB replica set, checks an actual transaction, configures EMBED plus a local FILE package, boots Emissary, and checks NodeInfo, sign-in and actual Qwerty assets. It is not the fixture preview. It does not expose a cloud database or prove logged-in rendering, theme selection, federation, or durable production storage.

The upstream demo configuration is used only as a shape; the test replaces its master key and uses synthetic data. The runner database is deliberately unauthenticated and disposable, never suitable for Railway. The server is not publicly exposed by this workflow; no production credentials or real federation peers are supplied.

For a hosted staging environment: authenticated MongoDB replica set with private networking and persistence; stable secrets and owner setup; build-time pinned Qwerty package via FILE adapter rather than mutable GIT fetch; stable hostname, TLS ingress, private setup console, strict proxy trust and controlled federation. Verify theme and outbox selection, login, registration, conversations, Mastodon API, real persistence and restart recovery before opening staging. Keep preview and staging separate. The hosted MongoDB image is digest-pinned; review future digest updates.

## Hosted image rehearsal

The new Dockerfiles and compose proof use a keyfile-authenticated single-member replica set, stable domain/master key, separate admin and scoped app credentials, no published Mongo port, non-root Emissary, persistent volumes, and an actual transaction/restart proof. The app account has readWrite and dbAdmin only for the two application databases, without user-administration or server-admin privileges. The proof checks that it cannot create users even in its own database or read unrelated databases. App role/password drift fails closed; rotation needs an explicit runbook. Run bash staging/prove-hosted.sh on a disposable Docker runner. No cloud credentials required. Hosted use requires the same image checks, a private DNS member hostname, stable secrets, private setup access and separate browser/account acceptance. Never expose the unauthenticated setup console.

Database initialization uses a pre-topology hello probe, not a primary-dependent readiness check. Compose readiness requires bootstrap completion plus authenticated primary verification. The proof starts the database before building the app; failure diagnostics retain initial and phase/error messages without exposing credentials.

Hosted containers deliberately set createOwner=false. Do not use Emissary's localhost demo password or automatic demo-owner creation. Owner provisioning is separate and must occur through the isolated native setup workflow. The authenticated replica-set startup passed; an HTTP 421 from the app indicated domain registration failure. The previous config used a hyphenated invalid username and automatic demo-owner creation; removing that path and retaining full bounded app diagnostics is required before hosted qualification.

## Integration revision
The app image and real-backend workflow pin the merged setup security commit f2162d630b25c67157f84d0baecc8b95e6d67e4c. The Mongo image uses the manifest digest observed in the successful CI pull. Application image copies only packaged Qwerty directories from a build stage; repository and test sources do not enter runtime layers. Private staging remains distinct from public release; independent review and hosted acceptance remain release gates.
