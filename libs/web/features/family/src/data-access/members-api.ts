import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { MemberRemoved, MemberRoleResult } from '@swarm-keeper/api-client';
import type { FamilyRole } from '@swarm-keeper/permissions';
import { firstValueFrom } from 'rxjs';

/** Role changes and removal (`/api/v1/family/members/...`). */
@Injectable({ providedIn: 'root' })
export class MembersApi {
  private readonly http = inject(HttpClient);

  setRole(memberId: string, role: FamilyRole): Promise<MemberRoleResult> {
    return firstValueFrom(
      this.http.post<MemberRoleResult>(`/api/v1/family/members/${memberId}/role`, { role }),
    );
  }

  remove(memberId: string): Promise<MemberRemoved> {
    return firstValueFrom(this.http.delete<MemberRemoved>(`/api/v1/family/members/${memberId}`));
  }
}
