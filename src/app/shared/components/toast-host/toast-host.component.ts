import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ToastService } from '../../../core/services/toast.service';

@Component({
  selector: 'app-toast-host',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="toast-host" aria-live="polite">
      @for (toast of toastService.toasts(); track toast.id) {
        <div class="toast" [class.toast-error]="toast.type === 'error'" [class.toast-success]="toast.type === 'success'" [class.toast-info]="toast.type === 'info'">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="toast-icon" width="18" height="18">
            @if (toast.type === 'error') { <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/> }
            @else if (toast.type === 'success') { <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/> }
            @else { <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/> }
          </svg>
          <span class="toast-msg">{{ toast.message }}</span>
          <button type="button" class="toast-close" (click)="toastService.dismiss(toast.id)" aria-label="Dismiss">&times;</button>
        </div>
      }
    </div>
  `,
  styles: [`
    .toast-host {
      position: fixed;
      bottom: 1rem;
      right: 1rem;
      left: 1rem;
      z-index: 99999;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      max-width: 100%;
      pointer-events: none;
    }
    @media (min-width: 640px) {
      .toast-host {
        left: auto;
        max-width: 320px;
      }
    }
    .toast {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
      padding: 0.75rem 0.875rem;
      border-radius: 10px;
      font-size: 0.85rem;
      line-height: 1.4;
      box-shadow: 0 8px 24px rgba(0,0,0,0.12);
      animation: toastIn 0.25s ease-out;
      border: 1px solid transparent;
      background: #fff;
      color: #1E293B;
      pointer-events: auto;
    }
    .toast-icon { 
      flex-shrink: 0; 
      margin-top: 1px; 
      width: 18px;
      height: 18px;
    }
    .toast-msg { 
      flex: 1; 
      word-break: break-word;
    }
    .toast-close { 
      border: none; 
      background: none; 
      color: inherit; 
      opacity: 0.6; 
      cursor: pointer; 
      font-size: 1.1rem; 
      line-height: 1;
      padding: 0;
      width: 20px;
      height: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .toast-close:hover { opacity: 1; }
    .toast-error { background: #FEF2F2; color: #B91C1C; border-color: #FECACA; }
    .toast-success { background: #ECFDF5; color: #047857; border-color: #A7F3D0; }
    .toast-info { background: #EFF6FF; color: #1D4ED8; border-color: #BFDBFE; }
    @keyframes toastIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
  `]
})
export class ToastHostComponent {
  readonly toastService = inject(ToastService);
}
