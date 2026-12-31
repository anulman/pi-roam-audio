import assert from "node:assert/strict";
import test from "node:test";
import { route } from "../route.ts";
import { mic, setup } from "./devices-fixture.mjs";

for (const kind of ["success", "mute", "closed", "wrong input", "stale", "hidden", "untrusted"])
	test(`managed recorder: ${kind}`, async (t) => {
		const { hub, mediaDevices, grant } = setup();
		await hub.refresh();
		const key = {};
		const binding = route(key, undefined, () => true, hub);
		const participant = binding.provider.provider(key);
		const input = participant.devices.snapshot().devices.find((d) => d.kind === "input");
		let opens = 0,
			stops = 0,
			lost = 0;
		const track = Object.assign(new EventTarget(), {
			enabled: true,
			muted: false,
			readyState: "live",
			stop() {
				stops++;
			},
			getSettings: () => ({ deviceId: kind === "wrong input" ? "other" : mic.deviceId }),
		});
		mediaDevices.getUserMedia = async ({ audio }) => {
			opens++;
			assert.equal(audio.deviceId.exact, mic.deviceId);
			return { getTracks: () => [track], getAudioTracks: () => [track] };
		};
		globalThis.AudioContext = class {
			sampleRate = 16000;
			async resume() {}
			async close() {}
			createScriptProcessor() {
				return { connect() {} };
			}
			createMediaStreamSource() {
				return { connect() {} };
			}
		};
		const click = new Event("click");
		Object.defineProperties(click, { isTrusted: { value: kind !== "untrusted" }, currentTarget: { value: {} } });
		t.after(() => {
			grant.abort();
			binding.close();
			delete globalThis.AudioContext;
		});
		const pending = participant.record(click, grant.signal, kind === "stale" ? "gone" : input.handle, () => lost++);
		if (["stale", "untrusted", "wrong input"].includes(kind)) {
			await assert.rejects(pending);
			assert.equal(stops, opens);
			assert.equal(opens, +(kind === "wrong input"));
			return;
		}
		const recorder = await pending;
		assert.throws(() => participant.openDuplex(grant.signal));
		if (kind === "success") {
			const result = recorder.stop();
			assert.equal(stops, 1);
			await result;
			assert.equal(lost, 0);
			return;
		}
		if (kind === "closed") binding.close();
		else if (kind === "hidden") {
			document.hidden = true;
			document.dispatchEvent(new Event("visibilitychange"));
		} else track.dispatchEvent(new Event("mute"));
		assert.equal(stops, 1);
		assert.equal(lost, 1);
		await assert.rejects(recorder.stop());
	});
