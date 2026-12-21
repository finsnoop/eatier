import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

/**
 * Restaurant money and growth tools (backend: merchant-payments, merchant-billing,
 * merchant-revenue, merchant-delivery). Requests carry X-Business-Id via the auth interceptor.
 */
@Injectable({ providedIn: 'root' })
export class MerchantMoneyService {
  private http = inject(HttpClient);
  private base = `${environment.apiUrl}/business-owner`;

  // ---- payment accounts (diners pay the restaurant directly)
  payments(): Observable<any> { return this.http.get(`${this.base}/payments`); }
  banks(): Observable<{ banks: { name: string; code: string }[] }> { return this.http.get<any>(`${this.base}/payments/banks`); }
  saveVerification(body: any): Observable<any> { return this.http.put(`${this.base}/payments/verification`, body); }
  connectPaystack(body: any): Observable<any> { return this.http.post(`${this.base}/payments/paystack`, body); }
  connectZapper(body: { merchantId: string; siteId: string; apiKey: string }): Observable<any> { return this.http.post(`${this.base}/payments/zapper`, body); }
  disconnect(provider: string): Observable<any> { return this.http.delete(`${this.base}/payments/${provider}`); }
  commissions(): Observable<any> { return this.http.get(`${this.base}/payments/commissions`); }

  // ---- Itiyum invoices
  billing(): Observable<any> { return this.http.get(`${this.base}/billing`); }
  invoice(id: string): Observable<any> { return this.http.get(`${this.base}/billing/invoices/${id}`); }
  invoiceHtml(id: string): Observable<string> { return this.http.get(`${this.base}/billing/invoices/${id}/html`, { responseType: 'text' }); }
  payInvoice(id: string, saveCard: boolean): Observable<{ paymentUrl: string; reference: string }> {
    return this.http.post<any>(`${this.base}/billing/invoices/${id}/pay`, { saveCard });
  }
  removeCard(): Observable<any> { return this.http.delete(`${this.base}/billing/card`); }

  // ---- promotions
  adProducts(): Observable<any> { return this.http.get(`${this.base}/revenue/promotions/products`); }
  quotePromotion(body: any): Observable<any> { return this.http.post(`${this.base}/revenue/promotions/quote`, body); }
  promotions(): Observable<any> { return this.http.get(`${this.base}/revenue/promotions`); }
  buyPromotion(body: any): Observable<any> { return this.http.post(`${this.base}/revenue/promotions`, body); }
  cancelPromotion(id: string): Observable<any> { return this.http.post(`${this.base}/revenue/promotions/${id}/cancel`, {}); }

  // ---- event requests + reservations
  leads(): Observable<any> { return this.http.get(`${this.base}/revenue/leads`); }
  respondLead(id: string, accept: boolean): Observable<any> { return this.http.post(`${this.base}/revenue/leads/${id}/${accept ? 'accept' : 'decline'}`, {}); }
  deposits(): Observable<any> { return this.http.get(`${this.base}/revenue/deposits`); }
  saveDeposits(body: any): Observable<any> { return this.http.put(`${this.base}/revenue/deposits`, body); }
  reservationUsage(): Observable<any> { return this.http.get(`${this.base}/revenue/reservations/usage`); }

  // ---- delivery
  deliverySettings(): Observable<any> { return this.http.get(`${this.base}/delivery/settings`); }
  saveDeliverySettings(body: any): Observable<any> { return this.http.put(`${this.base}/delivery/settings`, body); }
  drivers(): Observable<any> { return this.http.get(`${this.base}/delivery/drivers`); }
  addDriver(body: { name: string; phone: string; vehicle?: string }): Observable<any> { return this.http.post(`${this.base}/delivery/drivers`, body); }
  updateDriver(id: string, body: any): Observable<any> { return this.http.patch(`${this.base}/delivery/drivers/${id}`, body); }
  deliveries(scope: 'active' | 'all' = 'active'): Observable<any> { return this.http.get(`${this.base}/delivery/deliveries`, { params: { scope } }); }
  delivery(orderId: string): Observable<any> { return this.http.get(`${this.base}/delivery/deliveries/${orderId}`); }
  assignDriver(orderId: string, driverId: string): Observable<any> { return this.http.post(`${this.base}/delivery/deliveries/${orderId}/assign`, { driverId }); }
  setDeliveryStatus(orderId: string, status: string, note?: string): Observable<any> {
    return this.http.post(`${this.base}/delivery/deliveries/${orderId}/status`, { status, note });
  }
}

/** Open trusted server-rendered HTML (an invoice) in a new tab without a second login. */
export function openHtml(html: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export const money = (n: any): string => `R${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
