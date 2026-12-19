import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from './auth.service';
import { environment } from '../../../environments/environment';

describe('AuthService (cookie-only session)', () => {
  const api = environment.apiUrl;
  let httpMock: HttpTestingController;

  function setup(): AuthService {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()]
    });
    httpMock = TestBed.inject(HttpTestingController);
    return TestBed.inject(AuthService);
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => httpMock.verify());

  it('purges tokens left in localStorage by older versions', () => {
    localStorage.setItem('itiyum_token', 'old');
    localStorage.setItem('auth_token', 'old');
    setup();
    httpMock.expectOne(`${api}/auth/refresh`).flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(localStorage.getItem('itiyum_token')).toBeNull();
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('restores a cookie session on start-up (e.g. after OAuth) without storing tokens', () => {
    const service = setup();
    httpMock.expectOne(`${api}/auth/refresh`).flush({
      user: { id: 'u1', email: 'a@example.com', firstName: 'A', lastName: 'B', role: 'normal_user', accountStatus: 'active' },
      accessToken: 'should.not.persist',
      expiresIn: 3600
    });
    expect(service.isAuthenticated()).toBeTrue();
    const stored = JSON.stringify({ ...localStorage });
    expect(stored).not.toContain('should.not.persist');
  });

  it('clears the cached profile when the server says the session is gone', () => {
    localStorage.setItem('itiyum_user', JSON.stringify({ id: 'u1', email: 'a@example.com', role: 'normal_user' }));
    const service = setup();
    httpMock.expectOne(`${api}/auth/refresh`).flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(service.isAuthenticated()).toBeFalse();
    expect(localStorage.getItem('itiyum_user')).toBeNull();
  });

  it('keeps the cached profile on a network error (no false sign-out)', () => {
    localStorage.setItem('itiyum_user', JSON.stringify({ id: 'u1', email: 'a@example.com', role: 'normal_user' }));
    const service = setup();
    httpMock.expectOne(`${api}/auth/refresh`).error(new ProgressEvent('error'), { status: 0 });
    expect(service.isAuthenticated()).toBeTrue();
  });
});
