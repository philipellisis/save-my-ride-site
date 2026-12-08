import { Component, inject, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MembershipService } from '../../core/membership.service';
import type { MemberCredentials } from '../../core/models';

/** Member "log in" with a phone number OR an email address, in one field. */
@Component({
  selector: 'app-member-verify',
  imports: [ReactiveFormsModule],
  template: `
    <form class="verify" [formGroup]="form" (ngSubmit)="submit()">
      <label>
        Phone number or email you signed up with
        <div class="verify-row">
          <input formControlName="identifier" autocomplete="username" placeholder="(440) 555-0100 or you@example.com" />
          <button type="submit" class="btn btn-secondary" [disabled]="checking()">
            {{ checking() ? 'Checking…' : 'Log in' }}
          </button>
        </div>
      </label>
      @if (message()) {
        <p class="verify-message">{{ message() }}</p>
      }
    </form>
  `,
  styles: `
    .verify {
      margin-top: 0.75rem;
    }
    label {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      font-size: 0.85rem;
      font-weight: 600;
    }
    .verify-row {
      display: flex;
      gap: 0.5rem;
      flex-wrap: wrap;
    }
    input {
      flex: 1 1 220px;
      font-size: 1rem;
      padding: 0.55rem 0.7rem;
      border: 1px solid var(--color-border);
      border-radius: 8px;
      font-family: inherit;
    }
    .btn {
      margin: 0;
    }
    .verify-message {
      color: #922b21;
      font-size: 0.9rem;
      margin: 0.5rem 0 0;
    }
  `,
})
export class MemberVerifyComponent {
  private fb = inject(FormBuilder);
  private membership = inject(MembershipService);

  readonly verified = output<void>();
  readonly checking = signal(false);
  readonly message = signal<string | null>(null);

  readonly form = this.fb.nonNullable.group({ identifier: ['', Validators.required] });

  async submit(): Promise<void> {
    const credentials = toCredentials(this.form.controls.identifier.value);
    if (!credentials) {
      this.message.set('Enter the phone number or email you signed up with.');
      return;
    }

    this.checking.set(true);
    this.message.set(null);
    try {
      if (await this.membership.logIn(credentials)) {
        this.form.reset();
        this.verified.emit();
      } else {
        this.message.set(
          "We couldn't find an active membership for that. Try the other one (phone or email), or call us at (440) 336-3788."
        );
      }
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      this.message.set(
        status === 429
          ? 'Too many attempts. Please try again later or call us.'
          : 'Sorry, we could not check your membership right now. Please try again.'
      );
    } finally {
      this.checking.set(false);
    }
  }
}

/** Anything with an @ is an email; otherwise it must be a 10-digit (optionally 1 + 10-digit) phone number. */
function toCredentials(identifier: string): MemberCredentials | null {
  const value = identifier.trim();
  if (value.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? { email: value } : null;
  const digits = value.replace(/\D/g, '');
  return digits.length === 10 || (digits.length === 11 && digits.startsWith('1')) ? { phone: value } : null;
}
