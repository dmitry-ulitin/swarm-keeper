import { isDevMode } from '@angular/core';
import { Routes } from '@angular/router';
import { AUTH_ROUTES } from '@swarm-keeper/feature-auth';
import { authGuard } from '@swarm-keeper/web-core';
import { DEV_ROUTES } from './dev/dev-routes';

const sharedAlbum = () =>
  import('@swarm-keeper/feature-shared-album').then((m) => m.SHARED_ALBUM_ROUTES);

/** The app's routes; `dev` adds the development-only pages. */
export function appRoutes(dev: boolean): Routes {
  return [
    ...(dev ? DEV_ROUTES : []),
    ...AUTH_ROUTES,
    // An album for friends without an account: no guard, with or without a session.
    { path: 's/:secret', loadChildren: sharedAlbum },
    // The address cut short on its way: the page says so, rather than ask to sign in.
    { path: 's', loadChildren: sharedAlbum },
    // Every signed-in screen sits in the shell (header and user menu).
    {
      path: '',
      loadComponent: () => import('./shell/shell').then((m) => m.Shell),
      canMatch: [authGuard],
      children: [
        {
          path: 'settings',
          loadComponent: () => import('./settings/settings-layout').then((m) => m.SettingsLayout),
          children: [
            { path: '', pathMatch: 'full', redirectTo: 'profile' },
            {
              path: 'family',
              loadChildren: () =>
                import('@swarm-keeper/feature-family').then((m) => m.FAMILY_ROUTES),
            },
            {
              path: 'downloads',
              loadChildren: () =>
                import('@swarm-keeper/feature-downloads').then((m) => m.DOWNLOADS_ROUTES),
            },
            {
              path: '',
              loadChildren: () =>
                import('@swarm-keeper/feature-settings').then((m) => m.SETTINGS_ROUTES),
            },
          ],
        },
        {
          path: 'upload',
          loadChildren: () => import('@swarm-keeper/feature-upload').then((m) => m.UPLOAD_ROUTES),
        },
        {
          path: 'documents',
          loadChildren: () =>
            import('@swarm-keeper/feature-documents').then((m) => m.DOCUMENTS_ROUTES),
        },
        {
          path: 'people',
          loadChildren: () => import('@swarm-keeper/feature-people').then((m) => m.PEOPLE_ROUTES),
        },
        {
          path: 'tags',
          loadChildren: () => import('@swarm-keeper/feature-documents').then((m) => m.TAGS_ROUTES),
        },
        {
          path: 'trash',
          loadChildren: () => import('@swarm-keeper/feature-trash').then((m) => m.TRASH_ROUTES),
        },
        {
          path: 'private-files/:familyId',
          loadChildren: () =>
            import('@swarm-keeper/feature-downloads').then((m) => m.PRIVATE_FILES_ROUTES),
        },
        // The members page used to live here; links in old emails and bookmarks still work.
        { path: 'family/members', pathMatch: 'full', redirectTo: '/settings/family' },
        // The timeline, the albums and the viewer. Last: the empty path matches everything above.
        {
          path: '',
          loadChildren: () => import('@swarm-keeper/feature-gallery').then((m) => m.GALLERY_ROUTES),
        },
      ],
    },
  ];
}

export const routes: Routes = appRoutes(isDevMode());
