import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { catchError, switchMap, throwError } from 'rxjs';

import { AuthService } from '../services/auth.service';
import { Router } from '@angular/router';
import { inject } from '@angular/core';
import { environment } from '../../../environments/environment';

function isOwnApiRequest(url: string): boolean {
  const api = environment.apiUrl.replace(/\/+$/, '');
  if (/^https?:\/\//i.test(api)) {
    return url === api || url.startsWith(api + '/');
  }
  // Relative API base (e.g. '/api'): accept same-origin relative URLs only
  if (/^https?:\/\//i.test(url) || url.startsWith('//')) {
    try {
      if (typeof window === 'undefined') return false;
      const parsed = new URL(url);
      return parsed.origin === window.location.origin && parsed.pathname.startsWith(api + '/');
    } catch {
      return false;
    }
  }
  return url === api || url.startsWith(api + '/');
}

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const authService = inject(AuthService);
  const router = inject(Router);

  // SECURITY: only send credentials to our own API. Anything else (geolocation,
  // maps, news images, third-party APIs) must never receive the bearer token or
  // cookies, otherwise a third party could capture the user's session.
  if (!isOwnApiRequest(req.url)) {
    return next(req);
  }

  // The session is the httpOnly cookie, sent via withCredentials. Legacy code that still
  // builds `Authorization: Bearer <localStorage value>` now produces "Bearer null";
  // drop any Authorization header that is not a real JWT so it cannot mask the cookie.
  const prepare = (r: typeof req) => {
    let out = r.clone({ withCredentials: true });
    const auth = out.headers.get('Authorization');
    if (auth !== null && !/^Bearer [\w-]+\.[\w-]+\.[\w-]*$/.test(auth)) {
      out = out.clone({ headers: out.headers.delete('Authorization') });
    }
    return out;
  };
  const authReq = prepare(req);

  return next(authReq).pipe(
    catchError((error: HttpErrorResponse) => {
      // List of public endpoints that should NOT trigger auth redirects
      const publicEndpoints = [
        '/auth/login',
        '/auth/register',
        '/auth/refresh',
        '/businesses',  // Public business discovery
        '/specialists',  // Public specialist discovery
        '/public/specialists',  // Public specialist discovery (alternative endpoint)
        '/blog',  // Public blog
        '/ads-public',  // Public ads
        '/public',  // Other public endpoints
        '/reviews/business',  // Public reviews for businesses
        '/menus/business',  // Public menus for businesses
        '/insights/track'  // Public analytics tracking (pageview, contact, share, etc.)
      ];

      // Check if this is a public endpoint
      const isPublicEndpoint = publicEndpoints.some(endpoint => req.url.includes(endpoint));

      // If we get a 401 error and it's not a public endpoint
      if (error.status === 401 && !isPublicEndpoint) {
        // Try to refresh the token
        return authService.refreshToken().pipe(
          // The refresh call rotated the cookies; retry with them
          switchMap(() => next(prepare(req))),
          catchError((refreshError) => {
            // If refresh fails, logout and redirect to login
            // Save current URL for redirect after login
            const currentUrl = window.location.pathname + window.location.search;
            localStorage.setItem('itiyum_redirect_url', currentUrl);
            
            authService.logout();
            router.navigate(['/login']);
            return throwError(() => refreshError);
          })
        );
      }

      return throwError(() => error);
    })
  );
};

