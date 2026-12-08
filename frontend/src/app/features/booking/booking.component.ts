import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CurrencyPipe, KeyValuePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { MembershipService } from '../../core/membership.service';
import { RepairCatalogService } from '../../core/repair-catalog.service';
import { generateSlots } from '../../core/slot-generator';
import { COMMON_MAKES, vehicleKey, vehicleYears } from '../../core/vehicles';
import { MemberVerifyComponent } from '../membership/member-verify.component';
import type {
  MemberVehicle,
  MembershipPlan,
  RepairCatalog,
  RepairCatalogEntry,
  RepairEstimate,
  ScheduleResponse,
  TimeSlot,
  WorkCategory,
} from '../../core/models';

type Step = 'category' | 'vehicle' | 'estimate' | 'time' | 'contact' | 'success';

/** The catalog entry for work that isn't on the list; the customer's description says what it is. */
const OTHER_KEY = 'other';

@Component({
  selector: 'app-booking',
  imports: [ReactiveFormsModule, CurrencyPipe, KeyValuePipe, RouterLink, MemberVerifyComponent],
  templateUrl: './booking.component.html',
  styleUrl: './booking.component.scss',
})
export class BookingComponent implements OnInit {
  private fb = inject(FormBuilder);
  private api = inject(ApiService);
  private catalogService = inject(RepairCatalogService);
  private membership = inject(MembershipService);

  /** Set once the customer logs in as a member (or signs up, possibly in another tab). */
  readonly member = this.membership.member;
  readonly plan = signal<MembershipPlan | null>(null);
  readonly showMemberVerify = signal(false);
  readonly showVehicleLogin = signal(false);

  readonly step = signal<Step>('category');
  readonly category = signal<WorkCategory | null>(null);
  readonly errorMessage = signal<string | null>(null);
  readonly loading = signal(false);

  readonly years = vehicleYears();
  readonly commonMakes = COMMON_MAKES;
  readonly catalog = signal<RepairCatalog | null>(null);
  readonly visibleRepairs = computed<RepairCatalogEntry[]>(() => {
    const category = this.category();
    if (!category || category === 'unsure') return [];
    return (this.catalog()?.repairs ?? []).filter((r) => r.categories.includes(category));
  });
  readonly otherKey = OTHER_KEY;

  readonly estimate = signal<RepairEstimate | null>(null);
  readonly schedule = signal<ScheduleResponse | null>(null);
  readonly slots = computed<TimeSlot[]>(() => {
    const schedule = this.schedule();
    const est = this.estimate();
    if (!schedule || !est) return [];
    return generateSlots(schedule.businessHours, schedule.busyIntervals, est.estimatedHours);
  });
  readonly slotsByDay = computed<Map<string, TimeSlot[]>>(() => {
    const map = new Map<string, TimeSlot[]>();
    for (const slot of this.slots()) {
      const list = map.get(slot.dayLabel) ?? [];
      list.push(slot);
      map.set(slot.dayLabel, list);
    }
    return map;
  });
  readonly selectedSlot = signal<TimeSlot | null>(null);
  readonly bookingResult = signal<{ recordId: string } | null>(null);

  readonly vehicleForm = this.fb.nonNullable.group({
    year: [new Date().getFullYear(), Validators.required],
    make: ['', Validators.required],
    model: ['', Validators.required],
    freeformDescription: ['', Validators.maxLength(500)],
  });

  readonly contactForm = this.fb.nonNullable.group({
    customerName: ['', Validators.required],
    customerContactInfo: ['', Validators.required],
    customerAddress: [''],
  });

  /** Services the customer ticked (keys, in catalog order); "not sure" sends the single "other" service. */
  readonly selectedRepairKeys = signal<string[]>([]);
  readonly selectedRepairLabels = computed<string[]>(() => {
    const keys = new Set(this.selectedRepairKeys());
    return (this.catalog()?.repairs ?? [])
      .filter((r) => keys.has(r.key))
      .map((r) => (r.key === OTHER_KEY ? 'Other' : r.label));
  });
  /** "Other" (ticked from the list, or "not sure") means the description is the only record of the work. */
  readonly needsDescription = computed(() => this.selectedRepairKeys().includes(OTHER_KEY));

  /** The "Not sure, I'll describe it" category: no checklist, just a description. */
  get isUnsure(): boolean {
    return this.category() === 'unsure';
  }

  /** The vehicle the current estimate is for. It prefills the sign-up form (opened in a new tab). */
  readonly quotedVehicle = signal<{ year: number; make: string; model: string } | null>(null);
  readonly membershipQueryParams = computed(() => ({ from: 'quote', ...this.quotedVehicle() }));
  readonly quotedVehicleLabel = computed(() => {
    const v = this.quotedVehicle();
    return v ? `${v.year} ${v.make} ${v.model}` : '';
  });

  /** A membership covers one specific car, so member pricing needs the quoted car to be one of theirs. */
  readonly quotedVehicleCovered = computed(() => {
    const v = this.quotedVehicle();
    return !!v && this.membership.covers(v.year, v.make, v.model);
  });

  /** Member pricing applies to a covered car, and only when the membership covers some of the labor. */
  readonly showMemberPrice = computed(
    () => this.quotedVehicleCovered() && this.estimate()?.member?.coverage !== 'none'
  );

  /** The quote the customer is booking at: member pricing when it applies, standard otherwise. */
  readonly quotedTotal = computed(() => {
    const est = this.estimate();
    if (!est) return null;
    return this.showMemberPrice()
      ? { low: est.member.totalLow, high: est.member.totalHigh }
      : { low: est.totalLow, high: est.totalHigh };
  });

  /** Labor a member wouldn't pay on this quote: the "subscribe to save" pitch. */
  readonly memberSavings = computed(() => {
    const est = this.estimate();
    return est?.member ? Math.round((est.laborCost - est.member.laborCost) * 100) / 100 : 0;
  });


  isSelected(key: string): boolean {
    return this.selectedRepairKeys().includes(key);
  }

  toggleRepair(key: string): void {
    this.selectedRepairKeys.update((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]));
  }

  async ngOnInit(): Promise<void> {
    // The membership price is only for the "subscribe to save" pitch, so a failure just hides the pitch.
    this.membership.getPlan().then(
      (plan) => this.plan.set(plan),
      (err) => console.error('Membership plan unavailable', err)
    );
    void this.membership.refresh();
    this.catalog.set(await this.catalogService.load());
  }

  logOutMember(): void {
    this.membership.logOut();
  }

  /** Fills in year/make/model from one of the member's covered cars, so it's sure to match the membership. */
  useMemberVehicle(vehicle: MemberVehicle): void {
    this.vehicleForm.patchValue({
      ...(vehicle.year && this.years.includes(vehicle.year) ? { year: vehicle.year } : {}),
      make: vehicle.make,
      model: vehicle.model,
    });
  }

  isCurrentVehicle(vehicle: MemberVehicle): boolean {
    const { year, make, model } = this.vehicleForm.getRawValue();
    return vehicleKey(year, make, model) === vehicleKey(vehicle.year, vehicle.make, vehicle.model);
  }

  selectCategory(category: WorkCategory): void {
    this.category.set(category);
    // "Not sure" has no checklist: the customer's description is sent as the "other" repair.
    this.selectedRepairKeys.set(category === 'unsure' ? [OTHER_KEY] : []);
    this.errorMessage.set(null);
    this.step.set('vehicle');
  }

  async submitVehicleStep(): Promise<void> {
    if (this.vehicleForm.invalid) {
      this.vehicleForm.markAllAsTouched();
      return;
    }
    if (this.selectedRepairKeys().length === 0) {
      this.errorMessage.set('Please select at least one service.');
      return;
    }
    if (this.needsDescription() && !this.vehicleForm.controls.freeformDescription.value.trim()) {
      this.errorMessage.set(
        this.isUnsure ? 'Please describe the repair you need.' : 'You picked "Other". Please describe the work you need.'
      );
      return;
    }

    this.errorMessage.set(null);
    this.loading.set(true);
    try {
      const { year, make, model, freeformDescription } = this.vehicleForm.getRawValue();
      const estimate = await this.api.getEstimate({
        year,
        make,
        model,
        repairKeys: this.selectedRepairKeys(),
        freeformDescription: freeformDescription || undefined,
      });
      this.estimate.set(estimate);
      this.quotedVehicle.set({ year, make, model });
      this.step.set('estimate');
    } catch (err) {
      this.errorMessage.set('Sorry, we could not generate an estimate right now. Please try again.');
      console.error(err);
    } finally {
      this.loading.set(false);
    }
  }

  async proceedToScheduling(): Promise<void> {
    this.errorMessage.set(null);
    this.loading.set(true);
    try {
      this.schedule.set(await this.api.getSchedule());
      this.step.set('time');
    } catch (err) {
      this.errorMessage.set('Sorry, we could not load the schedule right now. Please try again.');
      console.error(err);
    } finally {
      this.loading.set(false);
    }
  }

  selectSlot(slot: TimeSlot): void {
    this.selectedSlot.set(slot);
    // Members already gave us their phone; save them typing it again.
    const member = this.member();
    if (member && !this.contactForm.controls.customerContactInfo.value) {
      this.contactForm.controls.customerContactInfo.setValue(member.phone ?? member.email ?? '');
    }
    this.step.set('contact');
  }

  async confirmBooking(): Promise<void> {
    if (this.contactForm.invalid || !this.selectedSlot() || !this.estimate()) {
      this.contactForm.markAllAsTouched();
      return;
    }

    this.errorMessage.set(null);
    this.loading.set(true);
    try {
      const { year, make, model, freeformDescription } = this.vehicleForm.getRawValue();
      const { customerName, customerContactInfo, customerAddress } = this.contactForm.getRawValue();
      const result = await this.api.createBooking({
        customerName,
        customerContactInfo,
        customerAddress: customerAddress || undefined,
        year,
        make,
        model,
        repairKeys: this.selectedRepairKeys(),
        freeformDescription: freeformDescription || undefined,
        scheduledWorkDate: this.selectedSlot()!.start.toISOString(),
        estimate: this.estimate()!,
        member: this.member() ? { email: this.member()!.email, phone: this.member()!.phone } : undefined,
      });
      this.bookingResult.set(result);
      this.step.set('success');
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      if (status === 409) {
        this.errorMessage.set('That time slot was just booked by someone else. Please pick another time.');
        this.schedule.set(await this.api.getSchedule());
        this.selectedSlot.set(null);
        this.step.set('time');
      } else {
        this.errorMessage.set('Sorry, we could not complete your booking. Please try again.');
        console.error(err);
      }
    } finally {
      this.loading.set(false);
    }
  }

  backTo(step: Step): void {
    this.errorMessage.set(null);
    this.step.set(step);
  }

  /** Keeps slotsByDay's chronological insertion order instead of the keyvalue pipe's default alpha sort. */
  originalOrder(): number {
    return 0;
  }
}
