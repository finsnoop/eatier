import { TestBed } from '@angular/core/testing';
import { HttpClient, HttpHeaders, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { authInterceptor } from './auth.interceptor';
import { environment } from '../../../environments/environment';

/**
 * Security regression tests: credentials must only ever go to our own API, and the
 * session is the httpOnly cookie (never a token read from storage).
 */
describe('authInterceptor', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  const api = environment.apiUrl.replace(/\/+$/, '');

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting()
      ]
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    // AuthService confirms the session on start-up; answer it as "signed out"
    httpMock.match(`${api}/auth/refresh`).forEach(r => r.flush({}, { status: 401, statusText: 'Unauthorized' }));
  });

  afterEach(() => httpMock.verify());

  it('sends cookies (withCredentials) to our own API', () => {
    http.get(`${api}/notifications`).subscribe();
    const req = httpMock.expectOne(`${api}/notifications`);
    expect(req.request.withCredentials).toBeTrue();
    req.flush({});
  });

  it('never sends credentials or auth headers to third-party hosts', () => {
    http.get('https://ipapi.co/json/', { headers: new HttpHeaders({ Authorization: 'Bearer abc.def.ghi' }) }).subscribe();
    const req = httpMock.expectOne('https://ipapi.co/json/');
    expect(req.request.withCredentials).toBeFalse();
    req.flush({});
  });

  it('does not treat look-alike URLs as our API', () => {
    http.get('https://evil.example/api/notifications').subscribe();
    const req = httpMock.expectOne('https://evil.example/api/notifications');
    expect(req.request.withCredentials).toBeFalse();
    req.flush({});
  });

  it('drops placeholder "Bearer null" headers so they cannot mask the cookie', () => {
    http.get(`${api}/notifications`, { headers: new HttpHeaders({ Authorization: 'Bearer null' }) }).subscribe();
    const req = httpMock.expectOne(`${api}/notifications`);
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({});
  });

  it('does not read a token from localStorage', () => {
    localStorage.setItem('itiyum_token', 'aaa.bbb.ccc');
    http.get(`${api}/notifications`).subscribe();
    const req = httpMock.expectOne(`${api}/notifications`);
    expect(req.request.headers.has('Authorization')).toBeFalse();
    req.flush({});
  });
});
