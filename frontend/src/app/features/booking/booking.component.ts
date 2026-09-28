import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CurrencyPipe, KeyValuePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { RepairCatalogService } from '../../core/repair-catalog.service';
import { generateSlots } from '../../core/slot-generator';
import type {
  RepairCatalog,
  RepairCatalogEntry,
  RepairEstimate,
  ScheduleResponse,
  TimeSlot,
  WorkCategory,
} from '../../core/models';

type Step = 'category' | 'vehicle' | 'estimate' | 'time' | 'contact' | 'success';

export const COMMON_MAKES = [
  'Toyota', 'Honda', 'Ford', 'Chevrolet', 'Nissan', 'Jeep', 'Ram', 'GMC', 'Hyundai', 'Kia',
  'Subaru', 'Volkswagen', 'BMW', 'Mercedes-Benz', 'Audi', 'Dodge', 'Chrysler', 'Buick',
  'Cadillac', 'Lincoln', 'Mazda', 'Mitsubishi', 'Acura', 'Lexus', 'Infiniti', 'Volvo', 'Tesla',
];

@Component({
  selector: 'app-booking',
  imports: [ReactiveFormsModule, CurrencyPipe, KeyValuePipe, RouterLink],
  templateUrl: './booking.component.html',
  styleUrl: './booking.component.scss',
})
export class BookingComponent implements OnInit {
  private fb = inject(FormBuilder);
  private api = inject(ApiService);
  private catalogService = inject(RepairCatalogService);

  readonly step = signal<Step>('category');
  readonly category = signal<WorkCategory | null>(null);
  readonly errorMessage = signal<string | null>(null);
  readonly loading = signal(false);

  readonly years: number[] = Array.from({ length: new Date().getFullYear() + 1 - 1990 + 1 }, (_, i) =>
    new Date().getFullYear() + 1 - i
  );
  readonly commonMakes = COMMON_MAKES;
  readonly catalog = signal<RepairCatalog | null>(null);
  readonly visibleRepairs = computed<RepairCatalogEntry[]>(() => {
    const category = this.category();
    if (!category || category === 'unsure') return [];
    return (this.catalog()?.repairs ?? []).filter((r) => r.categories.includes(category));
  });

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
    return (this.catalog()?.repairs ?? []).filter((r) => keys.has(r.key)).map((r) => r.label);
  });

  get isOtherRepair(): boolean {
    return this.category() === 'unsure';
  }

  isSelected(key: string): boolean {
    return this.selectedRepairKeys().includes(key);
  }

  toggleRepair(key: string): void {
    this.selectedRepairKeys.update((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]));
  }

  async ngOnInit(): Promise<void> {
    this.catalog.set(await this.catalogService.load());
  }

  selectCategory(category: WorkCategory): void {
    this.category.set(category);
    // "Not sure" has no checklist: the customer's description is sent as the "other" repair.
    this.selectedRepairKeys.set(category === 'unsure' ? ['other'] : []);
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
    if (this.isOtherRepair && !this.vehicleForm.controls.freeformDescription.value.trim()) {
      this.errorMessage.set('Please describe the repair you need.');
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
