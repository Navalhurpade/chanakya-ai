import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  defaultLocalSpeechSettings,
  localSpeechSettingsSchema,
  type LocalSpeechSettings,
} from '../../shared/voice-contracts';

export type VoiceSettingsStore = {
  load(): Promise<LocalSpeechSettings>;
  get(): LocalSpeechSettings;
  save(input: LocalSpeechSettings): Promise<LocalSpeechSettings>;
};

export function createVoiceSettingsStore(filePath: string): VoiceSettingsStore {
  let cache: LocalSpeechSettings | null = null;
  let loading: Promise<LocalSpeechSettings> | null = null;
  let writeQueue: Promise<void> = Promise.resolve();

  async function readFromDisk(): Promise<LocalSpeechSettings> {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = localSpeechSettingsSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // Missing or unreadable settings fall back to the bundled defaults.
    }
    return defaultLocalSpeechSettings();
  }

  return {
    async load() {
      if (cache) return cache;
      if (!loading) {
        loading = readFromDisk()
          .then((settings) => {
            cache = settings;
            return settings;
          })
          .finally(() => {
            loading = null;
          });
      }
      return loading;
    },

    get() {
      return cache ?? defaultLocalSpeechSettings();
    },

    async save(input) {
      const next = localSpeechSettingsSchema.parse(input);
      cache = next;
      writeQueue = writeQueue
        .catch(() => {})
        .then(async () => {
          await fs.mkdir(path.dirname(filePath), { recursive: true });
          const temporary = `${filePath}.tmp`;
          await fs.writeFile(temporary, JSON.stringify(next, null, 2), 'utf8');
          await fs.rename(temporary, filePath);
        });
      await writeQueue;
      return next;
    },
  };
}
