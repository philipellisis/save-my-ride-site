export interface RepairCatalogEntry {
  key: string;
  label: string;
  categories: Array<'maintenance' | 'repair'>;
  /** Whether the shop's flat fee applies (everything except oil changes). Airtable's ShopFee is a checkbox. */
  shopFee: boolean;
  /** Whether the membership agreement (Section 4) covers this job's labor, so members pay parts only. */
  memberCovered: boolean;
  baselineHours: number;
  defaultPartsCostLow: number;
  defaultPartsCostHigh: number;
}

export interface RepairCatalog {
  shopRatePerHour: number;
  repairs: RepairCatalogEntry[];
}

/** Hours/parts only — no dollar amounts baked in, so costs can always be recomputed against the
 * CURRENT shop rate (see estimate-math.ts). This is what gets cached and what Bedrock/fallback produce. */
export interface RawRepairEstimate {
  estimatedHours: number;
  partsCostLow: number;
  partsCostHigh: number;
  explanation: string;
}

export interface BusyInterval {
  /** ISO 8601 */
  start: string;
  /** ISO 8601 */
  end: string;
  recordId: string;
}

export interface BusinessHours {
  timeZone: string;
  daysOpen: number[]; // 0=Sunday .. 6=Saturday
  openHour: number; // 24h local, e.g. 9
  closeHour: number; // 24h local, e.g. 17
  /** Minimum lead time before a slot is bookable, e.g. 24 to block same-day scheduling. */
  minLeadHours: number;
}

export interface ScheduleResponse {
  businessHours: BusinessHours;
  busyIntervals: BusyInterval[];
  syncedAt: string;
}

/** How much of a quote's labor the membership covers: all of it, none of it, or part of a mixed quote. */
export type MemberCoverage = 'all' | 'partial' | 'none';

/** What the same job costs an active member: covered labor is included, parts never are. */
export interface MemberPricing {
  coverage: MemberCoverage;
  laborCost: number;
  totalLow: number;
  totalHigh: number;
}

export interface RepairEstimate {
  estimatedHours: number;
  partsCostLow: number;
  partsCostHigh: number;
  laborCost: number;
  totalLow: number;
  totalHigh: number;
  explanation: string;
  member: MemberPricing;
}

export interface EstimateRequestBody {
  year: number;
  make: string;
  model: string;
  repairKeys: string[];
  freeformDescription?: string;
}

export interface BookingRequestBody {
  customerName: string;
  customerContactInfo: string;
  customerAddress?: string;
  year: number;
  make: string;
  model: string;
  repairKeys: string[];
  freeformDescription?: string;
  scheduledWorkDate: string; // ISO 8601 start time
  estimate: RepairEstimate;
  /** Set when the customer verified a membership on the site; re-checked here before member pricing is recorded. */
  member?: MemberCredentials;
}

/** How a member identifies themselves on the site: their email OR their phone (either one is enough). */
export interface MemberCredentials {
  email?: string;
  phone?: string;
}

/** A vehicle on a membership. This is ALL the site ever reveals about a member, so looking one up by
 * phone or email doesn't need to be a secure login. */
export interface MemberVehicle {
  year?: number;
  make: string;
  model: string;
  /** As stored in the Subscriptions table's Vehicle field, e.g. "2015 Honda Civic". */
  label: string;
}

export interface MemberLookupResponse {
  active: boolean;
  vehicles: MemberVehicle[];
}

export type EnrollmentOption = 'A' | 'B';

export interface MembershipPlanResponse {
  name: string;
  monthlyPrice: number; // before tax
  signupFee: number; // before tax; also the Option B early termination fee
  signupFeeTax: number;
  agreementVersion: string;
  square: {
    applicationId: string;
    locationId: string;
    environment: 'production' | 'sandbox';
  };
}

export interface MembershipSignupBody {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  vehicleYear: number;
  vehicleMake: string;
  vehicleModel: string;
  vin?: string;
  mileage?: number | null;
  option: EnrollmentOption;
  /** Single-use card nonce from Square's Web Payments SDK. */
  cardToken: string;
  initials: string;
  /** The member's full name typed as their electronic signature. */
  signatureName: string;
  agreedToTerms: boolean;
  authorizedRecurringCharges: boolean;
}

export interface AppointmentRecord {
  recordId: string;
  scheduledWorkDate: string;
  estimatedHours: number;
}
