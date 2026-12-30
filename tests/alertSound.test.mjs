import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ALERT_SOUNDS, playAlertSound, playToastSound } from "../src/lib/alertSound.ts";

// No audio device, permission prompt or network requests.
function fixture(t, permission) {
  const played = [];
  const previous = { window: globalThis.window, AudioContext: globalThis.AudioContext, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => permission } };
  globalThis.fetch = async file => ({ arrayBuffer: async () => file });
  globalThis.AudioContext = class {
    createBufferSource() {
      return { connect() {}, start() { played.push(this.buffer); this.onended(); } };
    }
    async decodeAudioData(file) { return file; }
    close() {}
  };
  return played;
}

test("all picker sounds use the short PCM assets packaged for Mac notifications", async t => {
  const played = fixture(t, "allowed");
  for (const { id } of ALERT_SOUNDS) {
    await playAlertSound(id);
    const path = played.at(-1);
    assert.equal(path, `/alert-sounds/TradeMirror-${id}.wav`);
    const wav = readFileSync(new URL("../public" + path, import.meta.url));
    assert.equal(wav.toString("ascii", 8, 12), "WAVE");
    assert.equal(wav.readUInt16LE(20), 1);
    assert.equal(wav.readUInt16LE(34), 16);
    const seconds = wav.readUInt32LE(40) / wav.readUInt32LE(28);
    assert(seconds > 0 && seconds < 30);
  }
});

test("a native alert or Test plays no duplicate in-app sound", async t => {
  const played = fixture(t, "allowed");
  const mac = { notifications: { mac: true } };
  await playToastSound([mac]);
  await playToastSound([{ ...mac, sound: "pulse" }]);
  assert.deepEqual(played, []);
  await playToastSound([mac, { notifications: {}, sound: "bell" }]);
  assert.deepEqual(played, ["/alert-sounds/TradeMirror-bell.wav"]);
});

test("in-app playback falls back to Chime when Mac permission is off", async t => {
  const played = fixture(t, "denied");
  await playToastSound([{ notifications: { mac: true } }]);
  assert.deepEqual(played, ["/alert-sounds/TradeMirror-chime.wav"]);
});
