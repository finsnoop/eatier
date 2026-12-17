import { Component } from '@angular/core';

@Component({
  selector: 'app-brand-logo',
  standalone: true,
  template: `
    <svg viewBox="145 226 442 218" role="img" aria-label="Itiyum" focusable="false">
      <defs>
        <filter [attr.id]="filterId" color-interpolation-filters="sRGB">
          <!-- Both ink colours have low red. Use that channel to key out the
               white JPEG background and suppress compression noise at the edges. -->
          <feColorMatrix type="matrix" values="
            0 0 0 0 0
            -1 1 0 0 0
            -1 0 1 0 0
            -1.15 0 0 0 1.1" />
        </filter>
      </defs>
      <image href="/assets/images/itiyum-logo.jpeg" width="720" height="701"
             [attr.filter]="'url(#' + filterId + ')'" />
    </svg>
  `,
  styles: [`
    :host {
      display: inline-block;
      height: var(--logo-height, clamp(44px, 5vw, 56px));
      aspect-ratio: 442 / 218;
      vertical-align: middle;
      flex: none;
    }
    svg { display: block; width: 100%; height: 100%; overflow: hidden; }
  `]
})
export class BrandLogoComponent {
  private static nextId = 0;
  readonly filterId = 'itiyum-logo-' + BrandLogoComponent.nextId++;
}
