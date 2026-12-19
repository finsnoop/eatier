import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MediaUploadService } from './media-upload.service';
import { environment } from '../../../environments/environment';

describe('MediaUploadService', () => {
  let service: MediaUploadService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(MediaUploadService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('uploads as multipart and returns the stored URL (never base64)', async () => {
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'a.png', { type: 'image/png' });
    const pending = service.upload(file, 'posts');
    const req = httpMock.expectOne(`${environment.apiUrl}/uploads/posts/single`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body instanceof FormData).toBeTrue();
    req.flush({ file: { url: 'http://api/uploads/posts/x.png', path: '/uploads/posts/x.png', filename: 'x.png', mimeType: 'image/png', size: 4 } });
    const url = await pending;
    expect(url).toBe('http://api/uploads/posts/x.png');
    expect(url.startsWith('data:')).toBeFalse();
  });
});
