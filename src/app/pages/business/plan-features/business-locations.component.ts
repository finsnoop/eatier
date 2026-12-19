import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Location, PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';

@Component({
  selector: 'app-business-locations',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  styleUrl: './plan-page.scss',
  template: `
  <div class="plan-page">
    <header class="page-header">
      <div>
        <h1>Locations</h1>
        <p>Run several venues from one login. Each has its own page, menu, bookings, orders and reviews.</p>
      </div>
    </header>

    @if (message()) { <div class="alert ok" role="status">{{ message() }}</div> }
    @if (error()) { <div class="alert err" role="alert">{{ error() }}</div> }

    <section class="card">
      <div class="row">
        <h2>Your venues</h2><span class="spacer"></span>
        <span class="hint">{{ locations().length }} of {{ maxLabel() }} on your {{ planName() }} plan</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Venue</th><th>City</th><th>Added</th><th></th></tr></thead>
        <tbody>
          @for (l of locations(); track l.id) {
            <tr>
              <td><strong>{{ l.business_name }}</strong> @if (l.id === activeId()) { <span class="badge active">managing</span> }</td>
              <td>{{ l.city || '—' }}</td>
              <td>{{ l.created_at | date:'d MMM yyyy' }}</td>
              <td class="row">
                @if (l.id !== activeId()) { <button type="button" class="btn-primary" (click)="manage(l)">Manage this venue</button> }
                <a class="btn-secondary" [routerLink]="['/restaurants', l.id]" target="_blank" rel="noopener">View page</a>
              </td>
            </tr>
          }
        </tbody>
      </table></div>
    </section>

    @if (canAdd()) {
      <section class="card">
        <h2>Add a venue</h2>
        <p class="hint">The new venue starts with your current venue's type and country. Add its menu, hours and photos after switching to it.</p>
        <div class="grid">
          <label class="field">Venue name <input type="text" maxlength="120" [(ngModel)]="name" /></label>
          <label class="field">City <input type="text" maxlength="80" [(ngModel)]="city" /></label>
          <label class="field">Street address <input type="text" maxlength="200" [(ngModel)]="address" /></label>
          <label class="field">Phone <span class="sub">Optional, defaults to your main number</span><input type="tel" maxlength="20" [(ngModel)]="phone" /></label>
        </div>
        <button type="button" class="btn-primary" (click)="add()" [disabled]="saving() || !name.trim()">Add venue</button>
      </section>
    } @else {
      <section class="card upgrade">
        <h2>Need another venue?</h2>
        <p>Your {{ planName() }} plan includes {{ maxLabel() }} {{ maxLocations() === 1 ? 'location' : 'locations' }}.
          @if (maxLocations() === 1) { Professional includes 3 locations and Enterprise is unlimited. } @else { Enterprise includes unlimited locations. }</p>
        <a class="btn-primary" routerLink="/business/accounts" [queryParams]="{ tab: 'billing' }">View plans</a>
      </section>
    }
  </div>
  `
})
export class BusinessLocationsComponent implements OnInit {
  private svc = inject(PlanFeaturesService);
  locations = signal<Location[]>([]);
  maxLocations = signal(1);
  canAdd = signal(false);
  planName = signal('current');
  activeId = signal<string | null>(null);
  error = signal<string | null>(null);
  message = signal<string | null>(null);
  saving = signal(false);
  name = ''; city = ''; address = ''; phone = '';

  ngOnInit(): void { this.load(); }

  maxLabel(): string { return this.maxLocations() === -1 ? 'unlimited' : String(this.maxLocations()); }

  load(): void {
    this.svc.locations().subscribe({
      next: (r) => {
        this.locations.set(r.locations || []);
        this.maxLocations.set(r.max_locations);
        this.canAdd.set(r.can_add);
        this.planName.set(r.plan_name);
        const stored = this.svc.activeBusinessId();
        this.activeId.set(r.locations.some((l) => l.id === stored) ? stored : (r.locations[0]?.id || null));
      },
      error: (e) => this.error.set(apiError(e, 'Could not load your venues.'))
    });
  }

  manage(l: Location): void {
    this.svc.setActiveBusiness(l.id);
    // Reload so every dashboard page and cached service picks up the venue
    if (typeof window !== 'undefined') window.location.assign('/business/overview');
  }

  add(): void {
    this.saving.set(true); this.error.set(null);
    this.svc.addLocation({ name: this.name.trim(), city: this.city.trim(), address: this.address.trim(), phone: this.phone.trim() }).subscribe({
      next: (r) => {
        this.saving.set(false);
        this.message.set(`${r.location.business_name} was added. Choose "Manage this venue" to set up its menu and hours.`);
        this.name = this.city = this.address = this.phone = '';
        this.load();
      },
      error: (e) => { this.saving.set(false); this.error.set(apiError(e, 'Could not add the venue.')); }
    });
  }
}
