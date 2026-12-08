export type WorkCategory = 'maintenance' | 'repair' | 'unsure';

export interface RepairCatalogEntry {
  key: string;
  label: string;
  categories: Array<'maintenance' | 'repair'>;
  /** Whether the membership covers this job's labor (members pay parts only). */
  memberCovered: boolean;
  baselineHours: number;
}

export interface RepairCatalog {
  shopRatePerHour: number;
  repairs: RepairCatalogEntry[];
}

export interface BusyInterval {
  start: string;
  end: string;
  recordId: string;
}

export interface BusinessHours {
  timeZone: string;
  daysOpen: number[];
  openHour: number;
  closeHour: number;
  /** Minimum lead time before a slot is bookable, e.g. 24 to block same-day scheduling. */
  minLeadHours: number;
}

export interface ScheduleResponse {
  businessHours: BusinessHours;
  busyIntervals: BusyInterval[];
  syncedAt: string;
}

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

export interface EstimateRequest {
  year: number;
  make: string;
  model: string;
  repairKeys: string[];
  freeformDescription?: string;
}

export interface BookingRequest {
  customerName: string;
  customerContactInfo: string;
  customerAddress?: string;
  year: number;
  make: string;
  model: string;
  repairKeys: string[];
  freeformDescription?: string;
  scheduledWorkDate: string;
  estimate: RepairEstimate;
  member?: MemberCredentials;
}

/** A member identifies themselves with their email OR their phone; either one is enough. */
export interface MemberCredentials {
  email?: string;
  phone?: string;
}

/** A vehicle on a membership: the only member details the site ever gets back. */
export interface MemberVehicle {
  year?: number;
  make: string;
  model: string;
  label: string;
}

export interface MemberVerification {
  active: boolean;
  vehicles: MemberVehicle[];
}

export interface MembershipPlan {
  name: string;
  monthlyPrice: number;
  signupFee: number;
  signupFeeTax: number;
  agreementVersion: string;
  square: {
    applicationId: string;
    locationId: string;
    environment: 'production' | 'sandbox';
  };
}

export type EnrollmentOption = 'A' | 'B';

export interface MembershipSignupRequest {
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
  cardToken: string;
  initials: string;
  signatureName: string;
  agreedToTerms: boolean;
  authorizedRecurringCharges: boolean;
}

export interface MembershipSignupResult {
  firstName: string;
  commitment: string;
  startDate?: string;
  signupFeeCharged: number;
  agreementHtml: string;
}

export interface TimeSlot {
  start: Date;
  end: Date;
  label: string;
  dayLabel: string;
}

export interface SquareWebConfig {
  applicationId: string;
  locationId: string;
  environment: 'production' | 'sandbox';
}

/** An unpaid job, as bill pay shows it: just the car and the money. */
export interface PayableJob {
  id: string;
  /** First name and last initial, e.g. "Jane S." */
  customerLabel: string;
  vehicle: string;
  scheduledWorkDate?: string;
  subtotal: number;
  tax: number;
  total: number;
  alreadyPaid: number;
  balance: number;
  paymentInProgressAtShop: boolean;
}

export interface BillLookupRequest {
  /** Any part of a name and/or car, e.g. "jane", "civic" or "2015 honda". */
  query: string;
}

export interface BillLookupResponse {
  jobs: PayableJob[];
  taxRate: number;
  square: SquareWebConfig | null;
}

export interface PayBillRequest {
  recordId: string;
  expectedAmount: number;
  cardToken: string;
}

export interface PayBillResult {
  amountCharged: number;
  paidInFull: boolean;
  remaining: number;
  receiptUrl?: string;
}
