import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, tap, of, debounceTime, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface SearchResult {
  id: string;
  type: 'business' | 'menu_item' | 'user' | 'post';
  title: string;
  subtitle?: string;
  description?: string;
  imageUrl?: string;
  link: string;
  icon: string;
}

export interface SearchResponse {
  results: SearchResult[];
  total: number;
  hasMore: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class SearchService {
  private http = inject(HttpClient);
  private apiUrl = environment.apiUrl;

  searchResults = signal<SearchResult[]>([]);
  isSearching = signal<boolean>(false);
  hasResults = signal<boolean>(false);

  constructor() {}

  search(query: string, limit: number = 10): Observable<SearchResponse> {
    if (!query || query.trim().length < 2) {
      this.searchResults.set([]);
      this.hasResults.set(false);
      return of({ results: [], total: 0, hasMore: false });
    }

    this.isSearching.set(true);

    return this.http.get<SearchResponse>(`${this.apiUrl}/search`, {
      params: { q: query.trim(), limit: limit.toString() }
    }).pipe(
      tap(response => {
        this.searchResults.set(response.results);
        this.hasResults.set(response.results.length > 0);
        this.isSearching.set(false);
      }),
      catchError(error => {
        console.error('Search error:', error?.status);
        this.isSearching.set(false);
        // Never show made-up results: an unavailable search shows no results.
        this.searchResults.set([]);
        this.hasResults.set(false);
        return of({ results: [], total: 0, hasMore: false });
      })
    );
  }

  clearSearch(): void {
    this.searchResults.set([]);
    this.hasResults.set(false);
  }
}
