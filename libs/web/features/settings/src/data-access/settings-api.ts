import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  Preferences,
  PreferencesInput,
  Profile,
  ProfileInput,
} from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** The interface language and size, and the profile. */
@Injectable({ providedIn: 'root' })
export class SettingsApi {
  private readonly http = inject(HttpClient);

  setPreferences(input: PreferencesInput): Promise<Preferences> {
    return firstValueFrom(this.http.patch<Preferences>('/api/v1/me/preferences', input));
  }

  setProfile(input: ProfileInput): Promise<Profile> {
    return firstValueFrom(this.http.patch<Profile>('/api/v1/me/profile', input));
  }
}
