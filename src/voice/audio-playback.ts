import type { SpeechAudio } from './speech-playback-queue';

function abortError(): Error {
  const error = new Error('Audio playback was stopped.');
  error.name = 'AbortError';
  return error;
}

export async function playAudioInBrowser(
  audio: SpeechAudio,
  options: { signal: AbortSignal; requestId: string },
): Promise<void> {
  if (options.signal.aborted) throw abortError();
  if (typeof Audio === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Audio playback is not supported in this environment.');
  }

  const blob = new Blob([audio.audio as BlobPart], {
    type: audio.mimeType || 'audio/mpeg',
  });
  const url = URL.createObjectURL(blob);
  const element = new Audio();
  element.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      element.removeEventListener('ended', onEnded);
      element.removeEventListener('error', onError);
      options.signal.removeEventListener('abort', onAbort);
      try {
        element.pause();
        element.removeAttribute('src');
        element.load();
      } catch {
        // Ignore media element cleanup errors.
      }
      URL.revokeObjectURL(url);
    };

    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };

    const onEnded = () => settle();
    const onError = () =>
      settle(
        new Error(
          'The synthesized audio could not be played. Check your audio output device and try again.',
        ),
      );
    const onAbort = () => settle(abortError());

    element.addEventListener('ended', onEnded);
    element.addEventListener('error', onError);
    options.signal.addEventListener('abort', onAbort, { once: true });
    element.src = url;
    try {
      void element.play().catch((error: unknown) => {
        if (
          options.signal.aborted ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          settle(abortError());
          return;
        }
        settle(
          new Error(
            error instanceof Error
              ? `The spoken response could not be played: ${error.message}`
              : 'The spoken response could not be played.',
          ),
        );
      });
    } catch (error) {
      settle(
        error instanceof Error
          ? new Error(
              `The spoken response could not be played: ${error.message}`,
            )
          : new Error('The spoken response could not be played.'),
      );
    }
  });
}
