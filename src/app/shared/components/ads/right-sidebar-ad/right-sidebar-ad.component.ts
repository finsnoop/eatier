import { Component, Input } from '@angular/core';
import { getAdSpace } from '../../../../core/services/ad-spaces';
import { AdSlot } from '../ad-slot';
import { CreativeComponent, ViewedAdDirective } from '../creative.component';

@Component({
  selector: 'app-right-sidebar-ad',
  standalone: true,
  imports: [CreativeComponent, ViewedAdDirective],
  templateUrl: '../slot.html'
})
export class RightSidebarAdComponent extends AdSlot {
  @Input() override placement = getAdSpace('sidebar_right')!.key;
}
