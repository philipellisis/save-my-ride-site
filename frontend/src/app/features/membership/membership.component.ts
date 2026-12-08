import { Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, signal, viewChild } from '@angular/core';
import { CurrencyPipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { MembershipService, type Member } from '../../core/membership.service';
import { attachSquareCard, type SquareCard } from '../../core/square-payments';
import { fillAgreementPreview, loadAgreementTemplate } from '../../core/agreement';
import { COMMON_MAKES, vehicleYears } from '../../core/vehicles';
import type { EnrollmentOption, MembershipPlan, MembershipSignupResult } from '../../core/models';
import { MemberVerifyComponent } from './member-verify.component';

const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

@Component({
  selector: 'app-membership',
  imports: [ReactiveFormsModule, CurrencyPipe, RouterLink, MemberVerifyComponent],
  templateUrl: './membership.component.html',
  styleUrl: './membership.component.scss',
})
export class MembershipComponent implements OnInit, OnDestroy {
  private fb = inject(FormBuilder);
  private api = inject(ApiService);
  private route = inject(ActivatedRoute);
  readonly membership = inject(MembershipService);

  private readonly cardContainer = viewChild<ElementRef<HTMLElement>>('cardContainer');
  private card: SquareCard | null = null;
  private cardMountStarted = false;

  readonly years = vehicleYears();
  readonly commonMakes = COMMON_MAKES;

  readonly plan = signal<MembershipPlan | null>(null);
  readonly agreementTemplate = signal<string | null>(null);
  readonly loadError = signal<string | null>(null);
  readonly cardReady = signal(false);
  readonly submitting = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly result = signal<MembershipSignupResult | null>(null);
  readonly showVerify = signal(false);
  /** Arrived from a quote's "Become a member" button, which opens this page in a new tab. */
  readonly fromQuote = signal(false);

  readonly form = this.fb.nonNullable.group({
    firstName: ['', Validators.required],
    lastName: ['', Validators.required],
    email: ['', [Validators.required, Validators.email]],
    phone: ['', [Validators.required, Validators.pattern(/^\D*(\d\D*){10,11}$/)]],
    vehicleYear: [new Date().getFullYear(), Validators.required],
    vehicleMake: ['', Validators.required],
    vehicleModel: ['', Validators.required],
    vin: ['', Validators.pattern(/^[A-HJ-NPR-Za-hj-npr-z0-9]{11,17}$/)],
    mileage: [null as number | null, Validators.min(0)],
    option: ['B' as EnrollmentOption, Validators.required],
    initials: ['', [Validators.required, Validators.pattern(/^[A-Za-z.\- ]{1,6}$/)]],
    signatureName: ['', Validators.required],
    agreedToTerms: [false, Validators.requiredTrue],
    authorizedRecurringCharges: [false, Validators.requiredTrue],
  });

  private readonly formValue = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });

  readonly agreementHtml = computed(() => {
    const template = this.agreementTemplate();
    const plan = this.plan();
    if (!template || !plan) return '';
    const v = this.formValue();
    return fillAgreementPreview(template, {
      memberName: `${v.firstName ?? ''} ${v.lastName ?? ''}`.trim(),
      phone: v.phone ?? '',
      email: v.email ?? '',
      vehicleYear: v.vehicleYear ?? null,
      vehicleMakeModel: `${v.vehicleMake ?? ''} ${v.vehicleModel ?? ''}`.trim(),
      vin: (v.vin ?? '').toUpperCase(),
      mileage: v.mileage ?? null,
      startDate: new Date(),
      monthlyPrice: plan.monthlyPrice,
      signupFee: plan.signupFee,
      option: v.option ?? 'B',
      initials: (v.initials ?? '').toUpperCase(),
      version: plan.agreementVersion,
    });
  });

  readonly option = computed(() => this.formValue().option ?? 'B');

  readonly signatureMatches = computed(() => {
    const v = this.formValue();
    const signature = normalizeName(v.signatureName ?? '');
    return !!signature && signature === normalizeName(`${v.firstName ?? ''} ${v.lastName ?? ''}`);
  });

  constructor() {
    // The card form can only be mounted once the plan (with Square's IDs) is loaded and its container is
    // on the page.
    effect(() => {
      const plan = this.plan();
      const container = this.cardContainer()?.nativeElement;
      if (plan && container && !this.cardMountStarted) void this.mountCard(plan, container);
    });
  }

  async ngOnInit(): Promise<void> {
    const params = this.route.snapshot.queryParamMap;
    this.fromQuote.set(params.get('from') === 'quote');
    const year = Number(params.get('year'));
    // A logged-in member adding a car already gave us their phone or email; save them typing it again.
    const member = this.membership.member();
    this.form.patchValue({
      ...(Number.isInteger(year) && this.years.includes(year) ? { vehicleYear: year } : {}),
      vehicleMake: params.get('make') ?? '',
      vehicleModel: params.get('model') ?? '',
      email: member?.email ?? '',
      phone: member?.phone ?? '',
    });
    void this.membership.refresh();

    try {
      const [plan, template] = await Promise.all([this.membership.getPlan(), loadAgreementTemplate()]);
      this.plan.set(plan);
      this.agreementTemplate.set(template);
    } catch (err) {
      console.error(err);
      this.loadError.set('Sorry, membership sign-up is unavailable right now. Please call us at (440) 336-3788.');
    }
  }

  ngOnDestroy(): void {
    void this.card?.destroy();
  }

  private async mountCard(plan: MembershipPlan, container: HTMLElement): Promise<void> {
    this.cardMountStarted = true;
    try {
      this.card = await attachSquareCard(plan.square, container);
      this.cardReady.set(true);
    } catch (err) {
      console.error(err);
      this.loadError.set('Sorry, the payment form could not be loaded. Please refresh or call us at (440) 336-3788.');
    }
  }

  /** Fills in the phone/email the member just logged in with, where the form doesn't have one yet. */
  onLoggedIn(): void {
    this.showVerify.set(false);
    const member = this.membership.member();
    if (!this.form.controls.email.value && member?.email) this.form.controls.email.setValue(member.email);
    if (!this.form.controls.phone.value && member?.phone) this.form.controls.phone.setValue(member.phone);
  }

  logOut(): void {
    this.membership.logOut();
  }

  vehicleLabels(member: Member): string {
    return member.vehicles.map((v) => v.label).join(', ');
  }

  setOption(option: EnrollmentOption): void {
    this.form.controls.option.setValue(option);
  }

  /** What's charged today: Square bills the first month immediately, plus the fee under Option A. */
  dueToday(plan: MembershipPlan): { fee: number; month: number } {
    return { fee: this.option() === 'A' ? plan.signupFee + plan.signupFeeTax : 0, month: plan.monthlyPrice };
  }

  async submit(): Promise<void> {
    this.errorMessage.set(null);
    if (this.form.invalid || !this.signatureMatches()) {
      this.form.markAllAsTouched();
      this.errorMessage.set(
        !this.signatureMatches() && this.form.controls.signatureName.value
          ? 'Your typed signature must match your first and last name exactly.'
          : 'Please fill in the highlighted fields and check both boxes.'
      );
      return;
    }
    if (!this.card || !this.cardReady()) {
      this.errorMessage.set('The payment form is still loading. Please wait a moment.');
      return;
    }

    this.submitting.set(true);
    try {
      const tokenResult = await this.card.tokenize();
      if (tokenResult.status !== 'OK' || !tokenResult.token) {
        this.errorMessage.set(tokenResult.errors?.[0]?.message ?? 'Please check your card details.');
        return;
      }

      const v = this.form.getRawValue();
      const result = await this.api.createMembership({
        firstName: v.firstName.trim(),
        lastName: v.lastName.trim(),
        email: v.email.trim(),
        phone: v.phone.trim(),
        vehicleYear: v.vehicleYear,
        vehicleMake: v.vehicleMake.trim(),
        vehicleModel: v.vehicleModel.trim(),
        vin: v.vin.trim() || undefined,
        mileage: v.mileage,
        option: v.option,
        cardToken: tokenResult.token,
        initials: v.initials.trim(),
        signatureName: v.signatureName.trim(),
        agreedToTerms: v.agreedToTerms,
        authorizedRecurringCharges: v.authorizedRecurringCharges,
      });

      await this.membership.afterSignup(
        { email: v.email.trim(), phone: v.phone.trim() },
        {
          year: v.vehicleYear,
          make: v.vehicleMake.trim(),
          model: v.vehicleModel.trim(),
          label: `${v.vehicleYear} ${v.vehicleMake.trim()} ${v.vehicleModel.trim()}`,
        }
      );
      this.result.set(result);
      window.scrollTo({ top: 0 });
    } catch (err: unknown) {
      const message = (err as { error?: { message?: string } })?.error?.message;
      this.errorMessage.set(message ?? 'Sorry, we could not complete your sign-up. Please try again.');
      console.error(err);
    } finally {
      this.submitting.set(false);
    }
  }

  /** Gives the member their own copy of the signed agreement (Section 17, item 11). */
  downloadAgreement(): void {
    const html = this.result()?.agreementHtml;
    if (!html) return;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'save-my-ride-membership-agreement.html';
    link.click();
    URL.revokeObjectURL(url);
  }

  isInvalid(control: keyof typeof this.form.controls): boolean {
    const c = this.form.controls[control];
    return c.invalid && c.touched;
  }
}
