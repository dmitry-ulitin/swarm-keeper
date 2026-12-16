import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { FamilyMember, FamilyName, LeavePreview, LeaveResult } from '@swarm-keeper/api-client';
import { firstValueFrom } from 'rxjs';

/** The active family: its members, its name, and leaving it (`/api/v1/family/...`). */
@Injectable({ providedIn: 'root' })
export class FamilyApi {
  private readonly http = inject(HttpClient);

  list(): Promise<FamilyMember[]> {
    return firstValueFrom(this.http.get<FamilyMember[]>('/api/v1/family/members'));
  }

  rename(name: string): Promise<FamilyName> {
    return firstValueFrom(this.http.patch<FamilyName>('/api/v1/family', { name }));
  }

  leavePreview(): Promise<LeavePreview> {
    return firstValueFrom(this.http.get<LeavePreview>('/api/v1/family/leave-preview'));
  }

  leave(): Promise<LeaveResult> {
    return firstValueFrom(this.http.post<LeaveResult>('/api/v1/family/leave', {}));
  }
}
