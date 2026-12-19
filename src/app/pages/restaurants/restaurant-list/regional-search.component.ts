import { Component, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../../environments/environment';

interface Place {
  name: string;
  address: string;
  url: string;
  sources: {provider: string; providerUri: string}[];
}

@Component({
  standalone: true,
  selector: 'app-regional-search',
  imports: [FormsModule],
  template: `
    <details>
      <summary>Explore food, wine and restaurants worldwide</summary>
      <form (ngSubmit)="search()">
        <label>Discover
          <select [(ngModel)]="category" name="category">
            <option value="restaurants">Restaurants</option>
            <option value="wine">Wine bars and wineries</option>
            <option value="food">Food markets and dining</option>
          </select>
        </label>
        <label>City or region
          <input name="region" [(ngModel)]="region" required maxlength="100" placeholder="Stellenbosch, South Africa">
        </label>
        <label>Speciality (optional)
          <input name="term" [(ngModel)]="term" maxlength="80" placeholder="Seafood, pinotage, street food">
        </label>
        <button [disabled]="busy() || region.trim().length < 2">{{ busy() ? 'Searching...' : 'Search region' }}</button>
      </form>
      <p>Search terms are sent to Google Maps. External listings are separate from the Itiyum directory.</p>
      <div role="status">{{ notice() }}</div>
      @if (fallback()) { <a [href]="fallback()">Continue this search on Google Maps</a> }
      @if (places().length) {
        <h3>Google Maps</h3>
        <div class="places">
          @for (place of places(); track $index) {
            <article>
              <a [href]="place.url">{{ place.name }}</a>
              <p>{{ place.address }}</p>
              @for (source of place.sources; track $index) {
                <a [href]="source.providerUri">{{ source.provider }}</a>
              }
            </article>
          }
        </div>
      }
    </details>
  `,
  styles: [`
    :host { display:block; margin:1rem auto; max-width:82rem; padding-inline:1rem; color:#334c61 }
    details { border:1px solid #dcd6cb; background:#faf7f1; border-radius:14px; padding:1rem }
    summary,button { cursor:pointer; font-weight:600 }
    form,.places { display:grid; gap:.85rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr)); align-items:end; margin-top:1rem }
    label { display:grid; gap:.35rem; font-size:.875rem; font-weight:600; min-width:0 }
    input,select,button { min-width:0; padding:.7rem; line-height:1.4; font:inherit; border:1px solid #cdc8c0; border-radius:8px; background:white; height:44px }
    button { background:#425e74; color:white; border:none }
    button:disabled { opacity:.65 }
    article { border-top:1px solid #dcd6cb; padding-top:.8rem; align-self:stretch }
    h3 { margin:1rem 0 .5rem; font:500 16px/1.4 Arial,sans-serif; color:#4a4a4a }
    p { font-size:.85rem; line-height:1.5; margin:.6rem 0 0 }
    a { color:#345671; font-weight:600 }
  `]
})
export class RegionalSearchComponent {
  private http = inject(HttpClient);
  category = 'restaurants';
  region = '';
  term = '';
  places = signal<Place[]>([]);
  busy = signal(false);
  notice = signal('');
  fallback = signal('');

  search() {
    const params = {category:this.category, region:this.region.trim(), term:this.term.trim()};
    if (this.busy() || params.region.length < 2) return;
    this.busy.set(true);
    this.notice.set('');
    this.places.set([]);
    this.fallback.set('');
    this.http.get<{places:Place[]}>(environment.apiUrl + '/discovery/places', {params}).subscribe({
      next: ({places}) => {
        this.places.set(places);
        this.busy.set(false);
        if (!places.length) this.notice.set('No places found. Try a nearby city or a broader search.');
      },
      error: () => {
        this.busy.set(false);
        this.notice.set('Regional results are unavailable. You can still browse Itiyum below.');
        this.fallback.set('https://www.google.com/maps/search/?api=1&query=' +
          encodeURIComponent([params.term, params.category, params.region].join(' ')));
      }
    });
  }
}
