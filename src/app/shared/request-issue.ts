import { Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';

export interface RequestIssue {
  title: string;
  message: string;
  action: string;
  link?: string;
  resetFilters?: boolean;
}

// Pick messages locally. An upstream proxy or SQL driver can return arbitrary text.
export function requestIssue(error: any, subject: string): RequestIssue {
  const status = error?.status;
  const body = error?.error;
  if (status === 404 && (body?.code === 'BUSINESS_PROFILE_MISSING' || body?.error === 'Business not found')) {
    return {
      title: 'No restaurant profile found',
      message: 'Open your business overview to add restaurant details or request access to an existing listing.',
      action: 'Open business overview', link: '../overview'
    };
  }
  if (status === 401) return {
    title: 'Sign in again', message: 'Your session has expired. Sign in to continue.',
    action: 'Sign in', link: '/login'
  };
  // Plan limit (feature not in the current subscription): offer the upgrade, not "permission denied"
  if (status === 403 && body?.requiredFeature) return {
    title: 'Upgrade to unlock ' + subject,
    message: `Your ${body.plan ? body.plan + ' ' : ''}plan does not include ${subject}. Upgrade your plan to get access.`,
    action: 'View plans', link: '../accounts'
  };
  if (status === 403) return {
    title: 'Access restricted', message: 'This account does not have permission to view ' + subject + '.',
    action: 'Visit the help centre', link: '/help'
  };
  if (status === 400 && ['INVALID_DATE_RANGE','INVALID_RATING','INVALID_PAGE'].includes(body?.code)) {
    return { title: 'Check your filters', message: 'Clear the filters and choose a valid range.', action: 'Reset filters', resetFilters: true };
  }
  const message = status === 0 ? 'Check your internet connection and try again.'
    : status === 429 ? 'Too many requests. Wait a moment before trying again.'
    : status === 404 ? 'This information could not be found. Check the link or refresh the page.'
    : 'We could not retrieve the latest information. Try again in a moment.';
  return { title: 'We could not load ' + subject, message, action: 'Try again' };
}

@Component({
  selector: 'app-request-issue',
  standalone: true,
  imports: [RouterLink],
  template: `
    <section class="empty-state" role="alert">
      <h2>{{ issue().title }}</h2>
      <p>{{ issue().message }}</p>
      @if (issue().link; as target) {
        <a class="btn-primary" [routerLink]="target">{{ issue().action }}</a>
      } @else {
        <button type="button" class="btn-primary" (click)="retry.emit()">{{ issue().action }}</button>
      }
    </section>
  `,
  styles: [`
    section { padding: clamp(18px,3vw,36px); text-align: center; }
    h2 { color: #344b5d; font: 600 1.45rem/1.25 var(--display-font); }
    p { max-width: 58ch; margin: .75rem auto 1rem; color: #566673; }
    .btn-primary { display: inline-flex; align-items: center; text-decoration: none; padding: .7rem 1rem; cursor: pointer; }
  `]
})
export class RequestIssueComponent {
  readonly issue = input.required<RequestIssue>();
  readonly retry = output<void>();
}
