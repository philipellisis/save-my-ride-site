import { Component, ElementRef, OnDestroy, effect, inject, signal, viewChild } from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { MembershipService } from '../../core/membership.service';
import { attachSquareCard, type SquareCard } from '../../core/square-payments';
import type { PayBillResult, PayableJob, SquareWebConfig } from '../../core/models';

/**
 * Online bill pay. The customer searches with any part of their name or car, picks their job from the
 * list, then pays the balance (quoted amount + sales tax, less anything already paid) by card.
 * The server works out the amount from Airtable. This page only shows it.
 */
@Component({
  selector: 'app-pay',
  imports: [ReactiveFormsModule, CurrencyPipe, DatePipe, RouterLink],
  templateUrl: './pay.component.html',
  styleUrl: './pay.component.scss',
})
export class PayComponent implements OnDestroy {
  private fb = inject(FormBuilder);
  private api = inject(ApiService);
  readonly membership = inject(MembershipService);

  private readonly cardContainer = viewChild<ElementRef<HTMLElement>>('cardContainer');
  private card: SquareCard | null = null;
  private cardMountStarted = false;

  readonly searching = signal(false);
  readonly paying = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly cardError = signal<string | null>(null);
  readonly cardReady = signal(false);

  /** null until a search has run; [] means nothing matched. */
  readonly jobs = signal<PayableJob[] | null>(null);
  readonly taxRate = signal(0);
  readonly square = signal<SquareWebConfig | null>(null);
  readonly selectedJob = signal<PayableJob | null>(null);
  readonly result = signal<{ job: PayableJob; payment: PayBillResult } | null>(null);

  readonly lookupForm = this.fb.nonNullable.group({
    query: ['', [Validators.required, Validators.minLength(2)]],
  });

  constructor() {
    // The card form mounts once a job is picked and its container is on the page.
    effect(() => {
      const square = this.square();
      const container = this.cardContainer()?.nativeElement;
      if (square && container && this.selectedJob() && !this.cardMountStarted) void this.mountCard(square, container);
    });
  }

  ngOnDestroy(): void {
    void this.card?.destroy();
  }

  async search(): Promise<void> {
    if (this.lookupForm.invalid) {
      this.lookupForm.markAllAsTouched();
      this.errorMessage.set('Type part of your name or your car, like “Smith” or “Civic”.');
      return;
    }

    this.searching.set(true);
    this.errorMessage.set(null);
    this.clearSelection();
    try {
      const response = await this.api.lookupBill({ query: this.lookupForm.controls.query.value.trim() });
      this.jobs.set(response.jobs);
      this.taxRate.set(response.taxRate);
      this.square.set(response.square);
      if (response.jobs.length === 1) this.selectJob(response.jobs[0]);
    } catch (err: unknown) {
      this.jobs.set(null);
      this.errorMessage.set(errorText(err, 'Sorry, we could not look up your bill right now. Please try again.'));
    } finally {
      this.searching.set(false);
    }
  }

  selectJob(job: PayableJob): void {
    // A different car can swap the panel's contents, so start the card form fresh rather than reuse it.
    if (this.selectedJob()?.id !== job.id) this.clearSelection();
    this.cardError.set(null);
    this.selectedJob.set(job);
  }

  /** Back to the list. The card form goes away with its container, so it's remounted on the next pick. */
  clearSelection(): void {
    this.selectedJob.set(null);
    void this.card?.destroy();
    this.card = null;
    this.cardMountStarted = false;
    this.cardReady.set(false);
  }

  private async mountCard(square: SquareWebConfig, container: HTMLElement): Promise<void> {
    this.cardMountStarted = true;
    try {
      this.card = await attachSquareCard(square, container);
      this.cardReady.set(true);
    } catch (err) {
      console.error(err);
      this.cardError.set('Sorry, the payment form could not be loaded. Please refresh or call us at (440) 336-3788.');
    }
  }

  async pay(): Promise<void> {
    const job = this.selectedJob();
    if (!job || !this.card || !this.cardReady()) return;

    this.paying.set(true);
    this.cardError.set(null);
    try {
      const token = await this.card.tokenize();
      if (token.status !== 'OK' || !token.token) {
        this.cardError.set(token.errors?.[0]?.message ?? 'Please check your card details.');
        return;
      }

      const payment = await this.api.payBill({
        recordId: job.id,
        expectedAmount: job.balance,
        cardToken: token.token,
      });
      this.result.set({ job, payment });
      this.clearSelection();
      window.scrollTo({ top: 0 });
    } catch (err: unknown) {
      // The balance changed since the search (e.g. the shop updated the quote): show the new amount.
      const updated = (err as { error?: { job?: PayableJob } })?.error?.job;
      if (updated) {
        this.jobs.update((list) => list?.map((j) => (j.id === updated.id ? updated : j)) ?? null);
        this.selectedJob.set(updated);
      }
      this.cardError.set(errorText(err, 'Sorry, we could not process your payment. Please try again.'));
    } finally {
      this.paying.set(false);
    }
  }

  startOver(): void {
    this.result.set(null);
    this.jobs.set(null);
    this.lookupForm.reset();
  }
}

function errorText(err: unknown, fallback: string): string {
  return (err as { error?: { message?: string } })?.error?.message ?? fallback;
}
