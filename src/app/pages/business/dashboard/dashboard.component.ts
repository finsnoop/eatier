import { BrandLogoComponent } from '../../../shared/brand-logo.component';
import { Component, signal, inject, OnInit } from '@angular/core';
import { Router, RouterOutlet, RouterLink, RouterLinkActive } from '@angular/router';
import { CommonModule } from '@angular/common';
import { Menu, X, PanelLeft, CircleHelp, MessageSquare, ShoppingBag, LucideAngularModule, BarChart3, Globe, UtensilsCrossed, Calendar, Star, Store, CreditCard, TrendingUp, Megaphone, Users, Settings, LogOut, Bell, Crown, Gift, Mail, MapPin, Palette, Plug, LifeBuoy, Truck, PartyPopper, Rocket, Wallet, Receipt } from 'lucide-angular';
import { AuthService } from '../../../core/services/auth.service';
import { NotificationService } from '../../../core/services/notification.service';
import { Location, PlanFeaturesService } from '../../../core/services/plan-features.service';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.scss',
  imports: [BrandLogoComponent, CommonModule, RouterOutlet, RouterLink, RouterLinkActive, LucideAngularModule]
})
export class DashboardComponent implements OnInit {
  private authService = inject(AuthService);
  private router = inject(Router);
  private notificationService = inject(NotificationService);
  private planService = inject(PlanFeaturesService);

  // Icons
  readonly BarChart3 = BarChart3;
  readonly Globe = Globe;
  readonly UtensilsCrossed = UtensilsCrossed;
  readonly Calendar = Calendar;
  readonly Star = Star;
  readonly Store = Store;
  readonly CreditCard = CreditCard;
  readonly TrendingUp = TrendingUp;
  readonly Megaphone = Megaphone;
  readonly Users = Users;
  readonly Settings = Settings;
  readonly LogOut = LogOut;
  readonly Bell = Bell;
  readonly Crown = Crown;
  readonly Gift = Gift;
  readonly Mail = Mail;
  readonly MapPin = MapPin;
  readonly Palette = Palette;
  readonly Plug = Plug;
  readonly LifeBuoy = LifeBuoy;
  readonly Truck = Truck;
  readonly PartyPopper = PartyPopper;
  readonly Rocket = Rocket;
  readonly Wallet = Wallet;
  readonly Receipt = Receipt;

  // Multi-location: venues owned by this login and the one being managed
  venues = signal<Location[]>([]);
  activeVenue = signal<string>('');

  // State
  mobileMenuOpen = signal(false);
  compact = signal(false);
  readonly Menu = Menu;
  readonly X = X;
  readonly PanelLeft = PanelLeft;
  readonly CircleHelp = CircleHelp;
  readonly MessageSquare = MessageSquare;
  readonly ShoppingBag = ShoppingBag;
  currentUser = this.authService.currentUser;
  unreadCount = this.notificationService.unreadCount;

  ngOnInit(): void {
    // Load notifications when component initializes
    this.notificationService.loadNotifications();
    this.planService.locations().subscribe({
      next: (r) => {
        const list = r.locations || [];
        this.venues.set(list);
        const stored = this.planService.activeBusinessId();
        const current = list.find((l) => l.id === stored)?.id || list[0]?.id || '';
        // A stale selection (venue removed / other account) falls back to the first venue
        if (stored && current !== stored) this.planService.setActiveBusiness(current || null);
        this.activeVenue.set(current);
      },
      error: () => {}
    });
  }

  switchVenue(id: string): void {
    if (!id || id === this.activeVenue()) return;
    this.planService.setActiveBusiness(id);
    // Full reload so every page and cached service loads the newly selected venue
    window.location.reload();
  }

  toggleMobileMenu(): void {
    this.mobileMenuOpen.update(open => !open);
  }

  closeMobileMenu(): void {
    this.mobileMenuOpen.set(false);
  }

  getUserInitials(): string {
    const user = this.currentUser();
    if (!user) return '?';

    const firstName = user.firstName || '';
    const lastName = user.lastName || '';

    if (firstName && lastName) {
      return (firstName.charAt(0) + lastName.charAt(0)).toUpperCase();
    }

    if (user.email) {
      return user.email.charAt(0).toUpperCase();
    }

    return '?';
  }

  getUserDisplayName(): string {
    const user = this.currentUser();
    if (!user) return 'User';

    const firstName = user.firstName || '';
    const lastName = user.lastName || '';

    if (firstName && lastName) {
      return `${firstName} ${lastName}`;
    }

    if (user.email) {
      return user.email.split('@')[0];
    }

    return 'User';
  }

  logout(): void {
    this.authService.logout();
    this.router.navigate(['/login']);
  }
}
