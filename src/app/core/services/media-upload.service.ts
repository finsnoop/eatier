import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';

export type UploadCategory = 'ads' | 'profiles' | 'businesses' | 'menus' | 'posts';

interface UploadResponse {
  file: { url: string; path: string; filename: string; mimeType: string; size: number };
}

/**
 * Uploads media to /api/uploads and returns the stored file's URL.
 *
 * Screens used to embed images as base64 text inside JSON bodies, which bloated
 * requests and database rows and bypassed file-type checks. Upload first, then send
 * only the returned URL.
 */
@Injectable({ providedIn: 'root' })
export class MediaUploadService {
  private readonly http = inject(HttpClient);

  async upload(file: File, category: UploadCategory): Promise<string> {
    const form = new FormData();
    form.append('file', file);
    const res = await firstValueFrom(
      this.http.post<UploadResponse>(`${environment.apiUrl}/uploads/${category}/single`, form)
    );
    return res.file.url;
  }
}
