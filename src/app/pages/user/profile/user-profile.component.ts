import { RequestIssueComponent, RequestIssue, requestIssue } from '../../../shared/request-issue';
import { MediaUploadService } from '../../../core/services/media-upload.service';
import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { LucideAngularModule, User, CheckCircle, AlertTriangle, Image, ClipboardList, ChefHat, Camera, Lock, X, Save } from 'lucide-angular';
import { USER_PROFILE_CONSTRAINTS, UserProfile, UserProfileUpdateData } from '../../../shared/models/user-profile.model';

import { AuthService } from '../../../core/services/auth.service';
import { UserService } from '../../../core/services/user.service';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'app-user-profile',
  standalone: true,
  imports: [RequestIssueComponent, CommonModule, ReactiveFormsModule, LucideAngularModule],
  templateUrl: './user-profile.component.html',
  styleUrls: ['./user-profile.component.scss']
})
export class UserProfileComponent implements OnInit {
  readonly loadIssue = signal<RequestIssue | null>(null);
  private fb = inject(FormBuilder);
  private authService = inject(AuthService);
  private userService = inject(UserService);
  private mediaUpload = inject(MediaUploadService);

  // Lucide Icons
  readonly User = User;
  readonly CheckCircle = CheckCircle;
  readonly AlertTriangle = AlertTriangle;
  readonly Image = Image;
  readonly ClipboardList = ClipboardList;
  readonly ChefHat = ChefHat;
  readonly Camera = Camera;
  readonly Lock = Lock;
  readonly X = X;
  readonly Save = Save;

  // State management
  profileForm: FormGroup;
  isLoading = signal<boolean>(false);
  successMessage = signal<string | null>(null);
  errorMessage = signal<string | null>(null);
  activeSection = signal<string>('basic');
  currentProfile = signal<UserProfile | null>(null);

  // File uploads
  profilePhoto = signal<string | null>(null);
  backgroundPhoto = signal<string | null>(null);
  portfolioImages = signal<string[]>([]);

  // Constants
  readonly constraints = USER_PROFILE_CONSTRAINTS;
  readonly countries = [
    'United States', 'Canada', 'United Kingdom', 'Australia', 'Germany',
    'France', 'Italy', 'Spain', 'Japan', 'South Korea', 'India', 'Brazil'
  ];

  readonly genderOptions = [
    { value: 'male', label: 'Male' },
    { value: 'female', label: 'Female' },
    { value: 'other', label: 'Other' },
    { value: 'prefer_not_to_say', label: 'Prefer not to say' }
  ];

  readonly visibilityOptions = [
    { value: 'public', label: 'Public', description: 'Anyone can view your profile' },
    { value: 'private', label: 'Private', description: 'Only you can view your profile' },
    { value: 'connections_only', label: 'Connections Only', description: 'Only your connections can view your profile' }
  ];



  constructor() {
    this.profileForm = this.fb.group({
      // Basic Information
      firstName: ['', [Validators.required, Validators.minLength(2)]],
      lastName: ['', [Validators.required, Validators.minLength(2)]],
      country: ['', Validators.required],
      dateOfBirth: [''],
      gender: [''],
      email: ['', [Validators.required, Validators.email]],
      phone: ['', Validators.pattern(/^\+?[\d\s\-\(\)]+$/)],

      // Address
      street: [''],
      city: [''],
      state: [''],
      zipCode: [''],

      // Professional Information
      isChef: [false],
      experience: ['', [Validators.min(0), Validators.max(this.constraints.MAX_EXPERIENCE_YEARS)]],
      bio: ['', Validators.maxLength(this.constraints.BIO_MAX_LENGTH)],

      // Privacy Settings
      profileVisibility: ['public', Validators.required],
      showContactInfo: [true],
      showLocation: [false]
    });
  }

  ngOnInit(): void {
    this.loadProfile();
  }

  loadProfile(): void {
    this.loadIssue.set(null);
    const user = this.authService.currentUser();

    if (user?.id) {
      // Fetch the actual profile data from the backend
      this.isLoading.set(true);
      this.userService.getUserProfile(user.id).subscribe({
        next: (profileData: any) => {
          // Map backend response to UserProfile
          const profile: UserProfile = {
            id: profileData.id,
            userId: profileData.id,
            firstName: profileData.firstName || user.firstName,
            lastName: profileData.lastName || user.lastName,
            country: profileData.country || '',
            email: profileData.email || user.email,
            phone: profileData.phone || '',
            dateOfBirth: profileData.dateOfBirth ? new Date(profileData.dateOfBirth) : undefined,
            gender: profileData.gender,
            address: profileData.address,
            specialtyDishes: profileData.specialtyDishes || [],
            bio: profileData.bio || '',
            experience: profileData.experienceYears || 0,
            certifications: profileData.certifications || [],
            profilePhoto: profileData.profilePhoto || '',
            backgroundPhoto: profileData.backgroundPhoto || '',
            portfolioImages: profileData.portfolioImages || [],
            status: profileData.accountStatus || 'active',
            isVerified: false,
            createdAt: profileData.createdAt ? new Date(profileData.createdAt) : new Date(),
            updatedAt: profileData.updatedAt ? new Date(profileData.updatedAt) : new Date(),
            businessCardCustomization: {
              primaryColor: '#415f77',
              secondaryColor: '#648299',
              layout: 'professional',
              includeQR: true,
              includeContact: true,
              includeSpecialties: true,
              includeBio: true
            },
            profileVisibility: profileData.profileVisibility || 'public',
            showContactInfo: profileData.showContactInfo !== false,
            showLocation: profileData.showLocation || false
          };

          this.currentProfile.set(profile);
          this.populateForm(profile);
          this.profilePhoto.set(profile.profilePhoto || null);
          this.backgroundPhoto.set(profile.backgroundPhoto || null);
          this.portfolioImages.set(profile.portfolioImages || []);
          this.isLoading.set(false);
        },
        error: (error) => {
          console.error('Error loading profile:', error);
          this.isLoading.set(false);
          this.loadIssue.set(requestIssue(error, 'your profile'));
        }
      });
    }
  }

  populateForm(profile: UserProfile): void {
    // Handle dateOfBirth - it could be a Date object or a string
    let dateOfBirthValue = '';
    if (profile.dateOfBirth) {
      const dob: any = profile.dateOfBirth;
      if (dob instanceof Date) {
        dateOfBirthValue = dob.toISOString().split('T')[0];
      } else if (typeof dob === 'string') {
        dateOfBirthValue = dob.split('T')[0];
      }
    }

    this.profileForm.patchValue({
      firstName: profile.firstName,
      lastName: profile.lastName,
      country: profile.country,
      dateOfBirth: dateOfBirthValue,
      gender: profile.gender,
      email: profile.email,
      phone: profile.phone,
      street: profile.address?.street,
      city: profile.address?.city,
      state: profile.address?.state,
      zipCode: profile.address?.zipCode,
      experience: profile.experience,
      bio: profile.bio,
      profileVisibility: profile.profileVisibility,
      showContactInfo: profile.showContactInfo,
      showLocation: profile.showLocation
    });
  }

  setActiveSection(section: string): void {
    this.activeSection.set(section);
  }

  onSubmit(): void {
    if (this.profileForm.valid) {
      this.isLoading.set(true);
      this.errorMessage.set(null);

      const formValue = this.profileForm.value;
      const user = this.authService.currentUser();

      if (!user?.id) {
        this.errorMessage.set('User not found. Please log in again.');
        this.isLoading.set(false);
        return;
      }

      // Build update data with proper type conversion
      const profile = this.currentProfile();
      const updateData: any = {
        firstName: formValue.firstName,
        lastName: formValue.lastName,
        country: formValue.country,
        dateOfBirth: formValue.dateOfBirth || undefined,
        gender: formValue.gender,
        email: formValue.email,
        phone: formValue.phone,
        address: {
          street: formValue.street,
          city: formValue.city,
          state: formValue.state,
          zipCode: formValue.zipCode,
          country: formValue.country
        },
        isChef: formValue.isChef || false,
        experienceYears: formValue.experience,
        bio: formValue.bio,
        specialtyDishes: profile?.specialtyDishes || [],
        certifications: profile?.certifications || [],
        profilePhoto: this.profilePhoto() || undefined,
        backgroundPhoto: this.backgroundPhoto() || undefined,
        portfolioImages: this.portfolioImages(),
        profileVisibility: formValue.profileVisibility,
        showContactInfo: formValue.showContactInfo,
        showLocation: formValue.showLocation
      };

      // Debug: Log what we're sending
      console.log('🔍 Submitting profile update:', {
        specialtyDishes: updateData.specialtyDishes,
        certifications: updateData.certifications,
        profileData: updateData
      });

      // Call the real API
      this.userService.updateUserProfile(user.id, updateData).subscribe({
        next: (response) => {
          this.isLoading.set(false);
          this.successMessage.set('Profile updated successfully!');

          // Reload the profile to show updated data
          this.loadProfile();

          setTimeout(() => this.successMessage.set(null), 3000);
        },
        error: (error) => {
          console.error('Error updating profile:', error);
          this.isLoading.set(false);
          this.errorMessage.set('Failed to update profile. Please try again.');
        }
      });
    } else {
      this.markFormGroupTouched();
    }
  }

  onFileUpload(event: Event, type: 'profile' | 'background' | 'portfolio'): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];

      // Validate file
      if (!this.validateFile(file)) {
        return;
      }

      // Upload to the server; a blob: URL only lived in this tab and was saved as a broken link
      this.mediaUpload.upload(file, 'profiles').then(url => {
        if (type === 'profile') {
          this.profilePhoto.set(url);
        } else if (type === 'background') {
          this.backgroundPhoto.set(url);
        } else if (type === 'portfolio') {
          const current = this.portfolioImages();
          if (current.length < this.constraints.MAX_PORTFOLIO_IMAGES) {
            this.portfolioImages.set([...current, url]);
          }
        }
      }).catch(err => alert(err?.error?.error || 'Could not upload the image. Please try again.'));
      input.value = '';
    }
  }

  removeProfilePhoto(): void {
    this.profilePhoto.set(null);
  }

  removeBackgroundPhoto(): void {
    this.backgroundPhoto.set(null);
  }

  removePortfolioImage(index: number): void {
    const current = this.portfolioImages();
    this.portfolioImages.set(current.filter((_, i) => i !== index));
  }

  addSpecialtyDish(dish: string): void {
    const profile = this.currentProfile();
    if (dish.trim() && profile?.specialtyDishes && profile.specialtyDishes.length < this.constraints.MAX_SPECIALTY_DISHES) {
      profile.specialtyDishes.push(dish.trim());
      this.currentProfile.set(profile);
    }
  }

  removeSpecialtyDish(index: number): void {
    const profile = this.currentProfile();
    if (profile?.specialtyDishes) {
      profile.specialtyDishes.splice(index, 1);
      this.currentProfile.set(profile);
    }
  }

  addCertification(cert: string): void {
    const profile = this.currentProfile();
    if (cert.trim() && profile?.certifications && profile.certifications.length < this.constraints.MAX_CERTIFICATIONS) {
      profile.certifications.push(cert.trim());
      this.currentProfile.set(profile);
    }
  }

  removeCertification(index: number): void {
    const profile = this.currentProfile();
    if (profile?.certifications) {
      profile.certifications.splice(index, 1);
      this.currentProfile.set(profile);
    }
  }

  private validateFile(file: File): boolean {
    const validTypes = this.constraints.SUPPORTED_IMAGE_FORMATS.map(format => `image/${format}`);
    if (!validTypes.includes(file.type)) {
      this.errorMessage.set('Please upload a valid image file (JPG, PNG, WebP)');
      return false;
    }

    if (file.size > this.constraints.MAX_IMAGE_SIZE_MB * 1024 * 1024) {
      this.errorMessage.set(`File size must be less than ${this.constraints.MAX_IMAGE_SIZE_MB}MB`);
      return false;
    }

    return true;
  }

  getFieldError(fieldName: string): string | null {
    const field = this.profileForm.get(fieldName);
    if (field && field.invalid && (field.dirty || field.touched)) {
      if (field.errors?.['required']) {
        return `${this.getFieldLabel(fieldName)} is required`;
      }
      if (field.errors?.['email']) {
        return 'Please enter a valid email address';
      }
      if (field.errors?.['minlength']) {
        return `${this.getFieldLabel(fieldName)} must be at least ${field.errors?.['minlength'].requiredLength} characters`;
      }
      if (field.errors?.['maxlength']) {
        return `${this.getFieldLabel(fieldName)} must be less than ${field.errors?.['maxlength'].requiredLength} characters`;
      }
      if (field.errors?.['pattern']) {
        return 'Please enter a valid phone number';
      }
      if (field.errors?.['min']) {
        return `${this.getFieldLabel(fieldName)} must be at least ${field.errors?.['min'].min}`;
      }
      if (field.errors?.['max']) {
        return `${this.getFieldLabel(fieldName)} must be no more than ${field.errors?.['max'].max}`;
      }
    }
    return null;
  }

  private getFieldLabel(fieldName: string): string {
    const labels: Record<string, string> = {
      firstName: 'First name',
      lastName: 'Last name',
      country: 'Country',
      email: 'Email',
      phone: 'Phone number',
      city: 'City',
      state: 'State',
      experience: 'Experience',
      bio: 'Bio'
    };
    return labels[fieldName] || fieldName;
  }

  private markFormGroupTouched(): void {
    Object.keys(this.profileForm.controls).forEach(key => {
      const control = this.profileForm.get(key);
      control?.markAsTouched();
    });
  }

  getBioCharacterCount(): number {
    return this.profileForm.get('bio')?.value?.length || 0;
  }

  calculateAge(): number | null {
    const profile = this.currentProfile();
    const birthDate = profile?.dateOfBirth;
    if (!birthDate) return null;

    const today = new Date();
    const age = today.getFullYear() - birthDate.getFullYear();
    const monthDiff = today.getMonth() - birthDate.getMonth();

    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
      return age - 1;
    }

    return age;
  }

  // Date of birth constraints - allow users from age 13 to 120
  getMinBirthDate(): string {
    const today = new Date();
    const minYear = today.getFullYear() - 120; // 120 years ago
    return `${minYear}-01-01`;
  }

  getMaxBirthDate(): string {
    const today = new Date();
    const maxYear = today.getFullYear() - 13; // Must be at least 13 years old
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    return `${maxYear}-${month}-${day}`;
  }
}
