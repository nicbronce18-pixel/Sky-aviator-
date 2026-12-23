export interface AudioGateState {
  pageVisible: boolean;
  windowFocused: boolean;
  muted: boolean;
  musicEnabled: boolean;
  sfxEnabled: boolean;
  isFlyingPhase: boolean;
}

/**
 * Returns true only when the game tab/window is actively visible and focused.
 */
export function isAudioEnvironmentActive(state: {
  pageVisible: boolean;
  windowFocused: boolean;
}): boolean {
  return state.pageVisible === true && state.windowFocused === true;
}

/**
 * Determines whether background music should play right now.
 */
export function shouldPlayBackgroundMusic(state: AudioGateState): boolean {
  return (
    isAudioEnvironmentActive(state) &&
    !state.muted &&
    state.musicEnabled &&
    state.isFlyingPhase
  );
}

/**
 * Determines whether sound effects should play right now.
 */
export function shouldPlaySoundEffect(state: Omit<AudioGateState, 'musicEnabled' | 'isFlyingPhase'>): boolean {
  return isAudioEnvironmentActive(state) && !state.muted && state.sfxEnabled;
}
