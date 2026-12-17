import { afterNextRender, DestroyRef, inject, signal } from '@angular/core';

/** One clock per mounted carousel. Reset the dwell time after manual navigation. */
export function carouselClock(advance: () => void) {
  const paused = signal(false);
  const destroy = inject(DestroyRef);
  let timer: number | undefined;
  function restart() {
    if (typeof window === 'undefined') return;
    window.clearTimeout(timer);
    if (!paused() && !document.hidden) {
      timer = window.setTimeout(() => {
        advance();
        restart();
      }, 6000);
    }
  }
  afterNextRender(() => {
    document.addEventListener('visibilitychange', restart);
    restart();
    destroy.onDestroy(() => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', restart);
    });
  });
  return {
    paused, restart,
    toggle() {
      paused.update(value => !value);
      restart();
    }
  };
}
