# Pi Roam Audio

An optional, page-local playback mixer for [Pi Roam](https://github.com/earendil-works/pi). It lets approved plugins share the playback context opened by a compatible [Voice fork](https://github.com/anulman/pi-roam-voice). It is not a music player. Installing it alone produces no sound, settings panel or new controls.

## Install from GitHub

Tested against Pi Roam 1.12.0. Use **Plugins → Add plugin** with `https://github.com/anulman/pi-roam-audio@` followed by the **full 40-character commit SHA** approved by the Voice fork. The fork checks the HTTPS source and commit. A tag, branch, unpinned URL or different commit is not sufficient.

To look up the release commit, run:

```sh
git ls-remote https://github.com/anulman/pi-roam-audio refs/tags/v0.2.0
```

Check the result against the approved commit in the Voice fork before installing. For the CLI, set `AUDIO_SHA` to that full commit and run:

```sh
pi-roam plugin install "https://github.com/anulman/pi-roam-audio@${AUDIO_SHA:?Set AUDIO_SHA first}"
```

Review the source before installing and follow Pi Roam’s prompts to apply it. This is a Git distribution, not an npm release.

- Stock Voice does not provide the required output hook. The Voice build must support `badlogic.voice.output-participant` v1 and recognize this Git source. A folder install or differently named fork has a different contributor identity.
- There is no public Music client in this release. The file adapter only selects a single untyped `anulman.music` contributor. Other contributors do not receive playback access. No generic PCM clients are approved by default.
- Contributor names are Pi Roam source identities, not plugin titles or manifest names. They do not authenticate a revision. Plugins share a trusted page; install only code you trust.

## Playback lifecycle

No server, worker, microphone, storage, network, audio session requests or new audio contexts. Voice owns capture, echo cancellation and the playback context. Clients own user permission and transport. Ordinary Voice playback is independent when no client is available.

In a visible trusted Voice start, the coordinator checks the client's opt-in token and lets it prepare synchronously. Voice offers its output only after opening the mic. A hidden page, cancellation, changed token or ten-second wait invalidates pending preparation. A live lease exposes one decoded track at a time, not the context or its nodes. No media or IDs enter the registry. The client revokes on identity, permission or library changes and preflights encoded bytes before decoding. The coordinator checks a 32 MiB encoded limit, one decode in flight and 64 MiB stereo-or-mono decoded limit. This is not a memory sandbox: browser decoding precedes the decoded limit.

Track controls are start, position, pause, 20% ducking and disposal. A brief visibility-related suspension can wait passively up to 12 seconds for the same clock. For WebKit’s `interrupted` context state, this requires the same explicitly active `play-and-record` session or an active `playback` session with the same Voice-owned intentional-mute signal from `attach(context, mutedPlayback?)`, no paused Media Session, and an interruption within 1 second of hiding or 150 ms of returning. Revocation of that signal, session interruption, route loss or playhead drift ends that hold. No automatic resume. Explicit Voice unblock discards a suspended track first. Leaving Voice, revocation, unloading, pagehide and context closure detach the client; manual playback or queue restoration belongs to the client. Mute and barge-in do not close output.

## Position and seeking

`SharedTrack.duration` and `position()` use seconds from decoded audio and the playback clock, not a wall timer or speaker latency estimate. Seek while playing by pausing the current source, then calling `play(offset, ...)` on that track with a finite offset in `[0, duration)`. Gain stays attached and late ends from replaced sources are ignored. While paused, store the new cue in the client; start only on resume. Let the client choose its end-of-track policy. Pi Audio never writes Media Session state.

## Contracts

`pi-audio/contract.web` exports v1 `AudioClients` and `AudioReady`. A client contributes only to the former. The latter reports a compatible Voice participant selection, not permission, active playback or audibility. Only Voice’s participant handle exposes the optional `attached()` lifetime signal, after client acceptance. Revocation aborts it synchronously; a pending gesture, rejected offer or stale handle has no signal. It identifies an attached output lease, not a playing track. Voice independently serves `badlogic.voice.output-participant` v1. No mandatory cross-plugin installs.

## Development

Use Node 26.15.1 with Bun on PATH. Run `npm ci --ignore-scripts`, `npm run check`, `npm test` and `npm run test:tear`. The optional synthetic `test/browser-mixer.mjs` check also needs Playwright, esbuild and Chromium. See [third-party notices](THIRD-PARTY-NOTICES.md) and [MIT license](LICENSE).

## Headless mixer

Generic clients use the same playback lanes as the finite-file adapter. `SharedTrack.gain?(level)` adds smoothed gain control. A custom build can approve up to four exact plugin identities via `playbackFacet`; do not derive permissions from client-supplied data.

### Generic PCM client

Contribute to `PlaybackClients` from `pi-audio/mixer.web` on the page. `permission()` must return a stable AbortSignal only after explicit opt-in. Abort it synchronously on account, authority or intent loss. `ready(lease)` runs after a fresh visible, active user gesture, compatible Voice attach and a second grant check. `closed(lease)` ends only that client's generation. A client can also call `lease.revoke()`. A hidden or expired pending start does not attach. Added clients wait for a new gesture. Removing or replacing a contribution revokes the old lease. Do not register the same content with both APIs.

```ts
const point = lease.now();
if (!point) return;
const start = lease.at(point.frame + Math.ceil(point.rate / 10));
const track = lease.source([mono], point.rate); // already authorized Float32Array, at the output rate
if (!track || !start || !track.gain(0.25) || !track.start(start)) track?.cut();
```

Each lease can hold four sources of up to four seconds each, one or two planar channels of normalized finite samples. PCM is copied. `at(integer)` issues an immutable per-lease render position within five seconds. `start(from, until?)` schedules one shot, with optional exclusive end not past the buffer. `gain(level, at?)` takes 0–1 linear amplitude and up to 64 time-ordered edits. Scheduled commands need at least 256 frames lead at acceptance; use more for busy pages. Gain sums can clip; choose headroom. `active` means not yet cut or naturally ended, not audible. `cut()` is terminal, disconnects even a pending start, and cannot retract already rendered samples. No loop, decoding, stream, seek, rejoin or automatic resume on the generic PCM surface.

While hidden, existing output can finish, but generic creation and scheduling are declined. Revocation, pagehide, observed non-running output, system interruption or observed pause retires generic lanes. Any controller receiving a native pause must cut/revoke directly; Media Session playbackState has no reliable change event. Browser throttling and hardware timing remain outside this API. Never route capture through this output interface or use render frames to decide when microphone samples are safe.
