import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';

@Component({
  selector: 'app-business-brand',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  styleUrl: './plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Brand &amp; Social</h1>
        <p>Link your social profiles on your restaurant page and give it your own colour and logo.</p>
      </div>
    </header>

    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    <div class="grid">
      <section class="card">
        <h2>Social media links</h2>
        @if (canSocial()) {
          <p class="hint">Shown as buttons on your public restaurant page. Use full https:// links.</p>
          @for (k of keys; track k.key) {
            <label class="field">{{ k.label }}
              <input [type]="k.key === 'whatsapp' ? 'tel' : 'url'" [placeholder]="k.placeholder" [(ngModel)]="social[k.key]" />
            </label>
          }
          <button type="button" class="btn-primary" (click)="saveSocial()">Save links</button>
        } @else {
          <p class="hint">Social Media Integration is included from the <strong>Basic</strong> plan.</p>
          <a class="btn-primary" routerLink="/business/accounts" [queryParams]="{ tab: 'billing' }">View plans</a>
        }
      </section>

      <section class="card">
        <h2>Custom branding</h2>
        @if (canBrand()) {
          <p class="hint">Your accent colour and logo appear on your restaurant page and digital card.</p>
          <label class="field">Brand colour
            <span class="row"><input type="color" [(ngModel)]="color" style="width:56px;height:40px;padding:2px" aria-label="Pick colour" />
              <input type="text" [(ngModel)]="color" maxlength="7" pattern="#[0-9a-fA-F]{6}" style="max-width:140px" aria-label="Hex colour" /></span>
          </label>
          <label class="field">Logo URL <span class="sub">Upload your logo on the Profile page and paste its link, or use an https:// image link</span>
            <input type="text" [(ngModel)]="logo" />
          </label>
          @if (logo) { <img [src]="logo" alt="Logo preview" style="max-height:64px;margin-bottom:.75rem" /> }
          <div class="row">
            <button type="button" class="btn-primary" (click)="saveStyle()">Save branding</button>
            <a class="btn-secondary" routerLink="/business/digital-card">Customise digital card</a>
          </div>
        } @else {
          <p class="hint">Custom Branding is included from the <strong>Professional</strong> plan.</p>
          <a class="btn-primary" routerLink="/business/accounts" [queryParams]="{ tab: 'billing' }">View plans</a>
        }
      </section>
    </div>
  </div>
  `
})
export class BusinessBrandComponent implements OnInit {
  private svc = inject(PlanFeaturesService);
  readonly keys = [
    { key: 'website', label: 'Website', placeholder: 'https://yourrestaurant.co.za' },
    { key: 'instagram', label: 'Instagram', placeholder: 'https://instagram.com/yourrestaurant' },
    { key: 'facebook', label: 'Facebook', placeholder: 'https://facebook.com/yourrestaurant' },
    { key: 'tiktok', label: 'TikTok', placeholder: 'https://tiktok.com/@yourrestaurant' },
    { key: 'x', label: 'X (Twitter)', placeholder: 'https://x.com/yourrestaurant' },
    { key: 'youtube', label: 'YouTube', placeholder: 'https://youtube.com/@yourrestaurant' },
    { key: 'whatsapp', label: 'WhatsApp number', placeholder: '+27 82 000 0000' }
  ];
  social: Record<string, string> = {};
  color = '#344b5d';
  logo = '';
  canSocial = signal(false);
  canBrand = signal(false);
  error = signal<string | null>(null);
  message = signal<string | null>(null);

  ngOnInit(): void {
    this.svc.brand().subscribe({
      next: (r) => {
        this.social = { ...(r.social_links || {}) };
        this.color = r.brand_color || this.color;
        this.logo = r.brand_logo_url || '';
        this.canSocial.set(r.can_edit_social);
        this.canBrand.set(r.can_edit_branding);
      },
      error: (e) => this.error.set(apiError(e, 'Could not load your brand settings.'))
    });
  }

  saveSocial(): void {
    this.error.set(null);
    this.svc.saveSocial(this.social).subscribe({
      next: (r) => { this.social = { ...r.social_links }; this.message.set('Social links saved. They now show on your restaurant page.'); },
      error: (e) => this.error.set(apiError(e, 'Could not save the links.'))
    });
  }

  saveStyle(): void {
    this.error.set(null);
    this.svc.saveStyle({ brand_color: this.color, brand_logo_url: this.logo.trim() }).subscribe({
      next: () => this.message.set('Branding saved.'),
      error: (e) => this.error.set(apiError(e, 'Could not save branding.'))
    });
  }
}
