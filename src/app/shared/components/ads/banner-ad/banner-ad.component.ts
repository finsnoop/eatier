import { Component, Input } from '@angular/core';
import { getAdSpace } from '../../../../core/services/ad-spaces';
import { AdSlot } from '../ad-slot';
import { CreativeComponent, ViewedAdDirective } from '../creative.component';

@Component({
  selector: 'app-banner-ad',
  standalone: true,
  imports: [CreativeComponent, ViewedAdDirective],
  templateUrl: '../slot.html'
})
export class BannerAdComponent extends AdSlot {
  @Input() override placement = getAdSpace('homepage_banner')!.key;
}
