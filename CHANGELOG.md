# Changelog

## Unreleased

Keep a single silent player during authorized iOS Voice, including before lock and after mute. Eligible Music playback takes priority. The owned Pause shortcut now also applies in the foreground on iOS. Remove the silent MP3 loop on other platforms.

## [0.10.1]

Add bounded private Dropbox source buffering with compatible Music, and optional selected-input capture for Voice’s isolated Add a voice preview. Existing adapters need neither feature.

## [0.10.0]

Move authorized Voice capture, playback, session policy and headset actions into Audio. Voice can join music already playing. Play local files, bounded server Blobs and authenticated FLAC in the main window without a plugin worker. Authenticated streaming requires MediaSource or ManagedMediaSource and currently supports FLAC only. On WebKit, Audio applies speech gain before appending samples. Managed playback disables AirPlay without an alternative source.

## [0.9.0]

Add browser-local device discovery and chat controls. Prepare a direct player without starting capture, stage a microphone before Voice starts, and request a destination on a compatible playing element. Keep authenticated range streaming in its existing isolated scope.

## [0.8.0]

Add an event-driven native playback driver with scoped streaming, seek and queue controls. Retain the player through temporary clock suspension without automatically restarting. Support direct foreground playback without an output provider. Keep the decoded and PCM bindings separate.

## [0.7.0]

Route a primed, seekable audio element through the provider's existing output. Keep gain across browser transport actions and cut the route on interruption or revocation.

## [0.6.0]

Add a one-use stream handoff on an attached output for active transport commands, genuine queue progression and a delivered media Play after Pause. Keep the existing gain and do not cut a playing track on rejected handoffs.

## [0.5.0]

Stream long tracks from a client PCM reader through the existing shared output. Bound queued audio and in-flight reads, keep one gain across chunk boundaries, and cancel obsolete pulls on pause, seek or revocation. Existing whole-buffer and scheduled PCM limits are unchanged.

## [0.4.0]

Use reviewed distribution pins and mutual version checks instead of browser setup. Remove Audio settings. Require the new registration markers and keep playback permissions with the client.

## [0.3.0]

Replace the legacy registration protocol with provider and client ports, explicit per-person browser approval of exact Git revisions, and revocation on loss of either role. Both adapters must support this protocol. No automatic grants carry over.

## [0.2.0]

First public Git release. Optional Voice playback coordination, bounded decoded tracks, and per-client PCM scheduling and gain. No generic client grants by default.
