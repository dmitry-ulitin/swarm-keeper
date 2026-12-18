import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideWebCore } from '@swarm-keeper/web-core';
// The icons' own entry: the web-ui barrel would put Material's date and snack-bar code in the
// first download.
import { provideIcons } from '@swarm-keeper/web-ui/icons';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    provideWebCore(),
    provideIcons(),
  ],
};
