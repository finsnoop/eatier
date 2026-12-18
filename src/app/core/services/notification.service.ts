import { RequestIssue, requestIssue } from '../../shared/request-issue';
import { Injectable, inject, signal } from '@angular/core';
import { Observable, catchError, of, tap } from 'rxjs';

import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

export interface Notification {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error' | 'booking' | 'review' | 'message';
  title: string;
  message: string;
  timestamp?: Date;
  created_at?: string;
  read: boolean;
  is_read?: boolean;
  read_at?: string;
  actionUrl?: string;
  action_url?: string;
  icon?: string;
  data?: {
    action_url?: string;
    icon?: string;
    [key: string]: any;
  };
  user_id?: string;
  tenant_id?: string;
}

@Injectable({
  providedIn: 'root'
})
export class NotificationService {
  private http = inject(HttpClient);
  private apiUrl = environment.apiUrl;

  notifications = signal<Notification[]>([]);
  unreadCount = signal<number>(0);
  isLoading = signal<boolean>(false);
  readonly loadIssue = signal<RequestIssue | null>(null);
  private requestVersion = 0;

  loadNotifications(): void {
    const version = ++this.requestVersion;
    this.loadIssue.set(null);
    this.isLoading.set(true);
    this.notifications.set([]);
    this.updateUnreadCount();
    this.http.get<Notification[] | { notifications: Notification[] }>(this.apiUrl + '/notifications')
      .subscribe({
        next: response => {
          if (version !== this.requestVersion) return;
          const items = Array.isArray(response) ? response : response?.notifications;
          if (!Array.isArray(items) || items.some(item => !item?.id)) {
            this.loadIssue.set(requestIssue(null, 'notifications'));
          } else {
            this.notifications.set(items.map(item => {
              const action = item.action_url || item.data?.action_url || item.actionUrl;
              const actionUrl = action?.startsWith('/') && !action.startsWith('//') ? action : undefined;
              return { ...item, read: item.read ?? item.is_read ?? false, actionUrl,
                data: { ...item.data, action_url: actionUrl } };
            }));
            this.updateUnreadCount();
          }
          this.isLoading.set(false);
        },
        error: error => {
          if (version !== this.requestVersion) return;
          this.loadIssue.set(requestIssue(error, 'notifications'));
          this.isLoading.set(false);
        }
      });
  }

  markAsRead(notificationId: string): Observable<any> {
    return this.http.patch(`${this.apiUrl}/notifications/${notificationId}/read`, {})
      .pipe(
        tap(() => {
          const notifications = this.notifications();
          const updated = notifications.map(n =>
            n.id === notificationId ? { ...n, read: true } : n
          );
          this.notifications.set(updated);
          this.updateUnreadCount();
        }),
        catchError(() => of(null))
      );
  }

  markAllAsRead(): void {
    this.http.patch(`${this.apiUrl}/notifications/read-all`, {})
      .pipe(
        tap(() => {
          const notifications = this.notifications();
          const updated = notifications.map(n => ({ ...n, read: true }));
          this.notifications.set(updated);
          this.updateUnreadCount();
        }),
        catchError(() => of(null))
      )
      .subscribe();
  }

  deleteNotification(notificationId: string): Observable<any> {
    return this.http.delete(`${this.apiUrl}/notifications/${notificationId}`)
      .pipe(
        tap(() => {
          const notifications = this.notifications();
          const updated = notifications.filter(n => n.id !== notificationId);
          this.notifications.set(updated);
          this.updateUnreadCount();
        }),
        catchError(() => of(null))
      );
  }

  private updateUnreadCount(): void {
    const count = this.notifications().filter(n => !n.read).length;
    this.unreadCount.set(count);
  }

  getTimeAgo(timestamp?: Date | string): string {
    if (!timestamp) return 'Recently';

    const now = new Date();
    const diff = now.getTime() - new Date(timestamp).getTime();
    const seconds = Math.floor(diff / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) return `${days}d ago`;
    if (hours > 0) return `${hours}h ago`;
    if (minutes > 0) return `${minutes}m ago`;
    return 'Just now';
  }
}
