# Pi Roam Audio

A page-local playback driver for Pi Roam 1.12. Audio runs the player, native media actions, seeks, gain and stream transport. A content plugin supplies the queue and authorized bytes. An optional Voice adapter supplies authorized speech and microphone intent. Audio owns microphone capture, the duplex session, headset actions and the shared AudioContext. It stores no library.

## Constellation

- [Music](https://github.com/anulman/pi-roam-music#getting-started) — start here for setup, your library and the queue.
- [Audio](https://github.com/anulman/pi-roam-audio) — runs the browser player. Its adapter contract is the architecture reference.
- [Voice](https://github.com/anulman/pi-roam-voice) — sends speech as chat messages and reads replies aloud.
- [Devices](https://github.com/anulman/pi-roam-devices) — counts connected browser profiles and helps match a request to its page.
- [PlugDebug](https://github.com/anulman/pi-roam-plug-debug) — collects short event timelines on request for compatible plugins.

In Pi Roam’s Docs tools, read the installed READMEs by name: `anulman.music`, `anulman.audio`, `badlogic.voice`, `anulman.devices`, `anulman.debug`. The links above point to current guides, not install pins.

## Where to start

> **iOS audio in this build:** In foreground or background, when Voice is playing silence for a paused song, a [Media Session Pause](#background-voice-experiment) can resume music, even without a button press. Pause in Music or chat never does this. The earlier public Git recipe predates this change.
>
> **Microphone privacy:** If already headset-muted when silence starts on iOS, tap **Unmute** in Voice. Elsewhere, a system reset can still look like a headset press and transmit without one. **Restore** can start Voice unmuted. Stop Voice before sensitive conversations. Synthetic tests only; do not use this experiment with a real microphone.

Install Audio first for [Music playback](https://github.com/anulman/pi-roam-music#getting-started). Music chooses what may play; Audio renders it on this page. With the matched Voice fork, Audio also captures the microphone and adjusts music gain as people speak. Voice alone needs no Audio plugin. See [Adapter contract](#adapter-contract) for the boundary between plugins.

## Restoring after a reload

Audio keeps a one-use hint in tab session storage: the person and chat IDs, whether Voice was active, and, when available, an opaque saved queue marker and whether Music needs agent permission. It updates on changes, not audio samples. A reload offers **Restore** or **Dismiss** in the original chat. **Restore** starts available Voice unmuted, even if you were muted before the reload. The card says when Voice will start. Nothing starts automatically. Current permissions and the same saved selection are still required.

If you chose a microphone or speaker in Audio, the hint includes its browser ID, not its name. **Restore** requests the same device. If the browser cannot confirm it, reconnect it or choose another device before restarting. Audio does not retry with another microphone. On system routes such as AirPods on iPhone, check the destination in Control Center. Audio cannot identify or reconnect a Bluetooth accessory through the system default.

When restoring a selected speaker, Audio waits up to ten seconds for the browser to confirm every output. Other playback and navigation commands are rejected, not queued. You can still pause or stop. If confirmation fails, choose a speaker in **Audio output**, then tap **Play**. If the browser still has a request pending or does not support speaker selection, check the system output and reload before starting again.

Recovery requires surviving tab storage and a browser-reported reload or discard. Closing the tab, ordinary navigation, or losing storage may leave nothing to restore. If the page is lost during a connection outage, restart manually: an unavailable route cannot confirm that the session is still active.

## Install

For the [published Git recipe](https://github.com/anulman/pi-roam-music#install), use its exact set of sources. The Pi owner installs Audio first, then optional Voice, then Music. In **Plugins → Add plugin**, paste one reviewed source at a time. Stop calls before changing plugins, apply changes and reload every page. Install only one copy of each plugin.

**Recovery testing:** Use the matched Git sources for Audio, Voice and Music together. Released packages do not include the recovery changes.

**Package compatibility for the earlier release.** The npm source expressions are `npm:pi-roam-audio@^0.10.1` and `npm:pi-roam-music@^0.18.1`. These describe the supported lines, not a publication announcement. Check the release notes for availability and the matched Git commits before switching. Audio and Music can each come from npm or the matched Git set, including one of each. Shared Voice still requires the exact downstream Git build. Don’t mix an older Git recipe with these packages.

Audio 0.10.1 adds an optional recorder for Voice 0.4.0. It captures only after a foreground click, separately from calls. Choosing a specific microphone requires its current handle. Lost access, a hidden page, or a device change cancels the take. Live captions send audio to the configured speech service before Save. Older Audio 0.10.0 supports file import rather than managed recording.

The private Dropbox reserve requires Music 0.18.1 and Audio 0.10.1. Earlier stable patches retain their original playback behavior. Stop calls before updating, then apply Audio, the matched optional Git Voice and Music, and reload pages. New and previous Git pins are separate matched sets. See Music’s install guide for rollback.

The checks use the running package identity, stable resolved version (Audio 0.10.x, Music 0.18.x) and compatible adapter declarations, not just the range you entered. Pi checks for updates; installation is manual. For Git, use the approved HTTPS GitHub URL plus `@` and the full commit. A branch, tag, folder or matching display name is insufficient. Rejecting ambiguous registrations, pending changes and incompatible sources prevents the wrong plugin from taking control of playback. Source records are not signed attestations of authorship.

Use Play in the content plugin. With shared playback enabled, you can start Voice before or after music. Use a trusted foreground gesture to start Voice. Audio has no separate settings or toolbar. Installing the plugins does not start playback, give access to a library or change any client preferences. Keep using the client’s own playback controls. Disconnecting or disabling an adapter ends the route.

These checks isolate cooperative plugins at the API boundary; they are not a sandbox against arbitrary JavaScript sharing the page. Audio does not relay media through Pi itself. Voice sends microphone audio for speech processing; Music can relay named libraries and explicitly shared recordings through Pi.

## Audio devices

Ask for “Set up audio” in a personal conversation. The `audio_devices` tool displays a control in that conversation. **Set up audio** checks what the browser exposes without asking for microphone access. **Refresh devices** checks again. After discovery, Audio also refreshes on device changes and return to the page. Device names may be hidden until you choose to start Voice. Opening the music controls can prepare a player. It never starts capture or requires speaker access to play.

- Ask for a list to share the browser’s friendly names and temporary handles with this chat. Names can persist in the transcript. The browser identifiers stay in the tab. A new list replaces earlier handles. Only the current card in the authorized conversation can act. A second tab in the same conversation disables requests.
- Choose a microphone before starting Voice. **Use system default microphone** clears a staged choice. Start and Play require a tap and the respective adapter’s existing authority. Muting does not release the microphone for switching.
- A direct player can request an output only when the browser exposes it to both the main page and the playing element. Use **System playback destinations** when available. A request is not proof of a physical route. For a shared output, Audio requests the sink on the running audio context when supported. On iPhone and iPad it can instead request an audio session preference through the currently playing main-window element. This does not force Bluetooth pairing or verify the physical output.

`device-contract.ts` describes the optional adapter ports. Listen for `change` and read `snapshot()` again. The main window owns discovery and control. Local and server Blob playback use the main window directly. Authenticated FLAC also uses the main window. This path requires no service worker or changes to Roam.

## Future goals

AirPlay support needs a separate playback route with an authorized source that the receiver can access. A local MediaSource or Blob cannot provide that source. We cannot promise local ducking or microphone return over AirPlay. Conversation would need a separately authorized local microphone and a design for duplex audio and echo control. Bluetooth AirPods use a different system route.

## Adapter contract

`contract.web.ts` defines the public structural types. An adapter may declare these locally so Audio remains optional. Both roles must independently verify the running Audio source and manager identity, including on reconnect. A Git pin is not proof of an npm installation, or vice versa.

- Use `plugin("anulman.audio")` for the following registries. Contribute a fresh, untyped per-facet marker: `Object.freeze({audio})` to `providers` v1 or `Object.freeze({audio, provider: Object.freeze({id, url, commit})})` to `clients` v2. The npm route recognizes only the matched Music and downstream Voice adapters. For npm Audio support, add `npmAudio: "0.10"` to the marker alongside `audio`, the exact matching Audio Git commit. The client pins the optional provider’s manager repository key, HTTPS URL and full commit; Audio checks it against current manager sources before enabling a shared output. Do not contribute callbacks, a context or media. The composed registration table is opaque. A duplicate offer is ineligible.
- Serve your own `provider-inbox-<repository>` v1 or `client-inbox-<repository>` v1, using the running Pi Roam repository key (Git for Voice; Git or npm for Music). Only accept a single v1 contribution from the verified Audio repository with object type `anulman.audio.routes`. Keep its endpoint private, for example by returning an opaque token from `compose` and indexing a facet-local `WeakMap` by that token. Never publish the endpoint through a registry value. An unverified endpoint grants no playback rights. Never downgrade a denial into a second automatic player.
- Audio declares the per-role routes when its local object opens. The mixer supports separate decoded and PCM clients. This distribution enables at most one unambiguous provider and one client at a time. An undefined port means no authorization. The provider calls `port.provider(marker)` to get a stable participant for the current generation only. A client calls `port.client(marker, receiver, permissionSignal)` for decoded files or `port.pcm(marker, receiver, permissionSignal)` for PCM. A successful binding returns an `AbortSignal`, not a playback lease. Abort the permission signal on teardown. Do not reuse retired ports or registrations.
- Open a single `participant.openDuplex(signal)` for an authorized Voice session. Call `prepare(true)` synchronously in the real foreground start gesture. Call `start(client, inputId?)` for real browser capture and `dispatch(command)` for mute, room and speech transitions. See `duplex/duplex-contract.ts` for typed events. Abort the signal on exit or authority loss. `participant.preview(signal, bytes)` is for user-requested speech settings previews only. The Voice client receives microphone PCM and a speech reference, never a raw context, element or capture stream. Music has no access to either audio input.

### Session speed

Queue providers default to fixed 1× playback. To let listeners change the shared speed, set `QueueProvider.speed` when opening the session: use an inclusive range such as `{ min: 0.75, max: 1.5 }` or discrete choices such as `{ options: [1, 1.25, 1.5] }`. Include 1× and at least one other speed, all within 0.5–2×. Expose controls only for the choices returned by `SessionTransport.speed`. An omitted or invalid policy disables speed changes. If a saved speed is no longer offered, the session restores the saved position paused at 1×.

## Native driver

The types are in `driver-contract.ts`. Bind once with `port.driver(marker, permission.signal)`. This binding excludes other playback clients. Subscribe to `change` for the full immutable snapshot, or to named events such as `sourcechange`, `play`, `pause`, `suspend`, `seeking`, `seeked`, `ended`, `stop` and `error`. A true result from `dispatch` means accepted, not audible. The `play` event follows the native play promise. The OS may withhold actions even when it shows metadata.

- Send `configure` with explicit shared, lock, duck and current quiet policy. During shared playback `gain` reports the applied target, not measured loudness. `prepared` means a running shared route. Without such a route, manual foreground Play uses the native player directly, with no speech gain. Starting Voice can join the current player without changing tracks. Stopping Voice releases microphone and speech resources; a live music track retains the mix until stopped. Send `ranges: true` when the source requires a progressive byte reader, including during restoration of that source. Changing the transport kind retires the old player.
- `play` takes a selection with an opaque occurrence ID per item and optional offset in seconds. A bound client handling a fresh, authorized user request may set `explicitRequest: true` on that one selection to try a direct foreground start after transient activation expires. This is not authorization or a gesture. Never set it for automatic playback. The browser can still refuse after loading media. Refresh adjacent entries synchronously using `queue` on occurrence change. While playing, Audio can prefetch one authorized 256 KiB page per adjacent FLAC occurrence. It never gives a neighbor a second player. Use `pause`, `play`, `seek`, `previous`, `next` and `stop` to control it. Abort permission on teardown. No other plugin receives an element, graph or media-session handle.
- Each item provides its MIME type and byte length (or size zero plus a lazy `length(signal)`). `read(offset, count, signal)` returns exactly that many bytes in a **disposable** `Uint8Array`. Honor cancellation. Keep credentials and URLs inside the reader, not metadata or IDs.
- An item with `blob(signal)` supplies a local File slice or a provider-authorized bounded server Blob. Audio owns its temporary object URL in the main window. No iframe or worker is needed to play this source.
- `driver.supports(mime, "blob" | "range")` checks the browser’s native container or the driver’s progressive transport, respectively. Include the codec in native MP4 queries when known. A positive result is a candidate, not proof that particular bytes decode.
- Optional `MediaFile.windowLease()` is **only** for private immutable revisions that may be retained between authorized reads. Return an abort signal covering item, provider and read permission; abort immediately on loss of any, and expose `active()` for the playing occurrence. Never opt a per-request shared grant into this. The active range player can then retain up to 80 × 256 KiB of original bytes in memory, in addition to existing decoder, in-flight and output buffers. Page and worker playback both use a page-owned cache. It replaces the default FLAC lookahead below, not the gain or output policy. Media payloads use aligned blocks: a cold seek can need two reads. FLAC header timestamps, MP3 packet lengths, MP4 packet indexes and PCM stride guide a 34-second forward target rounded to pages, leaving headroom for decoder pulls and refill latency. High rates, scheduling, seeks and slow links can shorten coverage. Rewinds reuse retained pages, not a new history download. No extra adjacent reads. Pause cancels filling; hold, disposal and lease loss discard the window. This is not an offline license.
- For a supported known-size range source, Audio reads up to 256 KiB per pull and builds fragmented MP4 in a dedicated worker when supported and ready, otherwise on the page. During range playback Audio can keep one idle worker and media handle ready even without a queued neighbor, so a direct song switch can use it immediately. This costs memory but the standby reads no media. By default for inline FLAC gain, once sequential decoding needs a range, the driver can read about four more seconds of compressed data (rounded up to a whole page, at most five pages or 1.25 MiB). It still reads one range at a time for the active track. This does not extend the native playback queue. It does not proxy media or send credentials to the player. WebKit’s ManagedMediaSource requires disabling remote playback when there is no receiver-compatible source. System playback destinations may not appear. Browser speaker selection is separate.
- MP3 (`audio/mpeg`) and M4A (`audio/mp4`) ranges require a decoder check in addition to `supports`. Call `await driver.acceptsCompressed?.(file, signal)` on the selected file before replacing playback. Require `true`. Never use this to probe an entire catalog. It can fetch several metadata pages, including the tail, and decode one window. Playback verifies the bytes again without retaining cross-source data. Use `rangeOnly: true` and no `blob`.
- Supported candidates are mono or stereo at 32, 44.1 or 48 kHz. MP3 requires MPEG-1 Layer III CBR or indexed Xing. Seeking after a jump in VBR can be approximate, especially on long recordings. Near the end you may hear a repeat or skip. M4A requires an unencrypted, contiguous single AAC-LC or supported ALAC track with standard timing and bounded sample tables (8 MiB metadata budget). A browser that plays local files may not decode these windows. ALAC is unavailable on some browsers. Legacy padding metadata may leave a small gap.
- Audio reads one authorized range at a time. The worker requests short windows from the browser’s offline decoder on the page, then applies the existing range gain and packs the decoded samples for the same player. This takes CPU and can stall if the page is suspended. No playable URL or credentials go to the worker. Offline decoding cannot be interrupted once submitted. Stale results are discarded.
- For WAV ranges use `audio/wav; codecs=1` with `rangeOnly: true`. Before replacing playback check `supports` for that range type and `acceptsWave` with the first 44 bytes and exact file size. Both must return true. Only canonical RIFF/WAVE with a 16-byte PCM format chunk immediately followed by data is supported: signed 16- or 24-bit mono or stereo, at least 16 frames at 8, 16, 22.05, 24, 32, 44.1 or 48 kHz. No extra chunks, floating point or RF64. Audio reads the original PCM at its full bitrate and packs short lossless FLAC frames locally. This needs the same browser decoder as FLAC and does not change direct local File playback.
- On browsers that expose ManagedMediaSource, Audio applies speech gain to supported range samples before appending them. This path uses the native element for music and the audio context for speech. It does not feed music through Web Audio. The player targets 340 ms of queued music and requests a refill at 270 ms remaining, including during Voice startup and after seeks. This gives Safari more time to refill, but ducking and volume recovery can lag by several hundred milliseconds because gain cannot change samples already submitted. Timing depends on available buffer space and browser scheduling. Slow reads or a stalled main thread can interrupt playback.
- A suspended shared clock pauses the player but preserves its route, occurrence, position and owned controls. Running alone does not restart playback. A delivered Play on the same owned session can precede or follow the clock's return. Further pause, stop, seek, track navigation, authority loss, route change or visibility change cancels a pending native Play. Pending Play expires after the same ten-second budget as a hidden start; time spent deliberately paused is not limited. Context closure and revoked playback permissions retire the shared output. There is no forced wake, hidden graph creation or automatic retry.

### Background interruption while muted


Start Voice, mute it, switch apps and play a video with sound. Dismiss the video without returning to Roam. When the OS returns audio to the same authorized session, Voice should still be ready and muted. Music that was paused stays paused. Music that was playing can continue at its existing position if the browser resumes the same native player. This also applies without a song. Recovery never opens another microphone, reconnects its input processor or unmutes it.

Audio retains the route during an explicit interruption only for the same live, muted Voice owner. A new command, another player taking control, a disconnected room or revoked access invalidates the music continuation. The audio session can become active before a suspended clock runs again. If the native player is already paused at that edge, Audio waits for the clock without discarding eligibility. A returning foreground tab, an active audio session or a running clock alone cannot authorize a new Play. If the browser pauses the player without reporting an interruption first, or does not resume it, Audio respects the pause.

## Lower-level mixer bindings

The following APIs are alternatives, not a fallback chain. Their callers own their transport. They do not apply to `port.driver`.

### Decoded playback lifecycle

During a visible trusted start, the coordinator checks the client's opt-in token and lets it prepare synchronously. Audio attaches the client to the shared mixer when ready. A hidden page, cancellation, changed token or ten-second wait invalidates pending preparation. A live lease exposes one decoded track or native route at a time, not the context or its nodes. No media or IDs enter the registry. The client revokes on identity, permission or library changes and preflights encoded bytes before decoding. The coordinator checks a 32 MiB encoded limit, one decode in flight and 64 MiB stereo-or-mono decoded limit. This is not a memory sandbox: browser decoding precedes the decoded limit.

An already attached, running output may accept a **new explicit command** while hidden. Normal `available`, decoding, playback and PCM scheduling stay locked. A reviewed client must bind the selected item and current authority to a fresh abort signal before loading. Call `requestStart(signal)` once, never for restoration, autoplay or succession. Only pass `true` as a second argument for a directly observed pause transition caused by this lease’s successful primer, not a pre-existing paused state. Abort on replacement, pause, stop or authority loss. Audio cannot infer intent from a command or detect every OS pause.

Pass the same signal and token to `decode(data, signal, token)` and the token as the fifth argument to that track’s `play`. Alternatively, only for an unsupported format or `EncodingError`, use `usePrepared(signal, token)` immediately before playing the exact element primed by that gesture. Stop a pending element on token abort; require `token.finish()` after its play promise resolves. Never create a graph, resume, retry or switch elements in the background. The single start expires ten seconds after issue, including fetch and decode: the same budget as gesture preparation, allowing a short load without starting an old request after a stall. Slow cold loads need another explicit action. This does not limit playback duration or guarantee background execution.

### Progressive browser playback

Use `output.native(element)` once on the visible, running output for an origin-clean progressive source. Prime the exact audio element during the trusted gesture. Pause it, clear its source and call `load()` before binding. Its document can be a same-origin child frame. Keep the element in that document and reuse it across seeks and source changes. The browser can retain `currentSrc` after clearing the element. Audio checks the source attributes, paused state and empty network and readiness states instead.

The client owns content, source lifetime, transport and the element document’s media actions. Audio connects the element to a single gain on the shared output. Use `route.gain(level)` for levels from zero to one. For an explicit hidden start, use `requestStart`, `usePrepared` and `finish` on this same element. Primer proof belongs to the element’s media session. It cannot override an independent pause in the parent. Validate the active occurrence and permission before acting on a native command or advancing at a genuine end. Do not use the PCM handoff API for this route.

Element pause preserves the route. `route.dispose()`, frame exit, context suspension, session interruption or lease loss pauses the element and disconnects the graph. On `route.signal` abort, cancel reads and clear the source and handlers. Never play a rejected element directly or infer playback authority from a returning context. A successful bind alone does not establish audible output or lock-screen command delivery.

### Incremental PCM on the shared file output

For a long recording with a known frame count, use `await output.stream(source, signal, request, offsetSeconds)` **instead of** `decode`. It occupies the same single-track slot, not the separate PCM scheduling port. The same visible/explicit-hidden admission rules apply. Pass the same offset (default zero) and one-use request, if any, to the returned track’s `play`. The deadline covers opening and the first pull, not the song. An unsupported stream is not permission to try another route automatically.

The client owns fetching, decoding and seeking. `source` supplies `sampleRate` (integer 8–192 kHz subject to browser support), `channels` (1 or 2), `frames` (positive integer, up to 24 hours), and `read(firstFrame, frameCount, signal)`. Return a promise for one finite `Float32Array` per channel of exactly that many samples at the source rate. Abort I/O and discard partial decoder state on cancellation. A new read after seek or interruption can start at a different frame with a new signal. Do not retain an unbounded history or prefetch the entire recording.

One serial pull, at most one second per chunk, fills six slots including any outstanding pull. Six stereo buffers plus a transient input copy at 192 kHz use at most 10.8 MB of PCM excluding browser internals and client decoder storage. One gain controls the whole queue. `onended` refills it; absolute starts and stops use the audio clock, not timer ticks. Position excludes the short scheduling lead and never runs beyond submitted audio. Pause cuts all queued nodes. Visible resume or seek may need a fresh pull, with a ten-second deadline. If the queue drains early, the track interrupts rather than skipping time or restarting after a delayed read. Platform suspension longer than the queued audio can therefore still require a manual retry.

### Hidden transport on an existing track

`requestSwitch(active, newSignal, reason)` is separate from `requestStart`. It is only for a trusted client on the same running lease. Keep the current handle, queue occurrence and playback request intact while staging. Use a fresh signal for every attempt and abort it on replacement, loss of ownership or authority, interruption, stop or pause. Revalidate the exact queue revision, item and current command before committing. Never infer a command from a visibility change or a restored queue.

- Omit `reason` for an explicit skip or seek while playing. A paused seek changes the client's saved offset only.
- Pass `true` synchronously from the real end callback only for the next authorized queue occurrence. Never wrap or advance on a stale callback, an interruption or an already pending switch.
- Call `active.pause(true)` only for an explicit delivered media Pause on a playing track. A later explicit media Play may use `"resume"` for that same paused occurrence at the saved offset. Stop, ordinary `pause()` and loss of permission do not enable resume. A native system action may never reach the page.

Pass the resulting token and new signal to `stream` with an independent reader. This prepares one extra chunk, not another running stream. Only a successful `candidate.play(offset, end, interrupt, hold, token)` retires the old handle and commits the new one on the same gain. Dispose an unused candidate and abort the attempted request on failure. A denied switch does not cut a playing track. There is no automatic browser fallback. For a foreground start without a token, the final optional `primerPaused` argument to `decode` or `stream` must only reflect an observed pause caused by the same successful primer, never an unexplained system pause.



Track controls are start, position, pause, 20% ducking and disposal. A brief visibility-related suspension can wait passively up to 12 seconds for the same clock. For WebKit’s `interrupted` context state, this requires the same explicitly active `play-and-record` session or an active `playback` session with the same Audio-owned intentional-mute signal, no paused Media Session, and an interruption within 1 second of hiding or 150 ms of returning. Revocation of that signal, session interruption, route loss or playhead drift ends that hold. No automatic resume. Explicit provider unblock discards a suspended track first. Provider exit, revocation, unloading, pagehide and context closure detach the client; manual playback or queue restoration belongs to the client. Mute and barge-in do not close output.

## Position and seeking

`SharedTrack.duration` and `position()` use seconds from decoded audio and the playback clock, not a wall timer or speaker latency estimate. Seek while playing by pausing the current source, then calling `play(offset, ...)` on that track with a finite offset in `[0, duration)`. Gain stays attached and late ends from replaced sources are ignored. While paused, store the new cue in the client; start only on resume. Let the client choose its end-of-track policy. The lower-level mixer does not publish Media Session metadata.

## Development

Use Node 26.15.1 with Bun on PATH. Run `npm ci --ignore-scripts`, `npm run check`, `npm test` and `npm run test:tear`. The optional synthetic `test/browser-mixer.mjs` check also needs Playwright, esbuild and Chromium. See [third-party notices](THIRD-PARTY-NOTICES.md) and [MIT license](LICENSE).

## Headless mixer

Generic clients use the same playback lanes as the finite-file adapter. `SharedTrack.gain?(level)` adds smoothed gain control.

### Generic PCM client

Bind a `PlaybackClient` from `mixer.web.ts` through the client port. `permission()` must return a stable AbortSignal only after explicit opt-in. Abort it synchronously on account, authority or intent loss. `ready(lease)` runs after a fresh visible, active user gesture, provider attach and a second grant check. `closed(lease)` ends only that client's generation. A client can also call `lease.revoke()`. A hidden or expired pending start does not attach. Added clients wait for a new gesture. Removing or replacing a contribution revokes the old lease. Do not register the same content with both APIs.

```ts
const point = lease.now();
if (!point) return;
const start = lease.at(point.frame + Math.ceil(point.rate / 10));
const track = lease.source([mono], point.rate); // already authorized Float32Array, at the output rate
if (!track || !start || !track.gain(0.25) || !track.start(start)) track?.cut();
```

Each lease can hold four sources of up to four seconds each, one or two planar channels of normalized finite samples. PCM is copied. `at(integer)` issues an immutable per-lease render position within five seconds. `start(from, until?)` schedules one shot, with optional exclusive end not past the buffer. `gain(level, at?)` takes 0–1 linear amplitude and up to 64 time-ordered edits. Scheduled commands need at least 256 frames lead at acceptance; use more for busy pages. Gain sums can clip; choose headroom. `active` means not yet cut or naturally ended, not audible. `cut()` is terminal, disconnects even a pending start, and cannot retract already rendered samples. No loop, decoding, stream, seek, rejoin or automatic resume on the generic PCM surface.

While hidden, existing output can finish, but generic creation and scheduling are declined. Revocation, pagehide, observed non-running output, system interruption or observed pause retires generic lanes. Any controller receiving a native pause must cut/revoke directly; Media Session playbackState has no reliable change event. Browser throttling and hardware timing remain outside this API. Never route capture through this output interface or use render frames to decide when microphone samples are safe.

## Optional diagnostics

For optional chat diagnostics this adapter checks the **legacy** [PlugDebug](https://github.com/anulman/pi-roam-plug-debug) URL and commit below. Neither the renamed repository nor npm matches. The legacy collector also requires Git contributors; do not expect events from npm builds. Do not install both. Check the installed revision and source before relying on the integration:

`https://github.com/anulman/pi-roam-plugdebug@49a9924f6a4e414c17d8ce65f199993329347e64`

Collection is off by default. Ask the assistant to turn on debug mode, reproduce the issue, then ask it to read the events. The local buffer rolls over after three minutes. Events read into chat may remain in the conversation after collection stops.

### Reading a refill trace

Safari does not call a file reader. The player's pump decides whether to append. `audio.mms.startstreaming` and `audio.mms.endstreaming` report native hints, even before the stream header is read. Only `audio.wake.startstreaming` means the pump listener received that start hint. End hints are observed only. `cue`, `waiting`, `playing`, `timeupdate` and `seeked` are independent ways to wake the pump. `audio.pump.busy` means another run owns it; `queued` means the deferred wake is being serviced. A full, paused or ended pump need not issue a read.

After the initial fill, look for `audio.segment.need` → `ready` and `audio.append.request` → `done` (SourceBuffer updateend). `audio.decode.reuse` uses the current frame; `read` asks the decoded queue. Queue `pull` and `queued` can run ahead of demand. Compressed page `cache` hits need no new download. On a miss, `audio.read.current` is a direct active-track pull, `prefetch` a decoded lookahead pull for that track, and `warm` an adjacent track head. A warmed head may be promoted. `-ok` confirms the requested chunk was enqueued. Providers may use the optional fourth `read` argument to label their own diagnostic events. It carries no access rights.

`audio.after.*` follows native waiting: need, submitted, full, stayed or advanced. `audio.cover.*` samples native readiness and range coverage after a post-wait append. Coverage does not prove clock progress or sound. `audio.pending.*` samples in-flight operations on clock checks. `audio.more.*` indicates repeated work, not a count. A superseded append is not proof that the new seek was served.

These are bounded observations, not a per-request log. Each new refill code appears at most once per three minutes, except post-wait, coverage, pending and repeat markers, which can recur every 30 seconds on activity. The last 96 events are returned per read, so inspect promptly. A missing marker does not prove no activity. No track identifiers, ranges, positions or content are recorded.

### Background Voice experiment

On **iPhone and iPad**, starting Voice with a foreground gesture prepares one player. Once the room owns a live microphone and a running output, Audio plays a looping minute of digital silence whenever the shared player is idle, including while muted. No separate Music tap or network read is needed. The same MP3 can stay playing across lock, subsequent headset mute, and return to the page. Voice stop, page exit or lost authority ends it. A page connection gap alone does not end Voice or its idle player. Music waits for verification. If the speech connection itself drops, the player yields until verified recovery.

The Voice adapter calls optional `roomReady()` on verified welcome. Audio rechecks the current room and track; a notification cannot start capture or request permission. Older adapters may not signal a late welcome until a visibility change. With no Music client, Audio uses a Voice-only player. Future queue clients should use the same playback driver: it arbitrates the one player without checking song or plugin names. The separate decoded and PCM adapters do not prepare a keepalive player.

Detection uses the same iOS hint as speaker routing, including MacIntel with multiple touch points for desktop-mode iPadOS. Browser identification can be ambiguous. Other or unidentified platforms never loop the silent MP3. They keep paused tracks loaded and ordinary media controls. The shared player can still use a one-time 125 ms WAV during gesture preparation to authorize later playback. This is not the keepalive; a Voice-only route needs no such player there. Background Voice may be suspended by the browser.

On iOS, pausing a song before or after hiding the page keeps its selection, position and owned media controls. Audio releases the music stream to use the same player for silence. Play stops silence and can reopen and seek the recording, so resuming may take time or fail if the source is no longer available. Stopping Voice leaves a paused song available for Play. A native Stop clears the private selection and controls without stopping Voice. A queued next track takes priority over silence. Loading or stalled playback keeps the player; a final end or a stream error can give it back to Voice.

**On iOS, even a foreground Media Session Pause can start music.** While the silent MP3 is actually playing for a paused song, either Play or Pause delivered through the owned media controls resumes that song. A system-generated Pause can do this without a button press. If the system has already paused or interrupted the player, Pause won’t resume it. Pause in Music or chat never acts as Play.

Your device may show playback, advance its clock, duck another app, change audio focus or use more power even with no song playing. Stop Voice to release silence. The browser may refuse silence. An interruption or native pause of the silent player is not a request to restart it. Background operation and lock-screen controls depend on the device.

**Microphone privacy:** If already headset-muted when silence starts, use **Unmute** in Voice, even after returning to the page. Audio cannot distinguish a system activation reset from a headset press. A separate later headset mute retains the previous controls, so a reset can still cause unintended transmission outside the protected case. This is a synthetic comparison, not evidence that silence causes resets. Do not use this experiment with a real microphone.
