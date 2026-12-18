import { AudioLines, Mic, Volume2, VolumeX } from 'lucide-react';
import { useSyncExternalStore, type CSSProperties } from 'react';
import type {
  VoiceController,
  VoiceSnapshot,
  VoiceState,
} from '../voice/voice-controller';

export function useVoiceSnapshot(controller: VoiceController): VoiceSnapshot {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
}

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

export function VoicePushToTalkButton({
  controller,
  disabled = false,
}: {
  controller: VoiceController;
  disabled?: boolean;
}) {
  const snapshot = useVoiceSnapshot(controller);
  const recording = snapshot.state === 'recording';
  const busy =
    snapshot.state === 'transcribing' ||
    snapshot.state === 'thinking' ||
    snapshot.state === 'speaking';
  const unavailable = snapshot.continuous || (busy && !recording);
  const isDisabled = disabled || unavailable || snapshot.state === 'listening';

  const title = snapshot.continuous
    ? 'Continuous conversation is active. Stop the session first.'
    : recording
      ? 'Stop recording and transcribe'
      : busy
        ? 'Wait for the current voice response to finish'
        : 'Push to talk';

  return (
    <button
      type="button"
      className={`composer-tool voice-mic-button${recording ? ' active recording' : ''}`}
      aria-label={recording ? 'Stop recording' : 'Push to talk'}
      aria-pressed={recording}
      title={title}
      disabled={isDisabled}
      onClick={() => void controller.togglePushToTalk()}
    >
      <Mic size={16} />
      {recording && <span className="voice-recording-dot" aria-hidden="true" />}
    </button>
  );
}

export function VoiceContinuousButton({
  controller,
  busyConversation = false,
}: {
  controller: VoiceController;
  busyConversation?: boolean;
}) {
  const snapshot = useVoiceSnapshot(controller);
  const active = snapshot.continuous;
  const canStart = snapshot.state === 'idle' || snapshot.state === 'error';
  const isDisabled =
    !active &&
    (busyConversation || (!canStart && snapshot.state !== 'listening'));

  const title = active
    ? 'Stop continuous conversation'
    : busyConversation
      ? 'Stop the current response before starting continuous conversation'
      : 'Start continuous conversation (hands-free)';

  return (
    <button
      type="button"
      className={`composer-tool voice-continuous-button${active ? ' active' : ''}`}
      aria-label={
        active
          ? 'Stop continuous conversation'
          : 'Start continuous conversation'
      }
      aria-pressed={active}
      title={title}
      disabled={isDisabled}
      onClick={() => void controller.toggleContinuous()}
    >
      <AudioLines size={16} />
    </button>
  );
}

export function VoiceSpeakToggle({
  enabled,
  available,
  model,
  providerName,
  onToggle,
}: {
  enabled: boolean;
  available: boolean;
  model?: string;
  providerName?: string;
  onToggle: () => void;
}) {
  const title = !available
    ? providerName
      ? `Text-to-speech is not enabled for ${providerName}. Configure it in provider settings.`
      : 'Choose a provider with text-to-speech enabled to hear replies.'
    : enabled
      ? `Spoken replies on${model ? ` (${model})` : ''}`
      : `Speak replies${model ? ` with ${model}` : ''}`;

  return (
    <button
      type="button"
      className={`composer-tool voice-speak-button${enabled && available ? ' active' : ''}`}
      aria-label={
        enabled && available
          ? 'Disable spoken replies'
          : 'Enable spoken replies'
      }
      aria-pressed={enabled && available}
      title={title}
      disabled={!available}
      onClick={onToggle}
    >
      {enabled && available ? <Volume2 size={16} /> : <VolumeX size={16} />}
    </button>
  );
}

export function VoiceSessionBar({
  controller,
}: {
  controller: VoiceController;
}) {
  const snapshot = useVoiceSnapshot(controller);
  const visible =
    snapshot.state !== 'idle' || snapshot.continuous || Boolean(snapshot.error);
  if (!visible) return null;

  const waveformActive =
    snapshot.state === 'listening' ||
    snapshot.state === 'recording' ||
    snapshot.state === 'speaking';
  const showInterrupt =
    snapshot.state === 'recording' ||
    snapshot.state === 'transcribing' ||
    snapshot.state === 'thinking' ||
    snapshot.state === 'speaking';

  return (
    <section
      className={`voice-session-bar state-${snapshot.state}`}
      aria-live="polite"
      aria-label="Voice session"
    >
      <div className="voice-session-status">
        <span
          className={`voice-status-dot ${snapshot.state}`}
          aria-hidden="true"
        />
        <div className="voice-session-copy">
          <strong>{voiceStateLabel(snapshot.state)}</strong>
          <span>{voiceStateDetail(snapshot)}</span>
        </div>
      </div>
      <div
        className={`voice-waveform${waveformActive ? ' active' : ''}`}
        aria-hidden="true"
      >
        {[0, 1, 2, 3, 4].map((bar) => {
          const height =
            waveformActive && snapshot.state !== 'speaking'
              ? Math.max(
                  4,
                  Math.round(4 + snapshot.audioLevel * (12 + (bar % 3) * 4.5)),
                )
              : 4;
          return (
            <span
              key={bar}
              style={
                {
                  height: `${height}px`,
                  '--voice-bar-delay': `${bar * 90}ms`,
                } as CSSProperties
              }
            />
          );
        })}
      </div>
      {snapshot.transcript && (
        <span className="voice-transcript-preview" title={snapshot.transcript}>
          “{snapshot.transcript}”
        </span>
      )}
      <div className="voice-session-actions">
        {showInterrupt && (
          <button
            type="button"
            className="voice-action-button"
            onClick={() => void controller.interrupt()}
          >
            {snapshot.state === 'recording' || snapshot.state === 'transcribing'
              ? 'Cancel'
              : 'Interrupt'}
          </button>
        )}
        {snapshot.continuous && (
          <button
            type="button"
            className="voice-action-button stop"
            onClick={() => void controller.stopSession()}
          >
            Stop session
          </button>
        )}
        {snapshot.state === 'error' && (
          <button
            type="button"
            className="voice-action-button"
            onClick={() => controller.dismissError()}
          >
            Dismiss
          </button>
        )}
      </div>
    </section>
  );
}
