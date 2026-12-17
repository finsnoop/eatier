import { ApplicationConfig, provideBrowserGlobalErrorListeners, provideZoneChangeDetection } from '@angular/core';
import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import { TitleStrategy } from '@angular/router';

import { SeoTitleStrategy } from './core/seo/seo-title.strategy';
import { authInterceptor } from './core/interceptors/auth.interceptor';
import { errorToastInterceptor } from './core/interceptors/error-toast.interceptor';
import { provideRouter, withViewTransitions } from '@angular/router';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes, withViewTransitions({
      skipInitialTransition: true,
      onViewTransitionCreated: ({ transition }) => {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) transition.skipTransition();
      }
    })),
    { provide: TitleStrategy, useClass: SeoTitleStrategy },
    provideHttpClient(
      withFetch(),
      withInterceptors([authInterceptor, errorToastInterceptor])
    )
  ]
};
