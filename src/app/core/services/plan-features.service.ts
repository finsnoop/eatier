import { Injectable, inject, signal } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, tap } from 'rxjs';
import { environment } from '../../../environments/environment';

export const ACTIVE_BUSINESS_KEY = 'itiyum_active_business';

export interface Entitlements {
  status: 'active' | 'trial' | 'expired' | 'none' | string;
  plan_id: string | null;
  plan_name: string;
  plan_code?: string;
  billing_cycle?: string;
  end_date?: string | null;
  trial_ends_at?: string | null;
  pending_change?: { plan_id: string; plan_name: string; effective_at: string; billing_cycle: string } | null;
  features: Record<string, boolean | number>;
  max_locations: number;
  max_menu_items: number;
  hasActivePlan: boolean;
}

export interface Location { id: string; business_name: string; slug: string; city: string | null; address: string | null; created_at: string; }

/** Owner-side plan features + subscription lifecycle (see backend routes/business-plan-features.js). */
@Injectable({ providedIn: 'root' })
export class PlanFeaturesService {
  private http = inject(HttpClient);
  private api = environment.apiUrl;
  private owner = `${environment.apiUrl}/business-owner`;

  readonly activeBusinessId = signal<string | null>(PlanFeaturesService.readActive());

  private static readActive(): string | null {
    try { return typeof localStorage !== 'undefined' ? localStorage.getItem(ACTIVE_BUSINESS_KEY) : null; } catch { return null; }
  }

  setActiveBusiness(id: string | null): void {
    try {
      if (id) localStorage.setItem(ACTIVE_BUSINESS_KEY, id); else localStorage.removeItem(ACTIVE_BUSINESS_KEY);
    } catch { /* storage unavailable */ }
    this.activeBusinessId.set(id);
  }

  // ---- subscription
  me(): Observable<{ entitlements: Entitlements; usage?: { locations: number } }> { return this.http.get<any>(`${this.api}/subscriptions/me`); }
  plans(userType = 'business_owner'): Observable<any> { return this.http.get<any>(`${this.api}/subscriptions/plans`, { params: { userType } }); }
  quote(planId: string, billingCycle: string): Observable<any> { return this.http.get<any>(`${this.api}/subscriptions/quote`, { params: { planId, billingCycle } }); }
  scheduleChange(planId: string, billingCycle: string): Observable<any> { return this.http.post(`${this.api}/subscriptions/change`, { planId, billingCycle }); }
  cancelChange(): Observable<any> { return this.http.delete(`${this.api}/subscriptions/change`); }

  // ---- locations
  locations(): Observable<{ locations: Location[]; max_locations: number; can_add: boolean; plan_name: string }> { return this.http.get<any>(`${this.owner}/locations`); }
  addLocation(body: { name: string; city?: string; address?: string; phone?: string }): Observable<any> { return this.http.post(`${this.owner}/locations`, body); }

  // ---- orders
  orders(status?: string): Observable<any> {
    let params = new HttpParams();
    if (status) params = params.set('status', status);
    return this.http.get<any>(`${this.owner}/orders`, { params });
  }
  setOrderStatus(id: string, status: string, reason?: string): Observable<any> { return this.http.patch(`${this.owner}/orders/${id}/status`, { status, reason }); }

  // ---- loyalty
  loyalty(): Observable<any> { return this.http.get<any>(`${this.owner}/loyalty`); }
  saveLoyalty(body: { visits_required: number; reward_description: string; is_active: boolean }): Observable<any> { return this.http.put(`${this.owner}/loyalty`, body); }
  loyaltyMembers(q = ''): Observable<any> { return this.http.get<any>(`${this.owner}/loyalty/members`, { params: q ? { q } : {} }); }
  redeem(memberId: string): Observable<any> { return this.http.post(`${this.owner}/loyalty/members/${memberId}/redeem`, {}); }
  stamp(email: string): Observable<any> { return this.http.post(`${this.owner}/loyalty/stamp`, { email }); }

  // ---- brand + social
  brand(): Observable<any> { return this.http.get<any>(`${this.owner}/brand`); }
  saveSocial(social_links: Record<string, string>): Observable<any> { return this.http.put(`${this.owner}/brand/social`, { social_links }); }
  saveStyle(body: { brand_color: string; brand_logo_url: string }): Observable<any> { return this.http.put(`${this.owner}/brand/style`, body); }

  // ---- marketing
  marketing(): Observable<any> { return this.http.get<any>(`${this.owner}/marketing`); }
  subscribers(): Observable<any> { return this.http.get<any>(`${this.owner}/marketing/subscribers`); }
  sendCampaign(subject: string, body: string): Observable<any> { return this.http.post(`${this.owner}/marketing/campaigns`, { subject, body }); }

  // ---- API + webhooks
  apiKey(): Observable<any> { return this.http.get<any>(`${this.api}/api-access/key`); }
  issueApiKey(): Observable<any> { return this.http.post(`${this.api}/api-access/key`, {}); }
  revokeApiKey(): Observable<any> { return this.http.delete(`${this.api}/api-access/key`); }
  webhooks(): Observable<any> { return this.http.get<any>(`${this.api}/webhooks`); }
  addWebhook(url: string, events: string[]): Observable<any> { return this.http.post(`${this.api}/webhooks`, { url, events }); }
  updateWebhook(id: string, body: any): Observable<any> { return this.http.patch(`${this.api}/webhooks/${id}`, body); }
  testWebhook(id: string): Observable<any> { return this.http.post(`${this.api}/webhooks/${id}/test`, {}); }
  deleteWebhook(id: string): Observable<any> { return this.http.delete(`${this.api}/webhooks/${id}`); }

  // ---- support (any signed-in user)
  tickets(): Observable<any> { return this.http.get<any>(`${this.api}/support/tickets`); }
  openTicket(body: { subject: string; message: string; category: string }): Observable<any> { return this.http.post(`${this.api}/support/tickets`, body); }
  closeTicket(id: string): Observable<any> { return this.http.post(`${this.api}/support/tickets/${id}/close`, {}); }

  // ---- diner side
  myLoyaltyCards(): Observable<any> { return this.http.get<any>(`${this.api}/loyalty/me`); }
  venueLoyalty(businessId: string): Observable<any> { return this.http.get<any>(`${this.api}/loyalty/business/${businessId}`); }
  subscribeNewsletter(body: { businessId: string; email: string; name?: string; consent: boolean }): Observable<any> {
    return this.http.post(`${this.api}/marketing/subscribe`, body);
  }
}

/** Admin oversight (backend routes/admin-billing.js). */
@Injectable({ providedIn: 'root' })
export class AdminBillingService {
  private http = inject(HttpClient);
  private base = `${environment.apiUrl}/admin/billing`;

  overview(): Observable<any> { return this.http.get(`${this.base}/overview`); }
  plans(): Observable<any> { return this.http.get(`${this.base}/plans`); }
  updatePlan(id: string, body: any): Observable<any> { return this.http.patch(`${this.base}/plans/${id}`, body); }
  subscriptions(params: Record<string, string>): Observable<any> { return this.http.get(`${this.base}/subscriptions`, { params }); }
  userDetail(userId: string): Observable<any> { return this.http.get(`${this.base}/subscriptions/user/${userId}`); }
  setSubscription(userId: string, body: any): Observable<any> { return this.http.post(`${this.base}/subscriptions/user/${userId}`, body); }
  cancelPending(userId: string): Observable<any> { return this.http.delete(`${this.base}/subscriptions/user/${userId}/pending`); }
  events(): Observable<any> { return this.http.get(`${this.base}/events`); }
  runLifecycle(): Observable<any> { return this.http.post(`${this.base}/lifecycle/run`, {}); }
  payments(params: Record<string, string>): Observable<any> { return this.http.get(`${this.base}/payments`, { params }); }
  confirmPayment(ref: string): Observable<any> { return this.http.post(`${this.base}/payments/${encodeURIComponent(ref)}/confirm`, {}); }
  rejectPayment(ref: string, reason: string): Observable<any> { return this.http.post(`${this.base}/payments/${encodeURIComponent(ref)}/reject`, { reason }); }
  support(status: string): Observable<any> { return this.http.get(`${this.base}/support`, { params: { status } }); }
  updateTicket(id: string, body: any): Observable<any> { return this.http.patch(`${this.base}/support/${id}`, body); }
  integrations(): Observable<any> { return this.http.get(`${this.base}/integrations`); }
  disableWebhook(id: string): Observable<any> { return this.http.post(`${this.base}/integrations/webhooks/${id}/disable`, {}); }
  revokeKey(userId: string): Observable<any> { return this.http.post(`${this.base}/integrations/api-keys/${userId}/revoke`, {}); }
}

/** Human message from an API error, preferring the server's safe `error` text. */
export function apiError(err: any, fallback = 'Something went wrong. Please try again.'): string {
  const msg = err?.error?.error;
  return typeof msg === 'string' && msg.length < 300 ? msg : fallback;
}
