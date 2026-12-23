import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isAudioEnvironmentActive,
  shouldPlayBackgroundMusic,
  shouldPlaySoundEffect,
} from './audioFocusLogic.ts';

test('isAudioEnvironmentActive requires both visibility and window focus', () => {
  assert.equal(isAudioEnvironmentActive({ pageVisible: true, windowFocused: true }), true);
  assert.equal(isAudioEnvironmentActive({ pageVisible: false, windowFocused: true }), false);
  assert.equal(isAudioEnvironmentActive({ pageVisible: true, windowFocused: false }), false);
  assert.equal(isAudioEnvironmentActive({ pageVisible: false, windowFocused: false }), false);
});

test('shouldPlayBackgroundMusic blocks playback when tab is hidden, blurred, muted, disabled, or not flying', () => {
  const base = {
    pageVisible: true,
    windowFocused: true,
    muted: false,
    musicEnabled: true,
    sfxEnabled: true,
    isFlyingPhase: true,
  };
  assert.equal(shouldPlayBackgroundMusic(base), true);
  assert.equal(shouldPlayBackgroundMusic({ ...base, pageVisible: false }), false);
  assert.equal(shouldPlayBackgroundMusic({ ...base, windowFocused: false }), false);
  assert.equal(shouldPlayBackgroundMusic({ ...base, muted: true }), false);
  assert.equal(shouldPlayBackgroundMusic({ ...base, musicEnabled: false }), false);
  assert.equal(shouldPlayBackgroundMusic({ ...base, isFlyingPhase: false }), false);
});

test('shouldPlaySoundEffect blocks SFX when hidden, blurred, muted, or disabled', () => {
  const base = {
    pageVisible: true,
    windowFocused: true,
    muted: false,
    sfxEnabled: true,
  };
  assert.equal(shouldPlaySoundEffect(base), true);
  assert.equal(shouldPlaySoundEffect({ ...base, pageVisible: false }), false);
  assert.equal(shouldPlaySoundEffect({ ...base, windowFocused: false }), false);
  assert.equal(shouldPlaySoundEffect({ ...base, muted: true }), false);
  assert.equal(shouldPlaySoundEffect({ ...base, sfxEnabled: false }), false);
});
