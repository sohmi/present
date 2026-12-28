import { useCallback, useEffect, useRef, useState } from 'react';

import { PresentSoundEngine, type SoundCue } from './presentSound';

export interface PresentSoundControls {
  soundOn: boolean;
  toggleSound: () => void;
  playSound: (cue: SoundCue) => void;
}

/**
 * Present audio starts off until a click unlocks the AudioContext (required by
 * browser autoplay rules). Mute suspends playback and stops further cues.
 */
export function usePresentSound(): PresentSoundControls {
  const [soundOn, setSoundOn] = useState(false);
  const soundOnRef = useRef(false);
  const engineRef = useRef<PresentSoundEngine | null>(null);

  const playSound = useCallback((cue: SoundCue) => {
    if (!soundOnRef.current) {
      return;
    }
    engineRef.current?.play(cue);
  }, []);

  const toggleSound = useCallback(() => {
    if (soundOnRef.current) {
      soundOnRef.current = false;
      engineRef.current?.mute();
      setSoundOn(false);
      return;
    }
    if (!engineRef.current) {
      engineRef.current = new PresentSoundEngine();
    }
    engineRef.current.unlock();
    soundOnRef.current = true;
    setSoundOn(true);
  }, []);

  useEffect(
    () => () => {
      soundOnRef.current = false;
      engineRef.current?.dispose();
      engineRef.current = null;
    },
    [],
  );

  return { soundOn, toggleSound, playSound };
}
