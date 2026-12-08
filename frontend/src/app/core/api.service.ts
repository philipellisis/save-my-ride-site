import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { ConfigService } from './config.service';
import type {
  BillLookupRequest,
  BillLookupResponse,
  BookingRequest,
  EstimateRequest,
  MemberCredentials,
  MemberVerification,
  MembershipPlan,
  MembershipSignupRequest,
  MembershipSignupResult,
  PayBillRequest,
  PayBillResult,
  RepairEstimate,
  ScheduleResponse,
} from './models';

@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);
  private config = inject(ConfigService);

  getSchedule(days = 14): Promise<ScheduleResponse> {
    return firstValueFrom(
      this.http.get<ScheduleResponse>(`${this.config.apiBaseUrl}/schedule`, { params: { days } })
    );
  }

  getEstimate(request: EstimateRequest): Promise<RepairEstimate> {
    return firstValueFrom(this.http.post<RepairEstimate>(`${this.config.apiBaseUrl}/estimate`, request));
  }

  createBooking(request: BookingRequest): Promise<{ recordId: string }> {
    return firstValueFrom(this.http.post<{ recordId: string }>(`${this.config.apiBaseUrl}/bookings`, request));
  }

  getMembershipPlan(): Promise<MembershipPlan> {
    return firstValueFrom(this.http.get<MembershipPlan>(`${this.config.apiBaseUrl}/membership`));
  }

  verifyMembership(credentials: MemberCredentials): Promise<MemberVerification> {
    return firstValueFrom(
      this.http.post<MemberVerification>(`${this.config.apiBaseUrl}/membership/verify`, credentials)
    );
  }

  createMembership(request: MembershipSignupRequest): Promise<MembershipSignupResult> {
    return firstValueFrom(this.http.post<MembershipSignupResult>(`${this.config.apiBaseUrl}/membership`, request));
  }

  lookupBill(request: BillLookupRequest): Promise<BillLookupResponse> {
    return firstValueFrom(this.http.post<BillLookupResponse>(`${this.config.apiBaseUrl}/pay/lookup`, request));
  }

  payBill(request: PayBillRequest): Promise<PayBillResult> {
    return firstValueFrom(this.http.post<PayBillResult>(`${this.config.apiBaseUrl}/pay`, request));
  }
}
