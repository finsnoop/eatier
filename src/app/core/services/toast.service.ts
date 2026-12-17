import { Injectable, signal } from '@angular/core';

export interface ToastMessage {
  id: number;
  message: string;
  type: 'error' | 'success' | 'info';
}

@Injectable({ providedIn: 'root' })
export class ToastService {
  private _toasts = signal<ToastMessage[]>([]);
  private id = 0;

  readonly toasts = this._toasts.asReadonly();

  show(message: string, type: ToastMessage['type'] = 'error'): void {
    if (!message) return;
    const toast: ToastMessage = { id: ++this.id, message, type };
    this._toasts.update(arr => [...arr.slice(-3), toast]);
    setTimeout(() => this.dismiss(toast.id), 6500);
  }

  dismiss(id: number): void {
    this._toasts.update(arr => arr.filter(t => t.id !== id));
  }
}
