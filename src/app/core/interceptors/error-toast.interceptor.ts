import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { catchError, throwError } from 'rxjs';

import { ToastService } from '../services/toast.service';
import { inject } from '@angular/core';

/**
 * Global error-handling interceptor.
 * Converts any failed MUTATION request (POST/PUT/PATCH/DELETE) — and all 5xx
 * server errors — into a user-friendly toast so nothing ever fails silently.
 * Reads the backend's own message (error.error.error) when present.
 */
export const errorToastInterceptor: HttpInterceptorFn = (req, next) => {
  const toast = inject(ToastService);

  return next(req).pipe(
    catchError((error: HttpErrorResponse) => {
      const isRead = req.method === 'GET' || req.method === 'HEAD';
      const is401 = error && error.status === 401; // handled by the auth interceptor

      // Only surface errors that matter to the user (mutations + server errors).
      if (!isRead && !is401 && error) {
        const message = friendlyError(error);
        toast.show(message, error.status >= 500 ? 'error' : 'info');
      }

      return throwError(() => error);
    })
  );
};

/**
 * Map an HttpErrorResponse to a human-friendly message.
 */
function friendlyError(error: HttpErrorResponse): string {
  // Prefer the backend's own message (most specific and already friendly).
  const server = error.error?.error || error.error?.message;
  if (typeof server === 'string' && server.trim()) {
    return server;
  }

  switch (error.status) {
    case 400:
      return 'That request couldn\u2019t be processed. Please check your details and try again.';
    case 402:
    case 403:
      return 'You don\u2019t have permission to do that, or you need to upgrade your plan.';
    case 404:
      return 'We couldn\u2019t find what you were looking for. It may have been removed.';
    case 409:
      return 'This action conflicts with existing data. Please refresh and try again.';
    case 401:
      return 'Your session has expired. Please sign in again.';
    default:
      return 'Something went wrong on our end. Please try again in a moment.';
  }
}
