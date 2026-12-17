const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');

module.exports = {
  packagerConfig: {
    asar: true,
    // Sin extensión: forge usa icon.icns en macOS e icon.ico en Windows.
    icon: 'build/icons/icon',
    // Lo que solo hace falta para desarrollar no entra en la app.
    ignore: [/^\/(test|docs|build|out)(\/|$)/, /^\/\.github(\/|$)/, /^\/eslint\.config\.js$/],
  },
  rebuildConfig: {},
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: {
        setupIcon: 'build/icons/icon.ico',
      },
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin', 'linux'],
    },
    {
      name: '@electron-forge/maker-deb',
      config: {
        options: {
          icon: 'build/icons/icon.png',
          categories: ['Development'],
        },
      },
    },
    // El maker de RPM (electron-installer-redhat) no es compatible con rpmbuild >= 4.19
    // (Ubuntu 24.04 / Fedora recientes). En Linux se distribuyen .deb y .zip portable.
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-auto-unpack-natives',
      config: {},
    },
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
