import { DestroyRef, inject } from '@angular/core';
import { Subscription } from 'rxjs';

export class DiscoverySearch {
  private timer?: ReturnType<typeof setTimeout>;
  private active?: Subscription;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.cancel());
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.active?.unsubscribe();
  }

  schedule(query: string, load: () => void): void {
    this.cancel();
    if (query.trim()) this.timer = setTimeout(load, 280);
    else load();
  }

  set request(subscription: Subscription) {
    this.active = subscription;
  }
}
