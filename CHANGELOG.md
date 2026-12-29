# Changelog

## [0.5.0]

Stream long tracks from a client PCM reader through the existing shared output. Bound queued audio and in-flight reads, keep one gain across chunk boundaries, and cancel obsolete pulls on pause, seek or revocation. Existing whole-buffer and scheduled PCM limits are unchanged.

## [0.4.0]

Use reviewed distribution pins and mutual version checks instead of browser setup. Remove Audio settings. Require the new registration markers and keep playback permissions with the client.

## [0.3.0]

Replace the legacy registration protocol with provider and client ports, explicit per-person browser approval of exact Git revisions, and revocation on loss of either role. Both adapters must support this protocol. No automatic grants carry over.

## [0.2.0]

First public Git release. Optional Voice playback coordination, bounded decoded tracks, and per-client PCM scheduling and gain. No generic client grants by default.
