import { Injectable, inject, signal } from '@angular/core';
import { ApiService } from './api.service';
import { vehicleKey } from './vehicles';
import type { MemberCredentials, MemberVehicle, MembershipPlan } from './models';

/** A member "logged in" on this browser: the email or phone they used, and their covered vehicles. */
export interface Member extends MemberCredentials {
  vehicles: MemberVehicle[];
}

const STORAGE_KEY = 'smr-member';

/**
 * Member "log in" by email OR phone, remembered in localStorage. It isn't a secure login and doesn't need
 * to be: all the server ever returns is the year/make/model of each covered vehicle, and all it unlocks is
 * member pricing on a quote for one of those vehicles. The server re-checks before a booking records
 * member pricing.
 *
 * The sign-up page opens in a new tab from a quote. localStorage's `storage` event lets the original tab
 * pick up the new membership straight away, so the customer doesn't lose the booking they were in the
 * middle of.
 */
@Injectable({ providedIn: 'root' })
export class MembershipService {
  private api = inject(ApiService);
  private planRequest?: Promise<MembershipPlan>;
  private refreshed = false;

  readonly member = signal<Member | null>(readStored());

  constructor() {
    window.addEventListener('storage', (event) => {
      if (event.key === STORAGE_KEY) this.member.set(readStored());
    });
  }

  /** The plan rarely changes, so it's fetched once per page load. */
  getPlan(): Promise<MembershipPlan> {
    this.planRequest ??= this.api.getMembershipPlan().catch((err) => {
      this.planRequest = undefined;
      throw err;
    });
    return this.planRequest;
  }

  /** Looks the member up by email or phone. Remembers them and returns true if they're active. */
  async logIn(credentials: MemberCredentials): Promise<boolean> {
    const result = await this.api.verifyMembership(credentials);
    if (result.active) this.store({ ...credentials, vehicles: result.vehicles });
    return result.active;
  }

  /** Re-checks a remembered member once per page load, so a car added (or a membership ended) since last
   * time shows up. A failed check keeps what was remembered; the server re-checks at booking anyway. */
  async refresh(force = false): Promise<void> {
    const member = this.member();
    if (!member || (this.refreshed && !force)) return;
    this.refreshed = true;
    try {
      const result = await this.api.verifyMembership({ email: member.email, phone: member.phone });
      if (result.active) this.store({ ...member, vehicles: result.vehicles });
      else this.logOut();
    } catch (err) {
      console.error('Membership refresh failed', err);
    }
  }

  /** After an online sign-up: logs in with the details just used, so quotes (including one open in another
   * tab) switch to member pricing for the new car. If the lookup can't see the new membership yet (e.g. its
   * Airtable row failed and staff are adding it by hand), the car is remembered locally instead. */
  async afterSignup(credentials: MemberCredentials, vehicle: MemberVehicle): Promise<void> {
    try {
      if (await this.logIn(credentials)) {
        if (this.covers(vehicle.year, vehicle.make, vehicle.model)) return;
      }
    } catch (err) {
      console.error('Membership lookup after sign-up failed', err);
    }
    const others = (this.member()?.vehicles ?? []).filter((v) => v.label !== vehicle.label);
    this.store({ ...credentials, vehicles: [...others, vehicle] });
  }

  logOut(): void {
    localStorage.removeItem(STORAGE_KEY);
    this.member.set(null);
  }

  /** Whether this year/make/model is one of the remembered member's covered vehicles. */
  covers(year: number | string | null | undefined, make: string, model: string): boolean {
    const key = vehicleKey(year, make, model);
    return !!this.member()?.vehicles.some((v) => vehicleKey(v.year, v.make, v.model) === key);
  }

  private store(member: Member): void {
    const value: Member = { email: member.email, phone: member.phone, vehicles: member.vehicles };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    this.member.set(value);
  }
}

function readStored(): Member | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Member | null;
    return (value?.email || value?.phone) && Array.isArray(value.vehicles) ? value : null;
  } catch {
    return null;
  }
}
