import { AccountFreezeRequest, UserAccountActivity, UserNotificationSettings } from '../../../shared/models/user-profile.model';
import { AuthService } from '../../../core/services/auth.service';
import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { HttpClient } from '@angular/common/http';

import { CommonModule } from '@angular/common';
import { LucideAngularModule, Settings, Bell, ClipboardList, Shield, User, Calendar, Eye, Download, PauseCircle, Trash2, PlayCircle, Key, Smartphone, Mail, MessageSquare, RefreshCw, X, AlertTriangle, CheckCircle, LogIn, LogOut, FileText, CreditCard, Image, Edit, Terminal, EyeOff, Star, Check, ChevronRight } from 'lucide-angular';
import { environment } from '../../../../environments/environment';
import { resolvePlanFeatures } from '../../../shared/subscription-features';
import { Entitlements, PlanFeaturesService, apiError } from '../../../core/services/plan-features.service';

export interface PlanOption {
  id: string;
  name: string;
  price: number;
  yearlyPrice: number;
  features: string[];
  isPopular?: boolean;
}

@Component({
  selector: 'app-user-accounts-center',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, LucideAngularModule],
  templateUrl: './user-accounts-center.component.html',
  styleUrls: ['./user-accounts-center.component.scss']
})
export class UserAccountsCenterComponent implements OnInit {
  private fb = inject(FormBuilder);
  private http = inject(HttpClient);
  private apiUrl = environment.apiUrl;

  readonly Settings = Settings;
  readonly Bell = Bell;
  readonly ClipboardList = ClipboardList;
  readonly Shield = Shield;
  readonly User = User;
  readonly Calendar = Calendar;
  readonly Eye = Eye;
  readonly Download = Download;
  readonly PauseCircle = PauseCircle;
  readonly Trash2 = Trash2;
  readonly PlayCircle = PlayCircle;
  readonly Key = Key;
  readonly Smartphone = Smartphone;
  readonly Mail = Mail;
  readonly MessageSquare = MessageSquare;
  readonly RefreshCw = RefreshCw;
  readonly X = X;
  readonly AlertTriangle = AlertTriangle;
  readonly CheckCircle = CheckCircle;
  readonly LogIn = LogIn;
  readonly LogOut = LogOut;
  readonly FileText = FileText;
  readonly CreditCard = CreditCard;
  readonly Image = Image;
  readonly Edit = Edit;
  readonly Terminal = Terminal;
  readonly EyeOff = EyeOff;
  readonly Star = Star;
  readonly Check = Check;
  readonly ChevronRight = ChevronRight;

  activeSection = signal<string>('overview');
  isLoading = signal<boolean>(false);
  successMessage = signal<string | null>(null);
  errorMessage = signal<string | null>(null);
  showFreezeModal = signal<boolean>(false);
  showDeleteModal = signal<boolean>(false);
  showReactivateModal = signal<boolean>(false);

  // Subscription upgrade
  plans = signal<PlanOption[]>([]);
  billingCycle = signal<'monthly' | 'yearly'>('monthly');
  selectedPlan = signal<PlanOption | null>(null);
  showUpgradeModal = signal(false);
  paymentProvider = signal<'zapper' | 'bank'>('zapper');
  isProcessing = signal(false);
  bankDetails = signal<any | null>(null);
  bankReference = signal<string | null>(null);
  bankAmount = signal<number | null>(null);
  bankInstructions = signal<string | null>(null);
  showBankDetails = signal(false);

  notificationForm: FormGroup;
  freezeForm: FormGroup;
  deleteForm: FormGroup;
  reactivateForm: FormGroup;

  accountActivity = signal<UserAccountActivity[]>([]);
  notificationSettings = signal<UserNotificationSettings | null>(null);
  accountStatus = signal<'active' | 'frozen' | 'pending_deletion'>('active');
  // Real account facts (previously hardcoded as "January 2024" / "1,234 profile views")
  memberSince = signal<Date | null>(null);
  totalBookings = signal<number | null>(null);
  private session = inject(AuthService);

  private loadAccountFacts(): void {
    const id = this.session.currentUser()?.id;
    if (!id) return;
    this.http.get<any>(`${this.apiUrl}/users/${id}`).subscribe({
      next: (u) => { if (u?.createdAt) this.memberSince.set(new Date(u.createdAt)); },
      error: () => {}
    });
    this.http.get<any>(`${this.apiUrl}/users/${id}/stats`).subscribe({
      next: (st) => this.totalBookings.set(Number(st?.totalBookings ?? st?.stats?.totalBookings ?? 0)),
      error: () => {}
    });
  }

  readonly freezeDurations = [
    { value: '1_week', label: '1 week', description: 'Account will be reactivated automatically after 1 week' },
    { value: '1_month', label: 'Month', description: 'Account will be reactivated automatically after 1 month' },
    { value: '6_months', label: '6 months', description: 'Account will be reactivated automatically after 6 months' },
    { value: 'indefinite', label: 'Indefinitely', description: 'Account will remain frozen until manually reactivated' }
  ];

  readonly defaultNotificationSettings: UserNotificationSettings = {
    customerUpdates: true,
    systemUpdates: true,
    marketingEmails: false,
    professionalInquiries: true,
    bookingNotifications: true,
    reviewNotifications: true,
    emailFrequency: 'daily',
    pushNotifications: true,
    smsNotifications: false
  };

  constructor() {
    this.notificationForm = this.fb.group({
      customerUpdates: [true],
      systemUpdates: [true],
      marketingEmails: [false],
      professionalInquiries: [true],
      bookingNotifications: [true],
      reviewNotifications: [true],
      emailFrequency: ['daily', Validators.required],
      pushNotifications: [true],
      smsNotifications: [false]
    });

    this.freezeForm = this.fb.group({
      duration: ['1_week', Validators.required],
      reason: ['']
    });

    this.deleteForm = this.fb.group({
      confirmText: ['', [Validators.required, this.confirmDeleteValidator]],
      reason: [''],
      password: ['', Validators.required]
    });

    this.reactivateForm = this.fb.group({
      password: ['', Validators.required],
      verificationCode: ['', [Validators.required, Validators.pattern(/^\d{6}$/)]]
    });
  }

  // ===================================
  // SUBSCRIPTION UPGRADE
  // ===================================

  private getUserType(): string {
    try {
      const u = JSON.parse(localStorage.getItem('itiyum_user') || '{}');
      const role = (u.role || '').toLowerCase();
      if (role.includes('food')) return 'food_enthusiast';
      if (role.includes('specialist')) return 'specialist';
      if (role.includes('business')) return 'business_owner';
      return 'normal_user';
    } catch {
      return 'normal_user';
    }
  }

  loadSubscriptionPlans(): void {
    const type = this.getUserType();
    this.http.get<any[]>(`${this.apiUrl}/subscriptions/plans?userType=${type}`).subscribe({
      next: (plans) => {
        this.plans.set((plans || []).map(p => ({
          id: p.id,
          name: p.name,
          price: parseFloat(p.monthly_price) || 0,
          yearlyPrice: parseFloat(p.yearly_price) || 0,
          features: resolvePlanFeatures(p.features, { advertising_credits: p.advertising_credits, max_menu_items: p.max_menu_items, max_locations: p.max_locations }),
          isPopular: !!p.is_popular
        })));
      },
      error: (e) => console.error('Error loading plans:', e)
    });
  }

  private parseFeatures(features: any): string[] {
    return resolvePlanFeatures(features, { advertising_credits: 0, max_menu_items: -1, max_locations: 1 });
  }

  getPlanPrice(plan: PlanOption): number {
    return this.billingCycle() === 'yearly' ? Math.round(plan.yearlyPrice) : plan.price;
  }

  setBillingCycle(cycle: 'monthly' | 'yearly'): void {
    this.billingCycle.set(cycle);
  }

  setPaymentProvider(provider: 'zapper' | 'bank'): void {
    this.paymentProvider.set(provider);
  }

  private planService = inject(PlanFeaturesService);
  entitlements = signal<Entitlements | null>(null);
  planQuote = signal<any | null>(null);
  planNotice = signal<string | null>(null);

  loadEntitlements(): void {
    this.planService.me().subscribe({ next: (r) => this.entitlements.set(r.entitlements), error: () => {} });
  }

  isCurrentPlan(plan: PlanOption): boolean {
    const e = this.entitlements();
    return !!e && e.status === 'active' && e.plan_id === plan.id;
  }

  cancelScheduledChange(): void {
    this.planService.cancelChange().subscribe({
      next: () => { this.planNotice.set('Scheduled change cancelled.'); this.loadEntitlements(); },
      error: (e) => this.errorMessage.set(apiError(e))
    });
  }

  /** Upgrades: pay the quoted amount (credit applied). Downgrades: scheduled for the end of the paid period. */
  openUpgrade(plan: PlanOption): void {
    this.planService.quote(plan.id, this.billingCycle()).subscribe({
      next: (res) => {
        const q = res.quote || res;
        if (q.action === 'current') { this.planNotice.set(`You are already on ${plan.name}.`); return; }
        if (q.action === 'downgrade' || q.action === 'switch_free') {
          const when = q.effectiveAt ? new Date(q.effectiveAt).toLocaleDateString() : 'now';
          if (!confirm(`Switch to ${plan.name}? You keep your current features until ${when}.`)) return;
          this.planService.scheduleChange(plan.id, this.billingCycle()).subscribe({
            next: (r) => { this.planNotice.set(r?.scheduled === false ? `You are now on ${plan.name}.` : `Your change to ${plan.name} is scheduled for ${when}.`); this.loadEntitlements(); },
            error: (e) => this.errorMessage.set(apiError(e, 'Could not change your plan'))
          });
          return;
        }
        this.planQuote.set(q);
        this.selectedPlan.set(plan);
        this.showUpgradeModal.set(true);
      },
      error: (e) => this.errorMessage.set(apiError(e, 'Could not price this plan'))
    });
  }

  closeUpgradeModal(): void {
    this.showUpgradeModal.set(false);
    this.selectedPlan.set(null);
    this.planQuote.set(null);
  }

  confirmUpgrade(): void {
    const plan = this.selectedPlan();
    if (!plan) return;
    this.isProcessing.set(true);
    const amount = this.planQuote() ? Number(this.planQuote().amountDue) : this.getPlanPrice(plan);

    if (this.paymentProvider() === 'zapper') {
      this.http.post<any>(`${this.apiUrl}/payments/zapper/initialize`, {
        type: 'subscription', amountZAR: amount, planId: plan.id, billingCycle: this.billingCycle()
      }).subscribe({
        next: (r) => {
          this.isProcessing.set(false);
          if (r?.activated) { this.closeUpgradeModal(); this.planNotice.set(`You are now on ${plan.name}.`); this.loadEntitlements(); return; }
          if (r?.redirectUrl) { localStorage.setItem('zapper_session_id', r.sessionId); window.location.href = r.redirectUrl; }
          else this.errorMessage.set(r?.error || 'Failed to create Zapper session');
        },
        error: (e) => { this.isProcessing.set(false); this.errorMessage.set(e.error?.error || 'Failed to start Zapper payment'); }
      });
    } else {
      this.http.post<any>(`${this.apiUrl}/payments/bank/initialize`, {
        type: 'subscription', amountZAR: amount, planId: plan.id, billingCycle: this.billingCycle()
      }).subscribe({
        next: (r) => {
          this.isProcessing.set(false);
          if (r?.success) {
            this.bankDetails.set(r.bankDetails); this.bankReference.set(r.reference);
            this.bankAmount.set(Number(r.amount ?? amount)); this.bankInstructions.set(r.instructions);
            this.showUpgradeModal.set(false); this.showBankDetails.set(true);
          } else this.errorMessage.set(r?.error || 'Failed to create bank transfer instruction');
        },
        error: (e) => { this.isProcessing.set(false); this.errorMessage.set(e.error?.error || 'Failed to create bank transfer instruction'); }
      });
    }
  }

  hideBankDetails(): void { this.showBankDetails.set(false); }
  copyBankReference(): void { if (this.bankReference()) navigator.clipboard?.writeText(this.bankReference()!); }

  ngOnInit(): void {
    this.loadAccountFacts();
    this.loadAccountData();
    this.loadSubscriptionPlans();
    this.loadEntitlements();
  }

  loadAccountData(): void {
    this.isLoading.set(true);

    setTimeout(() => {
      this.notificationSettings.set(this.defaultNotificationSettings);
      this.accountActivity.set([]);
      this.notificationForm.patchValue(this.defaultNotificationSettings);
      this.isLoading.set(false);
    }, 500);
  }

  setActiveSection(section: string): void {
    this.activeSection.set(section);
  }

  onNotificationSubmit(): void {
    if (this.notificationForm.valid) {
      this.isLoading.set(true);

      setTimeout(() => {
        const formValue = this.notificationForm.value;
        this.notificationSettings.set(formValue);
        this.isLoading.set(false);
        this.successMessage.set('Notification settings updated successfully!');
        setTimeout(() => this.successMessage.set(null), 3000);
      }, 1000);
    }
  }

  exportAccountData(): void {
    this.isLoading.set(true);

    setTimeout(() => {
      const filename = `user-account-data-${Date.now()}.json`;
      const data = {
        exportDate: new Date().toISOString(),
        accountActivity: this.accountActivity(),
        notificationSettings: this.notificationSettings(),
        accountStatus: this.accountStatus()
      };

      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);

      this.isLoading.set(false);
      this.successMessage.set('Account data exported successfully!');
      setTimeout(() => this.successMessage.set(null), 3000);
    }, 2000);
  }

  openFreezeModal(): void {
    this.showFreezeModal.set(true);
    this.freezeForm.reset({ duration: '1_week' });
  }

  closeFreezeModal(): void {
    this.showFreezeModal.set(false);
    this.freezeForm.reset();
  }

  onFreezeSubmit(): void {
    if (this.freezeForm.valid) {
      this.isLoading.set(true);
      const formValue = this.freezeForm.value;

      setTimeout(() => {
        this.accountStatus.set('frozen');
        this.isLoading.set(false);
        this.closeFreezeModal();
        this.successMessage.set(`Account frozen for ${this.getFreezeLabel(formValue.duration)}. You can reactivate anytime.`);
        setTimeout(() => this.successMessage.set(null), 5000);
      }, 1500);
    }
  }

  openReactivateModal(): void {
    this.showReactivateModal.set(true);
    this.reactivateForm.reset();
  }

  closeReactivateModal(): void {
    this.showReactivateModal.set(false);
    this.reactivateForm.reset();
  }

  onReactivateSubmit(): void {
    if (this.reactivateForm.valid) {
      this.isLoading.set(true);

      setTimeout(() => {
        this.accountStatus.set('active');
        this.isLoading.set(false);
        this.closeReactivateModal();
        this.successMessage.set('Account reactivated successfully! Welcome back!');
        setTimeout(() => this.successMessage.set(null), 3000);
      }, 2000);
    }
  }

  openDeleteModal(): void {
    this.showDeleteModal.set(true);
    this.deleteForm.reset();
  }

  closeDeleteModal(): void {
    this.showDeleteModal.set(false);
    this.deleteForm.reset();
  }

  onDeleteSubmit(): void {
    if (this.deleteForm.valid) {
      this.isLoading.set(true);

      setTimeout(() => {
        this.accountStatus.set('pending_deletion');
        this.isLoading.set(false);
        this.closeDeleteModal();
        this.successMessage.set('Account deletion request submitted. You have 30 days to cancel before permanent deletion.');
        setTimeout(() => this.successMessage.set(null), 5000);
      }, 2000);
    }
  }

  sendVerificationCode(): void {
    this.successMessage.set('Verification code sent to your email address.');
    setTimeout(() => this.successMessage.set(null), 3000);
  }

  private confirmDeleteValidator(control: any) {
    const value = control.value;
    if (value !== 'DELETE MY ACCOUNT') {
      return { confirmDelete: true };
    }
    return null;
  }

  getFreezeLabel(duration: string): string {
    return this.freezeDurations.find(d => d.value === duration)?.label || duration;
  }

  getFreezeDescription(duration: string): string {
    return this.freezeDurations.find(d => d.value === duration)?.description || '';
  }

  formatTimestamp(timestamp: Date): string {
    return timestamp.toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  getActionIcon(action: string): any {
    const icons: Record<string, any> = {
      'Profile Updated': Edit,
      'Business Card Generated': CreditCard,
      'Portfolio Updated': Image,
      'Login': LogIn,
      'Logout': LogOut,
      'Password Changed': Key,
      'Legacy Access Granted': Terminal,
      'Legacy Access Revoked': EyeOff,
      'Settings Updated': Settings,
      'Insights Viewed': Eye
    };
    return icons[action] || FileText;
  }

  getDeviceIcon(userAgent: string | undefined): any {
    return Smartphone;
  }

  getFieldError(form: FormGroup, fieldName: string): string | null {
    const field = form.get(fieldName);
    if (field && field.invalid && (field.dirty || field.touched)) {
      if (field.errors?.['required']) {
        return `${this.getFieldLabel(fieldName)} is required`;
      }
      if (field.errors?.['confirmDelete']) {
        return 'Please type "DELETE MY ACCOUNT" to confirm';
      }
      if (field.errors?.['pattern']) {
        return 'Please enter a valid 6-digit verification code';
      }
    }
    return null;
  }

  private getFieldLabel(fieldName: string): string {
    const labels: Record<string, string> = {
      duration: 'Freeze duration',
      reason: 'Reason',
      confirmText: 'Confirmation text',
      password: 'Password',
      verificationCode: 'Verification code',
      emailFrequency: 'Email frequency'
    };
    return labels[fieldName] || fieldName;
  }
}
