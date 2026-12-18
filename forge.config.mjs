import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import AutoUnpackNativesPlugin from '@electron-forge/plugin-auto-unpack-natives';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';

const config = {
  packagerConfig: {
    extraResource: ['skills', 'resources/speech'],
    extendInfo: {
      NSMicrophoneUsageDescription:
        'Chanakya uses your microphone for voice input and conversation.',
    },
    asar: {
      unpack: ['**/*.node', '**/*.so', '**/*.dylib', '**/*.dll'],
    },
    ignore: (file) => {
      if (!file) return false;
      return !(
        file.startsWith('/.vite') ||
        file === '/node_modules' ||
        file === '/node_modules/better-sqlite3' ||
        file.startsWith('/node_modules/better-sqlite3/') ||
        file === '/node_modules/node-addon-api' ||
        file.startsWith('/node_modules/node-addon-api/') ||
        file === '/node_modules/sherpa-onnx-node' ||
        file.startsWith('/node_modules/sherpa-onnx-node/') ||
        file.startsWith('/node_modules/sherpa-onnx-')
      );
    },
  },
  rebuildConfig: {
    // better-sqlite3 includes a stable N-API prebuild verified against Electron.
    // Rebuilding it with node-gyp would unnecessarily require a platform compiler.
    onlyModules: [],
  },
  makers: [
    new MakerSquirrel({}),
    new MakerZIP({}, ['darwin']),
    new MakerRpm({}),
    new MakerDeb({}),
  ],
  plugins: [
    new AutoUnpackNativesPlugin(),
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: 'src/main.js',
          config: 'vite.main.config.mjs',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.mjs',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.mjs',
        },
      ],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
