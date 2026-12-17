import { Component, Input } from '@angular/core';
import { getAdSpace } from '../../../../core/services/ad-spaces';
import { AdSlot } from '../ad-slot';
import { CreativeComponent, ViewedAdDirective } from '../creative.component';

@Component({
  selector: 'app-inline-ad',
  standalone: true,
  imports: [CreativeComponent, ViewedAdDirective],
  templateUrl: '../slot.html'
})
export class InlineAdComponent extends AdSlot {
  @Input() override placement = getAdSpace('inline_content')!.key;
}
