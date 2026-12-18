import { createPortal } from 'react-dom';
import { type CSSProperties } from 'react';
import type {
  VoiceController,
  VoiceSnapshot,
  VoiceState,
} from '../voice/voice-controller';
import { useVoiceSnapshot } from './VoiceControls';

const SPECTRUM_BARS = 19;

const STATE_ENERGY: Record<VoiceState, number> = {
  idle: 0.2,
  listening: 0.55,
  recording: 0.85,
  transcribing: 0.4,
  thinking: 0.55,
  speaking: 1,
  error: 0.22,
};

function voiceStateLabel(state: VoiceState): string {
  switch (state) {
    case 'listening':
      return 'Listening';
    case 'recording':
      return 'Recording';
    case 'transcribing':
      return 'Transcribing';
    case 'thinking':
      return 'Thinking';
    case 'speaking':
      return 'Speaking';
    case 'error':
      return 'Voice error';
    default:
      return 'Voice ready';
  }
}

function voiceStateDetail(snapshot: VoiceSnapshot): string {
  if (snapshot.state === 'error') {
    return (
      snapshot.error ??
      'Voice interaction failed. Check your settings and try again.'
    );
  }
  switch (snapshot.state) {
    case 'listening':
      return 'Speak naturally. Chanakya responds when you pause.';
    case 'recording':
      return 'Speak now. Click the microphone again to stop.';
    case 'transcribing':
      return 'Converting your speech to text…';
    case 'thinking':
      return 'Chanakya is preparing a response…';
    case 'speaking':
      return 'Reading the response aloud. Use Interrupt to stop.';
    default:
      return '';
  }
}

function clampLevel(level: number): number {
  return Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
}

function AuraOrb({ state }: { state: VoiceState }) {
  return (
    <div className={`voice-aura-orb state-${state}`} aria-hidden="true">
      <span className="voice-orb-halo" />
      <span className="voice-orb-ripple ripple-one" />
      <span className="voice-orb-ripple ripple-two" />
      <span className="voice-orb-body">
        <span className="voice-orb-swirl" />
        <span className="voice-orb-blob blob-one" />
        <span className="voice-orb-blob blob-two" />
        <span className="voice-orb-blob blob-three" />
        <span className="voice-orb-sheen" />
      </span>
    </div>
  );
}

function VoiceSpectrum({
  state,
  level,
}: {
  state: VoiceState;
  level: number;
}) {
  return (
    <div
      className={`voice-spectrum state-${state}`}
      style={{ '--voice-level': level.toFixed(2) } as CSSProperties}
      aria-hidden="true"
    >
      {Array.from({ length: SPECTRUM_BARS }, (_, index) => {
        const position =
          (index - (SPECTRUM_BARS - 1) / 2) / ((SPECTRUM_BARS - 1) / 2);
        const weight = 0.42 + 0.58 * Math.cos((position * Math.PI) / 2);
        return (
          <span
            key={index}
            style={
              {
                '--i': index,
                '--bar-weight': weight.toFixed(2),
              } as CSSProperties
            }
          />
        );
      })}
    </div>
  );
}

function VoiceAuraField({
  snapshot,
  active,
  continuous,
  level,
  energy,
}: {
  snapshot: VoiceSnapshot;
  active: boolean;
  continuous: boolean;
  level: number;
  energy: number;
}) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className={`voice-aura-field state-${snapshot.state}${active ? ' active' : ''}${continuous ? ' continuous' : ''}`}
      data-state={snapshot.state}
      style={
        {
          '--voice-level': level.toFixed(2),
          '--voice-energy': energy.toFixed(2),
        } as CSSProperties
      }
      aria-hidden="true"
    >
      <div className="voice-aura-scene">
        <span className="voice-aura-plume aura-primary" />
        <span className="voice-aura-plume aura-secondary" />
        <span className="voice-aura-plume aura-tertiary" />
      </div>
      <span className="voice-aura-veil" />
    </div>,
    document.body,
  );
}

export function VoiceSessionBar({
  controller,
}: {
  controller: VoiceController;
}) {
  const snapshot = useVoiceSnapshot(controller);
  const visible =
    snapshot.state !== 'idle' ||
    snapshot.continuous ||
    Boolean(snapshot.error);
  const level = clampLevel(snapshot.audioLevel);
  const energy = STATE_ENERGY[snapshot.state];

  if (!visible) {
    return (
      <VoiceAuraField
        snapshot={snapshot}
        active={false}
        continuous={false}
        level={0}
        energy={0}
      />
    );
  }

  const showInterrupt =
    snapshot.state === 'recording' ||
    snapshot.state === 'transcribing' ||
    snapshot.state === 'thinking' ||
    snapshot.state === 'speaking';
  const stateLabel = voiceStateLabel(snapshot.state);
  const detail = voiceStateDetail(snapshot);
  const showTranscript =
    Boolean(snapshot.transcript) && snapshot.state !== 'error';

  return (
    <>
      <VoiceAuraField
        snapshot={snapshot}
        active
        continuous={snapshot.continuous}
        level={snapshot.continuous || snapshot.state === 'recording' ? level : 0}
        energy={energy}
      />
      <div
        className={`voice-deck-shell${snapshot.continuous ? ' continuous' : ' compact'}`}
      >
        <section
          className={`voice-deck${snapshot.continuous ? ' continuous' : ' compact'} state-${snapshot.state}`}
          data-state={snapshot.state}
          style={
            {
              '--voice-level': level.toFixed(2),
              '--voice-energy': energy.toFixed(2),
            } as CSSProperties
          }
          aria-live="polite"
          aria-label="Voice session"
        >
          <AuraOrb state={snapshot.state} />
          <div className="voice-deck-copy">
            <div className="voice-deck-heading">
              <strong className="voice-deck-state">{stateLabel}</strong>
            </div>
            {showTranscript && (
              <p
                className="voice-deck-transcript"
                title={snapshot.transcript}
              >
                “{snapshot.transcript}”
              </p>
            )}
            <span className="voice-deck-detail">{detail}</span>
          </div>
          <div className="voice-deck-side">
            <VoiceSpectrum state={snapshot.state} level={level} />
            <div className="voice-deck-actions">
              {showInterrupt && (
                <button
                  type="button"
                  className="voice-deck-button"
                  onClick={() => void controller.interrupt()}
                >
                  {snapshot.state === 'recording' ||
                  snapshot.state === 'transcribing'
                    ? 'Cancel'
                    : 'Interrupt'}
                </button>
              )}
              {snapshot.continuous && (
                <button
                  type="button"
                  className="voice-deck-button stop"
                  onClick={() => void controller.stopSession()}
                >
                  Stop session
                </button>
              )}
              {snapshot.state === 'error' && (
                <button
                  type="button"
                  className="voice-deck-button"
                  onClick={() => controller.dismissError()}
                >
                  Dismiss
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
