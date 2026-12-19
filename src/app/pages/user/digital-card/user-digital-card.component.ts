import { Component, OnInit, inject, signal } from '@angular/core';
import { environment } from '../../../../environments/environment';
import { HttpClient } from '@angular/common/http';
import { exportCard, qrDataUrl } from '../../../shared/digital-card-export';
import { FormBuilder, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { LucideAngularModule, CreditCard, CheckCircle, Palette, RefreshCw, Smartphone, Mail, Trophy, Download, Image as ImageIcon, Phone, FileText, Share2 } from 'lucide-angular';

import { AuthService } from '../../../core/services/auth.service';
import { CommonModule } from '@angular/common';
import { UserProfile } from '../../../shared/models/user-profile.model';

@Component({
  selector: 'app-user-digital-card',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, LucideAngularModule],
  templateUrl: './user-digital-card.component.html',
  styleUrls: ['./user-digital-card.component.scss']
})
export class UserDigitalCardComponent implements OnInit {
  private fb = inject(FormBuilder);
  private http = inject(HttpClient);

  // Lucide Icons
  readonly CreditCard = CreditCard;
  readonly CheckCircle = CheckCircle;
  readonly Palette = Palette;
  readonly RefreshCw = RefreshCw;
  readonly Smartphone = Smartphone;
  readonly Mail = Mail;
  readonly Trophy = Trophy;
  readonly Download = Download;
  readonly ImageIcon = ImageIcon;
  readonly Phone = Phone;
  readonly FileText = FileText;
  readonly Share2 = Share2;

  // State management
  userProfile = signal<UserProfile | null>(null);
  qrCodeUrl = signal<string>('');
  isGenerating = signal<boolean>(false);
  isDownloading = signal<boolean>(false);
  successMessage = signal<string | null>(null);

  // Customization form
  customizationForm: FormGroup;

  // Color presets
  readonly colorPresets = [
    { name: 'Harbour blue', primary: '#405e76', secondary: '#648299' },
    { name: 'Roasted almond', primary: '#705239', secondary: '#987955' },
    { name: 'Slate', primary: '#465c6b', secondary: '#687988' },
    { name: 'Sandstone', primary: '#80613d', secondary: '#a48459' },
    { name: 'Ink', primary: '#364c61', secondary: '#536b80' },
    { name: 'Bronze', primary: '#675b4b', secondary: '#927957' }
  ];

  // Layout options
  readonly layoutOptions = [
    { value: 'minimal', label: 'Minimal', preview: '•' },
    { value: 'professional', label: 'Professional', preview: '•' },
    { value: 'creative', label: 'Creative', preview: '•' }
  ];

  // Inject auth service for current user data
  private authService = inject(AuthService);

  constructor() {
    this.customizationForm = this.fb.group({
      primaryColor: ['#415f77'],
      secondaryColor: ['#648299'],
      layout: ['professional'],
      includeQR: [true],
      includeContact: [true],
      includeSpecialties: [true],
      includeBio: [true]
    });

    // Watch for form changes to update preview
    this.customizationForm.valueChanges.subscribe(() => {
      this.updatePreview();
    });
  }

  ngOnInit(): void {
    this.loadUserProfile();
  }

  loadUserProfile(): void {
    const user = this.authService.currentUser();

    if (user) {
      // Create profile from authenticated user data
      const profile: UserProfile = {
        id: user.id,
        userId: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        country: '',
        email: user.email,
        phone: '',
        specialtyDishes: [],
        bio: '',
        experience: 0,
        profilePhoto: '',
        status: 'active',
        isVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        qrCodeUrl: '',
        businessCardCustomization: {
          primaryColor: '#415f77',
          secondaryColor: '#648299',
          layout: 'professional',
          includeQR: true,
          includeContact: true,
          includeSpecialties: true,
          includeBio: true
        },
        profileVisibility: 'public',
        showContactInfo: true,
        showLocation: false
      };

      this.userProfile.set(profile);
      this.qrCodeUrl.set(profile.qrCodeUrl || '');

      // Populate form with default customization, then the user's saved one
      if (profile.businessCardCustomization) {
        this.customizationForm.patchValue(profile.businessCardCustomization);
      }
      this.http.get<{ customization: any }>(`${environment.apiUrl}/users/me/digital-card`).subscribe({
        next: (r) => { if (r?.customization) this.customizationForm.patchValue(r.customization); },
        error: () => {}
      });
      this.generateQRCode(true);
    }
  }

  updatePreview(): void {
    // This would update the preview in real-time
    // For now, we'll just trigger a re-render
  }

  applyColorPreset(preset: typeof this.colorPresets[0]): void {
    this.customizationForm.patchValue({
      primaryColor: preset.primary,
      secondaryColor: preset.secondary
    });
  }

  /** Public page the card's QR code opens (the old link pointed at a non-existent /chef/ URL). */
  private profileUrl(): string {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://itiyum.com';
    return `${origin}/profile/${this.userProfile()?.id}`;
  }

  generateQRCode(silent = false): void {
    if (!this.userProfile()) return;
    this.isGenerating.set(true);
    qrDataUrl(this.profileUrl()).then(url => {
      this.qrCodeUrl.set(url);
      if (!silent) {
        this.successMessage.set('QR code generated successfully!');
        setTimeout(() => this.successMessage.set(null), 3000);
      }
    }).finally(() => this.isGenerating.set(false));
  }

  downloadCard(format: 'png' | 'pdf' | 'svg'): void {
    const p = this.userProfile();
    if (!p) return;
    const f = this.customizationForm.value;
    this.isDownloading.set(true);
    exportCard({
      title: `${p.firstName} ${p.lastName}`.trim(),
      subtitle: f.includeSpecialties && p.specialtyDishes?.length ? p.specialtyDishes.slice(0, 3).join(' · ') : undefined,
      lines: f.includeContact ? [p.email, p.phone].filter(Boolean) as string[] : [],
      url: this.profileUrl(),
      primary: f.primaryColor, secondary: f.secondaryColor, includeQr: !!f.includeQR
    }, format, `digital-card-${p.firstName}-${p.lastName}`).then(() => {
      this.successMessage.set(format === 'pdf' ? 'Use "Save as PDF" in the print dialog.' : `Digital card downloaded as ${format.toUpperCase()}!`);
      setTimeout(() => this.successMessage.set(null), 4000);
    }).catch(err => {
      this.successMessage.set(err?.message || 'Could not export the card.');
    }).finally(() => this.isDownloading.set(false));
  }

  shareCard(): void {
    const profileUrl = this.profileUrl();

    if (navigator.share) {
      navigator.share({
        title: `${this.userProfile()?.firstName} ${this.userProfile()?.lastName} - Professional Chef`,
        text: `Check out ${this.userProfile()?.firstName}'s culinary profile on Itiyum!`,
        url: profileUrl
      });
    } else {
      // Fallback to clipboard
      navigator.clipboard.writeText(profileUrl).then(() => {
        this.successMessage.set('Profile link copied to clipboard!');
        setTimeout(() => this.successMessage.set(null), 3000);
      });
    }
  }

  saveCustomization(): void {
    const formValue = this.customizationForm.value;
    this.http.put<{ customization: any }>(`${environment.apiUrl}/users/me/digital-card`, { customization: formValue }).subscribe({
      next: () => {
        if (this.userProfile()) {
          this.userProfile.set({ ...this.userProfile()!, businessCardCustomization: formValue, updatedAt: new Date() });
        }
        this.successMessage.set('Customization saved successfully!');
        setTimeout(() => this.successMessage.set(null), 3000);
      },
      error: () => {
        this.successMessage.set('Could not save your card. Please try again.');
        setTimeout(() => this.successMessage.set(null), 4000);
      }
    });
  }

  getPreviewStyle(): any {
    const form = this.customizationForm.value;
    return {
      background: `linear-gradient(135deg, ${form.primaryColor} 0%, ${form.secondaryColor} 100%)`,
      color: 'white'
    };
  }

  getFullName(): string {
    const profile = this.userProfile();
    if (!profile) return '';
    return `${profile.firstName} ${profile.lastName}`;
  }

  getExperienceText(): string {
    const profile = this.userProfile();
    if (!profile || !profile.experience) return '';
    return `${profile.experience}+ years experience`;
  }

  getTopSpecialties(): string[] {
    const profile = this.userProfile();
    if (!profile || !profile.specialtyDishes) return [];
    return profile.specialtyDishes.slice(0, 3);
  }

  getLayoutClass(): string {
    const layout = this.customizationForm.get('layout')?.value;
    return `layout-${layout}`;
  }
}
