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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function activeBusinessId(): string | null {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem('itiyum_active_business') : null;
    return v && UUID.test(v) ? v : null;
  } catch {
    return null;
  }
}

// Areas that require sign-in (everything else is browsable as a guest)
const PROTECTED_PATH = /^\/(admin|business|dashboard|social|messages)(\/|$)/;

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
    // Multi-location owners: tell the API which venue the dashboard is working on.
    // The server still checks ownership; this only picks among the caller's own venues.
    const venue = activeBusinessId();
    if (venue && !out.headers.has('X-Business-Id')) {
      out = out.clone({ setHeaders: { 'X-Business-Id': venue } });
    }
    const auth = out.headers.get('Authorization');
    if (auth !== null && !/^Bearer [\w-]+\.[\w-]+\.[\w-]*$/.test(auth)) {
      out = out.clone({ headers: out.headers.delete('Authorization') });
    }
    return out;
  };
  const authReq = prepare(req);

  return next(authReq).pipe(
    catchError((error: HttpErrorResponse) => {
      const isAuthCall = /\/auth\/(login|register|refresh|logout|forgot-password|reset-password)/.test(req.url);

      // A 401 for a visitor who is not signed in is normal on public pages (favourites,
      // "can I review" checks...). Hand it to the caller; never force a login page.
      if (error.status !== 401 || isAuthCall || !authService.isAuthenticated()) {
        return throwError(() => error);
      }

      // Signed in but the access cookie expired: refresh once and retry
      return authService.refreshToken().pipe(
        switchMap(() => next(prepare(req))),
        catchError((refreshError) => {
          // Session really ended. Only pages that require sign-in send the user to the
          // login page; public pages simply continue as a guest.
          if (typeof window !== 'undefined' && PROTECTED_PATH.test(window.location.pathname)) {
            localStorage.setItem('itiyum_redirect_url', window.location.pathname + window.location.search);
            router.navigate(['/login']);
          }
          return throwError(() => refreshError);
        })
      );
    })
  );
};
