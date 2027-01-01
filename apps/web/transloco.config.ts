// transloco-keys-manager: finds keys used in templates and code but missing from the JSON.
// Run through `pnpm i18n:check` (part of `pnpm lint`).
const config = {
  rootTranslationsPath: 'src/i18n/',
  langs: ['en', 'ru'],
  keysManager: {
    // App code and feature libraries; specs of the core library use throwaway keys.
    // Each feature's src (not the feature root: its node_modules hold other packages' code).
    input: [
      'src/app',
      '../../libs/web/core/src/auth',
      '../../libs/web/ui/src',
      '../../libs/web/features/auth/src',
      '../../libs/web/features/settings/src',
      '../../libs/web/features/family/src',
      '../../libs/web/features/upload/src',
      '../../libs/web/features/gallery/src',
      '../../libs/web/features/trash/src',
      '../../libs/web/features/people/src',
      '../../libs/web/features/shared-album/src',
    ],
    output: 'src/i18n',
    unflat: true,
  },
  scopePathMap: {
    dev: 'src/i18n/dev',
    auth: 'src/i18n/auth',
    settings: 'src/i18n/settings',
    family: 'src/i18n/family',
    upload: 'src/i18n/upload',
    gallery: 'src/i18n/gallery',
    trash: 'src/i18n/trash',
    people: 'src/i18n/people',
    'shared-album': 'src/i18n/shared-album',
  },
};

export default config;
