import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  LeavePreview,
  LeaveResult,
  Preferences,
  PreferencesInput,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** The interface language and size, and leaving the active family. */
@Injectable({ providedIn: 'root' })
export class SettingsApi {
  private readonly http = inject(HttpClient);

  setPreferences(input: PreferencesInput): Promise<Preferences> {
    return firstValueFrom(this.http.patch<Preferences>('/api/v1/me/preferences', input));
  }

  leavePreview(): Promise<LeavePreview> {
    return firstValueFrom(this.http.get<LeavePreview>('/api/v1/family/leave-preview'));
  }

  leave(): Promise<LeaveResult> {
    return firstValueFrom(this.http.post<LeaveResult>('/api/v1/family/leave', {}));
  }
}
