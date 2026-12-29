# Changelog

## [0.4.0]

Use reviewed distribution pins and mutual version checks instead of browser setup. Remove Audio settings. Require the new registration markers and keep playback permissions with the client.

## [0.3.0]

Replace the legacy registration protocol with provider and client ports, explicit per-person browser approval of exact Git revisions, and revocation on loss of either role. Both adapters must support this protocol. No automatic grants carry over.

## [0.2.0]

First public Git release. Optional Voice playback coordination, bounded decoded tracks, and per-client PCM scheduling and gain. No generic client grants by default.
