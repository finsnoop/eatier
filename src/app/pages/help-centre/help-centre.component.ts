import { AfterViewInit, Component, ElementRef, OnInit, ViewChild, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { HttpHeaders, HttpClient } from '@angular/common/http';
import { LucideAngularModule, Rocket, User, Hand, Settings, Edit, Lock, Trash2, Store, Building2, Star, Wrench, DoorOpen, Smartphone, Search, Phone, HelpCircle, MessageSquare, FileText, Mail, Send, Handshake, BookOpen, Video, BarChart3, Headphones, Circle, LogIn, KeyRound, UtensilsCrossed, Calendar, MessageCircle } from 'lucide-angular';
import { firstValueFrom } from 'rxjs';

import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { environment } from '../../../environments/environment';

// Interfaces
interface HelpArticle {
  id: string;
  title: string;
  content: string;
  icon: string;
  steps?: string[];
  relatedLinks?: { title: string; url: string; }[];
}

interface HelpCategory {
  id: string;
  title: string;
  description: string;
  icon: string;
  articles: HelpArticle[];
}

interface SearchResult {
  id: string;
  title: string;
  description: string;
  icon: string;
  category: string;
}

interface ChatMessage {
  id: string;
  text: string;
  sender: 'user' | 'support';
  timestamp: Date;
}

interface ChatApiResponse {
  response: string;
}

@Component({
  selector: 'app-help-centre',
  standalone: true,
  imports: [CommonModule, RouterLink, ReactiveFormsModule, FormsModule, LucideAngularModule],
  templateUrl: './help-centre.component.html',
  styleUrl: './help-centre.component.scss'
})
export class HelpCentreComponent implements OnInit, AfterViewInit {
  @ViewChild('chatMessagesContainer') chatMessagesRef!: ElementRef;

  private fb = inject(FormBuilder);
  private http = inject(HttpClient);
  private apiUrl = `${environment.apiUrl}/chat`;

  // Lucide Icons
  readonly MessageSquare = MessageSquare;
  readonly Search = Search;
  readonly Phone = Phone;
  readonly HelpCircle = HelpCircle;
  readonly FileText = FileText;
  readonly Rocket = Rocket;
  readonly User = User;
  readonly Hand = Hand;
  readonly Settings = Settings;
  readonly Edit = Edit;
  readonly Lock = Lock;
  readonly Trash2 = Trash2;
  readonly Store = Store;
  readonly Building2 = Building2;
  readonly Star = Star;
  readonly Wrench = Wrench;
  readonly DoorOpen = DoorOpen;
  readonly Smartphone = Smartphone;
  readonly Mail = Mail;
  readonly Send = Send;
  readonly Handshake = Handshake;
  readonly BookOpen = BookOpen;
  readonly Video = Video;
  readonly BarChart3 = BarChart3;
  readonly Headphones = Headphones;
  readonly Circle = Circle;
  readonly LogIn = LogIn;
  readonly KeyRound = KeyRound;
  readonly UtensilsCrossed = UtensilsCrossed;
  readonly Calendar = Calendar;
  readonly MessageCircle = MessageCircle;

  // State management
  searchQuery = signal('');
  showContactModal = signal(false);
  showLiveChatModal = signal(false);
  isSubmitting = signal(false);
  isChatConnected = signal(false);
  isTyping = signal(false);
  chatInput = '';

  // Forms
  contactForm: FormGroup;

  // Chat messages
  chatMessages = signal<ChatMessage[]>([
    {
      id: '1',
      text: 'Hello! I\'m the Itiyum AI support assistant. How can I help you today?',
      sender: 'support',
      timestamp: new Date()
    }
  ]);

  constructor() {
    this.contactForm = this.fb.group({
      name: ['', [Validators.required, Validators.minLength(2)]],
      email: ['', [Validators.required, Validators.email]],
      subject: ['', Validators.required],
      message: ['', [Validators.required, Validators.minLength(10)]]
    });
  }

  ngOnInit(): void {
    // Simulate chat connection (frontend polish only - AI responses come from backend)
    setTimeout(() => {
      this.isChatConnected.set(true);
    }, 1200);
  }

  ngAfterViewInit(): void {
    // Chat scrolling is handled when messages are sent
  }

  // Help categories data
  helpCategories = signal<HelpCategory[]>([
    {
      id: 'getting-started',
      title: 'Getting Started',
      description: 'Learn the basics of using Itiyum',
      icon: 'getting-started',
      articles: [
        {
          id: 'create-account',
          title: 'Create an account',
          icon: 'create-account',
          content: 'Itiyum has a single sign-up flow that lets you pick the account type that fits you. Whether you\'re a diner, a chef, or a restaurant owner, creating an account is quick.',
          steps: [
            'Go to the Sign Up page',
            'Choose your account type: Regular User, Restaurant Owner, Food Enthusiast, or Specialist',
            'Enter your name, email, and a strong password',
            'Submit the form and you\'ll be signed in automatically',
            'Restaurant owners also add their business name, type, and address'
          ],
          relatedLinks: [
            { title: 'Sign Up', url: '/register' },
            { title: 'Sign In', url: '/login' }
          ]
        },
        {
          id: 'explore-platform',
          title: 'Explore restaurants and specialists',
          icon: 'first-steps',
          content: 'Itiyum helps you discover places to eat and book culinary professionals. Start by browsing the public listings — no account needed to look around.',
          steps: [
            'Browse restaurants to see menus, photos, ratings, and reviews',
            'Open a restaurant to view its menu and book a table',
            'Browse specialists (chefs, caterers, etc.) to view their services',
            'Book a specialist for an event or private dining',
            'Sign in to save favorites and write reviews'
          ],
          relatedLinks: [
            { title: 'Restaurants', url: '/restaurants' },
            { title: 'Specialists', url: '/specialists' }
          ]
        }
      ]
    },
    {
      id: 'account-management',
      title: 'Account & Security',
      description: 'Manage your account, profile, and password',
      icon: 'account-management',
      articles: [
        {
          id: 'sign-in',
          title: 'Sign in and out of your account',
          icon: 'sign-in',
          content: 'Your account is role-based. Once you sign in you\'ll land on the dashboard that matches your role (business owner, food enthusiast, specialist, etc.).',
          steps: [
            'Go to the Sign In page',
            'Enter your email and password',
            'You\'ll be taken to your role-specific dashboard',
            'Use the profile menu to sign out when done'
          ],
          relatedLinks: [
            { title: 'Sign In', url: '/login' },
            { title: 'Create an account', url: '/register' }
          ]
        },
        {
          id: 'forgot-password',
          title: 'Forgot or reset your password',
          icon: 'forgot-password',
          content: 'If you can\'t sign in, request a password reset. We\'ll email you a secure link that lets you set a new password.',
          steps: [
            'Go to the Forgot Password page',
            'Enter the email address associated with your account',
            'Open the reset link we email you (check your spam folder)',
            'Choose a new password and confirm it',
            'Sign in with your new password'
          ],
          relatedLinks: [
            { title: 'Forgot Password', url: '/forgot-password' },
            { title: 'Sign In', url: '/login' }
          ]
        },
        {
          id: 'update-profile',
          title: 'Update your profile and preferences',
          icon: 'update-profile',
          content: 'Keep your profile and preferences up to date from your dashboard. The exact options depend on your account type.',
          steps: [
            'Sign in to your account',
            'Open the Settings or Profile option in your dashboard menu',
            'Update your details, photo, or preferences',
            'Save your changes'
          ],
          relatedLinks: [
            { title: 'Sign In', url: '/login' },
            { title: 'Privacy Policy', url: '/legal/privacy' }
          ]
        }
      ]
    },
    {
      id: 'business-features',
      title: 'For Business Owners',
      description: 'Tools for restaurants and food businesses',
      icon: 'business-features',
      articles: [
        {
          id: 'create-business',
          title: 'Create your business listing',
          icon: 'business-profile',
          content: 'Restaurant owners sign up with a business profile. From your business dashboard you can manage everything in one place.',
          steps: [
            'Sign up and choose the Restaurant Owner account type',
            'Add your business name, type, and address',
            'Complete your business profile with photos and details',
            'Build and publish your digital menu',
            'Manage bookings, reviews, ads, and analytics from the dashboard'
          ],
          relatedLinks: [
            { title: 'Sign Up', url: '/register' },
            { title: 'Plans & Pricing', url: '/pricing' },
            { title: 'Advertise', url: '/advertise' }
          ]
        },
        {
          id: 'business-toolbox',
          title: 'What you can do from the dashboard',
          icon: 'manage-reviews',
          content: 'The business dashboard gives you a full set of tools to run your online presence. Here\'s what\'s available.',
          steps: [
            'Menu management — add, edit, and publish menu items',
            'Bookings — view and manage reservations',
            'Reviews — monitor and respond to customer feedback',
            'Insights & analytics — track views, bookings, and revenue',
            'Ads — run targeted campaigns to reach new customers',
            'Digital card — create a shareable digital business card'
          ],
          relatedLinks: [
            { title: 'Advertise', url: '/advertise' },
            { title: 'Plans & Pricing', url: '/pricing' },
            { title: 'About Itiyum', url: '/about' }
          ]
        }
      ]
    },
    {
      id: 'troubleshooting',
      title: 'Troubleshooting',
      description: 'Solutions to common problems',
      icon: 'troubleshooting',
      articles: [
        {
          id: 'login-issues',
          title: 'Can\'t sign in to your account',
          icon: 'login-issues',
          content: 'Here are the most common causes and fixes for sign-in problems.',
          steps: [
            'Make sure your email and password are correct',
            'Use the Forgot Password link if you\'ve forgotten your password',
            'Clear your browser cache and cookies, then try again',
            'Try a different browser or device',
            'Press the "Live Chat" button for one-to-one AI support'
          ],
          relatedLinks: [
            { title: 'Forgot Password', url: '/forgot-password' },
            { title: 'Sign In', url: '/login' }
          ]
        },
        {
          id: 'site-issues',
          title: 'Pages not loading correctly',
          icon: 'app-not-loading',
          content: 'If a page isn\'t rendering properly, try these steps before reaching out.',
          steps: [
            'Check your internet connection',
            'Refresh the page',
            'Clear your browser cache and cookies',
            'Update your browser to the latest version',
            'Check our system status page for known issues'
          ],
          relatedLinks: [
            { title: 'System Status', url: '/system-status' },
            { title: 'Contact Support', url: '/contact' }
          ]
        }
      ]
    }
  ]);

  // Helper methods to get icons
  getCategoryIcon(iconId: string) {
    switch (iconId) {
      case 'getting-started': return this.Rocket;
      case 'account-management': return this.Settings;
      case 'business-features': return this.Store;
      case 'troubleshooting': return this.Wrench;
      default: return this.HelpCircle;
    }
  }

  getArticleIcon(iconId: string) {
    switch (iconId) {
      case 'create-account': return this.User;
      case 'explore-platform': return this.UtensilsCrossed;
      case 'first-steps': return this.Hand;
      case 'sign-in': return this.LogIn;
      case 'forgot-password': return this.KeyRound;
      case 'update-profile': return this.Edit;
      case 'change-password': return this.Lock;
      case 'delete-account': return this.Trash2;
      case 'create-business': return this.Building2;
      case 'business-profile': return this.Building2;
      case 'business-toolbox': return this.Store;
      case 'manage-reviews': return this.Star;
      case 'login-issues': return this.DoorOpen;
      case 'app-not-loading': return this.Smartphone;
      default: return this.FileText;
    }
  }

  // Computed search results
  searchResults = computed(() => {
    const query = this.searchQuery().toLowerCase().trim();
    if (!query) return [];

    const results: SearchResult[] = [];

    this.helpCategories().forEach(category => {
      if (category.title.toLowerCase().includes(query) ||
          category.description.toLowerCase().includes(query)) {
        results.push({
          id: category.id,
          title: category.title,
          description: category.description,
          icon: category.icon,
          category: 'Category'
        });
      }

      category.articles.forEach(article => {
        if (article.title.toLowerCase().includes(query) ||
            article.content.toLowerCase().includes(query)) {
          results.push({
            id: article.id,
            title: article.title,
            description: article.content.substring(0, 100) + '...',
            icon: article.icon,
            category: category.title
          });
        }
      });
    });

    return results.slice(0, 10);
  });

  // Search functionality
  onSearch(): void {
    // Search is handled by computed property
  }

  scrollToSection(sectionId: string): void {
    const element = document.getElementById(sectionId);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // Modal management
  openContactModal(): void {
    this.showContactModal.set(true);
    document.body.style.overflow = 'hidden';
  }

  closeContactModal(): void {
    this.showContactModal.set(false);
    document.body.style.overflow = 'auto';
    this.contactForm.reset();
  }

  openLiveChatModal(): void {
    this.showLiveChatModal.set(true);
    document.body.style.overflow = 'hidden';
    // Short connecting indicator (responses come from the AI backend)
    this.isChatConnected.set(false);
    setTimeout(() => {
      this.isChatConnected.set(true);
    }, 1000);
  }

  closeLiveChatModal(): void {
    this.showLiveChatModal.set(false);
    document.body.style.overflow = 'auto';
    this.chatInput = '';
  }

  // Contact form submission - opens the user's email app with a pre-filled message
  submitContactForm(): void {
    if (this.contactForm.invalid) {
      this.contactForm.markAllAsTouched();
      return;
    }

    const { name, email, subject, message } = this.contactForm.value;

    const mailBody = [
      `Name: ${name}`,
      `Email: ${email}`,
      '',
      message,
      '',
      '— Sent from the Itiyum Help Centre'
    ].join('\n');

    const mailto = `mailto:support@itiyum.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(mailBody)}`;
    window.location.href = mailto;

    this.closeContactModal();
  }

  // Chat functionality - uses the real OpenAI-powered assistant via the backend
  async sendChatMessage(): Promise<void> {
    const message = this.chatInput.trim();
    if (!message || !this.isChatConnected() || this.isTyping()) return;

    // Add user message
    const userMessage: ChatMessage = {
      id: Date.now().toString(),
      text: message,
      sender: 'user',
      timestamp: new Date()
    };
    this.chatMessages.update(messages => [...messages, userMessage]);
    this.chatInput = '';
    this.isTyping.set(true);
    this.scrollChatToBottom();

    const pageContext = { pageName: 'help-centre', pageUrl: '/help' };
    // Signed-in state from the cached profile; the session itself is an httpOnly cookie
    const token = typeof localStorage !== 'undefined' && !!localStorage.getItem('itiyum_user');
    const headers = new HttpHeaders({
      'Content-Type': 'application/json'
    });

    // Build conversation history from previous messages (exclude the current one)
    const conversationHistory = this.chatMessages()
      .slice(0, -1)
      .map(m => ({ text: m.text, isAI: m.sender === 'support' }));

    try {
      let response: ChatApiResponse;

      if (token) {
        // Authenticated: full AI assistant with account context
        response = await firstValueFrom(
          this.http.post<ChatApiResponse>(this.apiUrl, { message, pageContext }, { headers })
        );
      } else {
        // Public visitor: AI answers using public platform info only
        response = await firstValueFrom(
          this.http.post<ChatApiResponse>(`${this.apiUrl}/public`, { message, pageContext, conversationHistory }, { headers })
        );
      }

      this.chatMessages.update(messages => [...messages, {
        id: (Date.now() + 1).toString(),
        text: response.response,
        sender: 'support',
        timestamp: new Date()
      }]);
    } catch (error) {
      console.error('Live chat error:', error);
      this.chatMessages.update(messages => [...messages, {
        id: (Date.now() + 1).toString(),
        text: 'Sorry, I\'m having trouble connecting right now. Please try again, or email support@itiyum.com for help.',
        sender: 'support',
        timestamp: new Date()
      }]);
    } finally {
      this.isTyping.set(false);
      this.scrollChatToBottom();
    }
  }

  private scrollChatToBottom(): void {
    setTimeout(() => {
      if (this.chatMessagesRef) {
        const element = this.chatMessagesRef.nativeElement;
        element.scrollTop = element.scrollHeight;
      }
    }, 100);
  }

  formatTime(date: Date): string {
    return new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }).format(date);
  }
}
